package main

import (
	"archive/tar"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/moby/patternmatcher"
	"github.com/moby/patternmatcher/ignorefile"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"github.com/cornyk/docker-manager/internal/i18n"
)

// Files of this computer that are sent to a command (image archives, build
// contexts, files for docker cp) or receive its output.

// openIn opens a local file to send on standard input.
func openIn(p string) (*os.File, int64, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, 0, i18n.Errorf("file.read", err)
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, 0, i18n.Errorf("file.read", err)
	}
	if st.IsDir() {
		f.Close()
		return nil, 0, i18n.Errorf("file.isdir", p)
	}
	return f, st.Size(), nil
}

// createOut creates the local file that receives the output. With extract,
// the output is a tar archive (docker cp ... -) holding a single file, and
// that file's content is written.
func createOut(p string, extract bool) (io.WriteCloser, error) {
	f, err := os.Create(p)
	if err != nil {
		return nil, i18n.Errorf("file.write", err)
	}
	if !extract {
		return f, nil
	}
	pr, pw := io.Pipe()
	x := &extractor{pw: pw, done: make(chan error, 1)}
	go func() {
		err := extractOne(pr, f)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err == nil {
			io.Copy(io.Discard, pr) // the padding at the end of the archive
		} else {
			pr.CloseWithError(err) // makes further writes fail: the command stops
		}
		x.done <- err
	}()
	return x, nil
}

// extractOne writes the content of the single regular file in archive r to w.
func extractOne(r io.Reader, w io.Writer) error {
	tr := tar.NewReader(r)
	h, err := tr.Next()
	if err != nil {
		return i18n.Errorf("file.notar", err)
	}
	if h.Typeflag != tar.TypeReg {
		return i18n.Errorf("file.notfile", h.Name)
	}
	if _, err := io.Copy(w, tr); err != nil {
		return err
	}
	if _, err := tr.Next(); err != io.EOF {
		return i18n.Errorf("file.notfile", h.Name)
	}
	return nil
}

type extractor struct {
	pw   *io.PipeWriter
	done chan error
	once sync.Once
	err  error
}

func (x *extractor) Write(b []byte) (int, error) { return x.pw.Write(b) }

func (x *extractor) Close() error {
	x.once.Do(func() {
		x.pw.Close()
		x.err = <-x.done
	})
	return x.err
}

// removeOut deletes an output file that was not completed.
func removeOut(p string) { os.Remove(p) }

// tarDir returns a tar archive of directory dir, as the docker CLI sends a
// build context: paths relative to dir with forward slashes, symbolic links
// kept as links. With ignore, what .dockerignore excludes is left out (but
// never .dockerignore and Dockerfile themselves, which the builder needs).
// size is the total size of the files, for the progress.
func tarDir(dir string, ignore bool) (io.ReadCloser, int64, error) {
	st, err := os.Stat(dir)
	if err != nil {
		return nil, 0, i18n.Errorf("file.read", err)
	}
	if !st.IsDir() {
		return nil, 0, i18n.Errorf("file.notdir", dir)
	}
	var pm *patternmatcher.PatternMatcher
	if ignore {
		if f, err := os.Open(filepath.Join(dir, ".dockerignore")); err == nil {
			patterns, err := ignorefile.ReadAll(f)
			f.Close()
			if err != nil {
				return nil, 0, i18n.Errorf("file.dockerignore", err)
			}
			if pm, err = patternmatcher.New(patterns); err != nil {
				return nil, 0, i18n.Errorf("file.dockerignore", err)
			}
		}
	}
	excluded := func(rel string) bool {
		if pm == nil || rel == ".dockerignore" || rel == "Dockerfile" {
			return false
		}
		skip, err := pm.MatchesOrParentMatches(rel)
		return err == nil && skip
	}
	var size int64
	err = walk(dir, excluded, func(rel string, d fs.DirEntry, info fs.FileInfo) error {
		if info.Mode().IsRegular() {
			size += info.Size()
		}
		return nil
	})
	if err != nil {
		return nil, 0, i18n.Errorf("file.read", err)
	}
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		err := walk(dir, excluded, func(rel string, d fs.DirEntry, info fs.FileInfo) error {
			return addToTar(tw, filepath.Join(dir, filepath.FromSlash(rel)), rel, info)
		})
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr, size, nil
}

// tarFiles returns a tar archive of local files (and directories), each
// under its base name: for docker cp into a container.
func tarFiles(paths []string) (io.ReadCloser, int64, error) {
	var size int64
	for _, p := range paths {
		err := walk(p, nil, func(rel string, d fs.DirEntry, info fs.FileInfo) error {
			if info.Mode().IsRegular() {
				size += info.Size()
			}
			return nil
		})
		if err != nil {
			return nil, 0, i18n.Errorf("file.read", err)
		}
	}
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		var err error
		for _, p := range paths {
			base := filepath.Base(p)
			info, serr := os.Lstat(p)
			if serr != nil {
				err = serr
				break
			}
			if err = addToTar(tw, p, base, info); err != nil {
				break
			}
			if info.IsDir() {
				err = walk(p, nil, func(rel string, d fs.DirEntry, info fs.FileInfo) error {
					return addToTar(tw, filepath.Join(p, filepath.FromSlash(rel)), path.Join(base, rel), info)
				})
				if err != nil {
					break
				}
			}
		}
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr, size, nil
}

// walk calls fn for everything below root (not root itself) that is not
// excluded, with the path relative to root in forward slashes.
func walk(root string, excluded func(string) bool, fn func(rel string, d fs.DirEntry, info fs.FileInfo) error) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, rerr := filepath.Rel(root, p)
		if rerr != nil || rel == "." {
			return rerr
		}
		rel = filepath.ToSlash(rel)
		if excluded != nil && excluded(rel) {
			if d.IsDir() {
				// A later "!" pattern may include something inside: docker
				// walks into excluded directories only then. Keep it simple and
				// safe: an excluded directory is left out entirely.
				return filepath.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		return fn(rel, d, info)
	})
}

// addToTar adds one file, directory or symbolic link.
func addToTar(tw *tar.Writer, full, name string, info fs.FileInfo) error {
	link := ""
	if info.Mode()&fs.ModeSymlink != 0 {
		var err error
		if link, err = os.Readlink(full); err != nil {
			return err
		}
		link = filepath.ToSlash(link)
	}
	h, err := tar.FileInfoHeader(info, link)
	if err != nil {
		return nil // sockets, devices: skipped, as docker does
	}
	h.Name = name
	if info.IsDir() {
		h.Name += "/"
	}
	h.Uid, h.Gid, h.Uname, h.Gname = 0, 0, "", ""
	if goruntime.GOOS == "windows" {
		// Windows has no permission bits: make everything readable and
		// executable, as the docker CLI does on Windows.
		h.Mode = int64(fs.ModePerm&0o755) | int64(h.Mode&^0o777)
	}
	if err := tw.WriteHeader(h); err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	f, err := os.Open(full)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.CopyN(tw, f, info.Size())
	return err
}

// progressCounter counts transferred bytes.
type progressCounter struct{ n atomic.Int64 }

type countingReader struct {
	r io.Reader
	n *progressCounter
}

func (c *countingReader) Read(b []byte) (int, error) {
	n, err := c.r.Read(b)
	c.n.n.Add(int64(n))
	return n, err
}

// reportProgress emits the transferred bytes every 300 ms until done.
func (a *App) reportProgress(id string, n *progressCounter, total int64, done <-chan struct{}) {
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	last := int64(-1)
	for {
		select {
		case <-done:
			a.emit("proc", procEvent{"id": id, "progress": n.n.Load(), "total": total})
			return
		case <-tick.C:
			if v := n.n.Load(); v != last {
				last = v
				a.emit("proc", procEvent{"id": id, "progress": v, "total": total})
			}
		}
	}
}

// ---------- Dialogs ----------

// FileFilter is a file type of a dialog, e.g. {"Archives", "*.tar;*.tar.gz"}.
type FileFilter struct {
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
}

func filters(fs []FileFilter) []wruntime.FileFilter {
	out := make([]wruntime.FileFilter, 0, len(fs))
	for _, f := range fs {
		out = append(out, wruntime.FileFilter{DisplayName: f.Name, Pattern: f.Pattern})
	}
	return out
}

// PickOpenFile asks for an existing file ("" when cancelled).
func (a *App) PickOpenFile(title string, fs []FileFilter) (string, error) {
	return openFileDialog(a.ctx, wruntime.OpenDialogOptions{Title: title, Filters: filters(fs)})
}

// PickOpenFiles asks for one or more files.
func (a *App) PickOpenFiles(title string) ([]string, error) {
	return openFilesDialog(a.ctx, wruntime.OpenDialogOptions{Title: title})
}

// PickDir asks for a directory.
func (a *App) PickDir(title string) (string, error) {
	return openDirDialog(a.ctx, wruntime.OpenDialogOptions{Title: title, CanCreateDirectories: true})
}

// PickSaveFile asks where to save a file, offering name.
func (a *App) PickSaveFile(title, name string, fs []FileFilter) (string, error) {
	return saveFileDialog(a.ctx, wruntime.SaveDialogOptions{Title: title, DefaultFilename: safeFileName(name), Filters: filters(fs)})
}

// safeFileName makes name usable as a file name on every system.
func safeFileName(name string) string {
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`<>:"/\|?*`, r) || r < 32 {
			return '_'
		}
		return r
	}, name)
	if name == "" {
		return "download"
	}
	return name
}

// StartUpload sends local files (and directories) to docker args that read
// a tar archive on standard input (docker cp - container:dir).
func (a *App) StartUpload(name string, args []string, paths []string) (string, error) {
	if len(paths) == 0 {
		return "", errors.New("no files")
	}
	r, size, err := tarFiles(paths)
	if err != nil {
		return "", err
	}
	return a.startWith(name, args, r, size)
}

// SaveTextFile asks where to save text (the logs shown in the app) and
// writes it there. It returns the path, or "" when the dialog was cancelled.
func (a *App) SaveTextFile(title, name, text string) (string, error) {
	p, err := saveFileDialog(a.ctx, wruntime.SaveDialogOptions{Title: title, DefaultFilename: safeFileName(name)})
	if err != nil || p == "" {
		return "", err
	}
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		return "", i18n.Errorf("file.write", err)
	}
	return p, nil
}
