// Pure helpers for docker command lines and outputs (no DOM, no backend):
// splitting and quoting commands, parsing the JSON and text that docker
// prints (it differs between versions), sizes and times. Tested in
// test/frontend/docker.test.js.

// ---------- Command lines ----------

const PLAIN_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;

// quoteArg quotes one argument for a POSIX shell when it needs it (as the
// backend does for the history).
function quoteArg(a) {
  a = String(a);
  return PLAIN_ARG.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'";
}

// splitCommand splits a typed command line into words like a POSIX shell
// (quotes and backslashes; no variables or globs). Throws on open quotes.
function splitCommand(s) {
  const words = [];
  let cur = '', inTok = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) throw new Error("unterminated '");
      cur += s.slice(i + 1, j); i = j; inTok = true;
    } else if (c === '"') {
      i++;
      for (; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1])) i++;
        cur += s[i];
      }
      if (i >= s.length) throw new Error('unterminated "');
      inTok = true;
    } else if (c === '\\') {
      if (i + 1 < s.length) { i++; if (s[i] !== '\n') cur += s[i]; }
      inTok = true;
    } else if (' \t\n\r'.includes(c)) {
      if (inTok) { words.push(cur); cur = ''; inTok = false; }
    } else { cur += c; inTok = true; }
  }
  if (inTok) words.push(cur);
  return words;
}

// SECRET_ENV matches names of variables that hold secrets (as the backend).
const SECRET_ENV = /pass|secret|token|key|credential|auth/i;
const MASKED = '••••••';

// maskArgs hides secret values for display (the command preview), like the
// backend's runner.Mask.
function maskArgs(args) {
  const out = args.slice();
  // -p is the password of docker login only (elsewhere a port or a project).
  const login = args[0] === 'login';
  const secretFlags = new Set(['-p', '--password']);
  const valueFlags = new Set(['-e', '--env', '--build-arg', '--secret']);
  const maskPair = (i, pair, prefix) => {
    const eq = pair.indexOf('=');
    if (eq > 0 && SECRET_ENV.test(pair.slice(0, eq))) out[i] = prefix + pair.slice(0, eq) + '=' + MASKED;
  };
  for (let i = 0; i < out.length; i++) {
    const a = out[i];
    if (a === '--') break;
    if (login && secretFlags.has(a) && i + 1 < out.length) { out[i + 1] = MASKED; i++; continue; }
    const eq = a.indexOf('=');
    if (eq > 0 && login && secretFlags.has(a.slice(0, eq))) { out[i] = a.slice(0, eq) + '=' + MASKED; continue; }
    if (valueFlags.has(a) && i + 1 < out.length) { maskPair(i + 1, out[i + 1], ''); i++; continue; }
    if (eq > 0 && a.startsWith('--') && valueFlags.has(a.slice(0, eq))) maskPair(i, a.slice(eq + 1), a.slice(0, eq) + '=');
  }
  return out;
}

// commandLine shows docker args as the user would type them.
function commandLine(args, { sudo = false, compose = 'docker compose' } = {}) {
  const masked = maskArgs(args);
  let words;
  if (masked[0] === 'compose' && compose === 'docker-compose') words = ['docker-compose', ...masked.slice(1)];
  else words = ['docker', ...masked];
  return (sudo ? 'sudo ' : '') + words.map(quoteArg).join(' ');
}

// ---------- Outputs ----------

// parseJSON parses the output of --format '{{json .}}' (one object per
// line) and of the commands that print one JSON array (compose ls, and
// compose ps before 2.21). Lines that are not JSON (warnings) are skipped.
function parseJSON(out) {
  const rows = [];
  for (const raw of String(out || '').split('\n')) {
    const l = raw.trim();
    if (!l || (l[0] !== '{' && l[0] !== '[')) continue;
    try {
      const v = JSON.parse(l);
      if (Array.isArray(v)) rows.push(...v); else rows.push(v);
    } catch (e) { /* not JSON */ }
  }
  return rows;
}

// parseInspect parses the JSON array printed by docker inspect.
function parseInspect(out) {
  const s = String(out || '').trim();
  const i = s.indexOf('[');
  if (i < 0) return [];
  try { return JSON.parse(s.slice(i)); } catch (e) { return []; }
}

// parseLabels parses the label list of docker ps and images: "a=1,b=2".
// Values may contain commas (compose's config_files list): a piece without
// "=" belongs to the value before it.
function parseLabels(s) {
  const out = {};
  if (!s || typeof s !== 'string') return s && typeof s === 'object' ? { ...s } : out;
  let last = null;
  for (const piece of s.split(',')) {
    const eq = piece.indexOf('=');
    if (eq <= 0 && last !== null) { out[last] += ',' + piece; continue; }
    if (eq <= 0) continue;
    last = piece.slice(0, eq);
    out[last] = piece.slice(eq + 1);
  }
  return out;
}

const UNITS = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, pib: 1024 ** 5 };

// parseSize parses docker's sizes ("8.43MB", "556KiB", "0B") into bytes;
// NaN for anything else ("N/A", "--").
function parseSize(s) {
  const m = /^\s*([\d.]+)\s*([kKmMgGtTpP]?i?[bB])\s*$/.exec(String(s ?? ''));
  if (!m) return NaN;
  const u = UNITS[m[2].toLowerCase()];
  return u ? parseFloat(m[1]) * u : NaN;
}

// fmtBytes formats bytes with decimal units as docker does (12.8 GB).
function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1000) return Math.round(n) + ' B';
  const u = ['kB', 'MB', 'GB', 'TB', 'PB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 1000 && i < u.length - 1);
  return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.0+$/, '') + ' ' + u[i];
}

// parsePercent parses "12.34%" into 12.34 (NaN when not a percentage).
function parsePercent(s) {
  const m = /^\s*(-?[\d.]+)\s*%\s*$/.exec(String(s ?? ''));
  return m ? parseFloat(m[1]) : NaN;
}

// statsFrames splits the output of "docker stats --format '{{json .}}'"
// into rows. Between updates docker clears the screen (ESC[2J ESC[H); it
// returns the complete rows, and what is left of an unfinished line.
function statsFrames(buffer) {
  const clean = buffer.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '\n');
  const lines = clean.split('\n');
  const rest = lines.pop();
  const rows = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t.startsWith('{')) continue;
    try { rows.push(JSON.parse(t)); } catch (e) { /* partial */ }
  }
  return { rows, rest };
}

// parseColumns parses a text table whose columns line up with the header
// (docker top, docker buildx ls before --format). The last column takes the
// rest of the line.
function parseColumns(out, words = false) {
  const lines = String(out || '').split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return { header: [], rows: [] };
  const head = lines[0];
  const starts = [];
  // Header names may contain single spaces ("CONTAINER ID"), unless the
  // caller knows they are single words (then one space separates columns).
  const re = words ? /\S+/g : /\S+(?: \S+)*/g;
  let m;
  while ((m = re.exec(head))) starts.push(m.index);
  const header = starts.map((s, i) => head.slice(s, starts[i + 1]).trim());
  const rows = lines.slice(1).map((l) => starts.map((s, i) => {
    // A value may start a little before its header (right-aligned numbers):
    // cut at the space before the column start.
    const from = i === 0 ? 0 : cutPoint(l, s);
    const to = i + 1 < starts.length ? cutPoint(l, starts[i + 1]) : l.length;
    return l.slice(from, to).trim();
  }));
  return { header, rows };
}

function cutPoint(line, at) {
  if (at >= line.length) return line.length;
  let i = at;
  while (i > 0 && line[i - 1] !== ' ') i--;
  return i;
}

// parsePorts turns the Ports column of docker ps ("0.0.0.0:8080->80/tcp,
// :::8080->80/tcp, 443/tcp") into a short list without IPv4/IPv6 duplicates.
function parsePorts(s) {
  const seen = new Set();
  const out = [];
  for (const p of String(s || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const short = p.replace(/^(0\.0\.0\.0|\[::\]|::):/, '').replace(/^:::/, '');
    if (!seen.has(short)) { seen.add(short); out.push(short); }
  }
  return out;
}

// parseLs parses "ls -lAn" output (GNU and BusyBox) into entries.
function parseLs(out) {
  const entries = [];
  for (const l of String(out || '').split('\n')) {
    if (!l || l.startsWith('total ')) continue;
    // mode links uid gid size month day time|year name
    const m = /^([bcdlps-][rwxsStT-]{9}[.+@]?)\s+\d+\s+(\S+)\s+(\S+)\s+(\d+(?:,\s*\d+)?)\s+(\S+\s+\S+\s+\S+)\s(.*)$/.exec(l);
    if (!m) continue;
    let name = m[6], target = '';
    const type = { d: 'dir', l: 'link', '-': 'file' }[m[1][0]] || 'other';
    if (type === 'link' && name.includes(' -> ')) [name, target] = name.split(' -> ');
    if (name === '.' || name === '..') continue;
    entries.push({ name, type, mode: m[1], uid: m[2], gid: m[3], size: type === 'file' ? Number(m[4]) : NaN, time: m[5], target });
  }
  entries.sort((a, b) => (a.type === 'dir') !== (b.type === 'dir') ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name));
  return entries;
}

// joinPath joins a container path and a name (POSIX).
function joinPath(dir, name) {
  if (name === '..') {
    const parts = dir.replace(/\/+$/, '').split('/');
    parts.pop();
    return parts.join('/') || '/';
  }
  return (dir.endsWith('/') ? dir : dir + '/') + name;
}

// ---------- Containers and Compose ----------

// containerState classifies a docker ps row: running, paused, restarting,
// exited, created, dead.
function containerState(row) {
  const st = (row.State || '').toLowerCase();
  if (st) return st;
  const s = (row.Status || '').toLowerCase();
  if (s.includes('(paused)')) return 'paused';
  if (s.startsWith('up')) return 'running';
  if (s.startsWith('restarting')) return 'restarting';
  if (s.startsWith('created')) return 'created';
  if (s.startsWith('dead')) return 'dead';
  return 'exited';
}

// exitCode returns the code of "Exited (137) 2 hours ago", or null.
function exitCode(status) {
  const m = /^Exited \((-?\d+)\)/.exec(status || '');
  return m ? Number(m[1]) : null;
}

// composeInfo returns the Compose project of a container (from its labels).
function composeInfo(labels) {
  const p = labels['com.docker.compose.project'];
  if (!p) return null;
  const files = labels['com.docker.compose.project.config_files'] || '';
  return {
    project: p,
    service: labels['com.docker.compose.service'] || '',
    files: files && files !== '-' ? files.split(',').filter(Boolean) : [],
    stdin: files === '-',
    workdir: labels['com.docker.compose.project.working_dir'] || '',
    envFiles: (labels['com.docker.compose.project.environment_file'] || '').split(',').filter(Boolean),
    oneoff: labels['com.docker.compose.oneoff'] === 'True',
    number: Number(labels['com.docker.compose.container-number'] || 0),
  };
}

// composeBase returns the arguments that select a Compose project as it was
// started: its name, working directory, files and env files.
function composeBase(p) {
  const args = ['compose', '-p', p.project];
  if (p.workdir) args.push('--project-directory', p.workdir);
  for (const f of p.files || []) args.push('-f', f);
  for (const e of p.envFiles || []) args.push('--env-file', e);
  return args;
}

// normalizeComposePs maps the rows of "docker compose ps --format json"
// (an array before Compose 2.21, one object per line since) to one shape.
function normalizeComposePs(out) {
  return parseJSON(out).map((r) => ({
    id: r.ID || '',
    name: r.Name || r.Names || '',
    service: r.Service || '',
    image: r.Image || '',
    state: (r.State || '').toLowerCase(),
    status: r.Status || '',
    health: r.Health || '',
    exitCode: r.ExitCode ?? null,
    ports: r.Publishers ? [...new Set(r.Publishers.filter((p) => p.PublishedPort).map((p) => `${p.PublishedPort}->${p.TargetPort}/${p.Protocol}`))]
      : parsePorts(r.Ports),
  }));
}

// stackOf returns the swarm stack of a labelled object, or ''.
function stackOf(labels) {
  return labels['com.docker.stack.namespace'] || '';
}

// replicas parses "2/3" (and "2/3 (max 1 per node)") into numbers.
function replicas(s) {
  const m = /^(\d+)\/(\d+)/.exec(s || '');
  return m ? { running: Number(m[1]), desired: Number(m[2]) } : null;
}

// ---------- Versions ----------

// versionAtLeast compares dotted versions ("24.0.9" >= "24").
function versionAtLeast(v, min) {
  const a = String(v || '0').replace(/^v/, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const b = String(min).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

// ---------- Logs ----------

// splitLogTime splits "2026-12-25T09:41:02.123456789Z message" (docker logs
// --timestamps) into the time and the message.
function splitLogTime(line) {
  // docker compose logs puts the service first: "web-1  | 2024-… text".
  const m = /^(\S+ +\| )?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) (.*)$/.exec(line);
  return m ? { time: m[2], text: (m[1] || '') + m[3] } : { time: '', text: line };
}

// fmtLogTime shows a log timestamp as local date and time.
function fmtLogTime(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return ts;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// logLevel guesses the level of a log line: error, warn, info or ''.
function logLevel(text) {
  if (/\b(ERROR|FATAL|PANIC|CRIT(ICAL)?|EMERG)\b|level=(error|fatal|panic)|"level":"(error|fatal)"/i.test(text)) return 'error';
  if (/\bWARN(ING)?\b|level=warn|"level":"warn/i.test(text)) return 'warn';
  if (/\bINFO\b|level=info|"level":"info"/i.test(text)) return 'info';
  return '';
}

// stripAnsi removes terminal colour codes.
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
}

// escapeHTML escapes text for x-html.
function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// markMatches escapes text and wraps the (case-insensitive) matches of q
// in <mark>.
function markMatches(text, q) {
  if (!q) return escapeHTML(text);
  const lower = text.toLowerCase(), ql = q.toLowerCase();
  let out = '', i = 0;
  for (;;) {
    const j = lower.indexOf(ql, i);
    if (j < 0) break;
    out += escapeHTML(text.slice(i, j)) + '<mark>' + escapeHTML(text.slice(j, j + q.length)) + '</mark>';
    i = j + q.length;
  }
  return out + escapeHTML(text.slice(i));
}

// ---------- Time ----------

// parseDockerTime parses "2026-12-25 04:05:41 +0000 UTC" and RFC 3339.
function parseDockerTime(s) {
  if (!s) return NaN;
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?) ([+-]\d\d)(\d\d)/.exec(s);
  if (m) return Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  return Date.parse(s);
}

// ---------- Exports for tests ----------
if (typeof module !== 'undefined') {
  module.exports = {
    quoteArg, splitCommand, maskArgs, commandLine, parseJSON, parseInspect, parseLabels, parseSize, fmtBytes, parsePercent,
    statsFrames, parseColumns, parsePorts, parseLs, joinPath, containerState, exitCode, composeInfo, composeBase,
    normalizeComposePs, stackOf, replicas, versionAtLeast, splitLogTime, fmtLogTime, logLevel, stripAnsi, escapeHTML,
    markMatches, parseDockerTime, MASKED,
  };
}
