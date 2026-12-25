// A terminal (xterm.js) for docker exec -it, attach and run -it. The
// backend sends the output as bytes; keys go back through onData.
// createTerminal(el, { onData(text), onResize(rows, cols) }) returns
// { write(bytes), attach(el), detach(), dispose(), fit(), size(), focus(), retheme() }.

function terminalTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, def) => (css.getPropertyValue(name) || '').trim() || def;
  return {
    background: v('--term-bg', '#111318'), foreground: v('--term-fg', '#d7dae0'),
    cursor: v('--term-fg', '#d7dae0'), selectionBackground: 'rgba(120, 160, 255, 0.35)',
  };
}

function createTerminal(el, { onData, onResize }) {
  const term = new Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans Mono CJK SC", monospace',
    fontSize: 12.5, lineHeight: 1.15, cursorBlink: true, scrollback: 5000, allowProposedApi: false,
    theme: terminalTheme(), macOptionIsMeta: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  let host = el;
  term.open(host);
  const doFit = () => { try { if (host && host.offsetParent !== null) fit.fit(); } catch (e) { /* not visible */ } };
  doFit();
  term.onData((d) => onData(d));
  term.onResize(({ rows, cols }) => onResize(rows, cols));
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => doFit()) : null;
  if (ro) ro.observe(host);
  return {
    write(bytes) { term.write(bytes); },
    // attach moves the terminal into another element (an output window that
    // was closed and opened again).
    attach(newEl) {
      if (newEl === host) { doFit(); return; }
      if (ro && host) ro.unobserve(host);
      host = newEl;
      newEl.appendChild(term.element);
      if (ro) ro.observe(newEl);
      requestAnimationFrame(doFit);
    },
    detach() { if (ro && host) ro.unobserve(host); host = null; },
    dispose() { if (ro) ro.disconnect(); term.dispose(); },
    fit: doFit,
    size() { return { rows: term.rows, cols: term.cols }; },
    focus() { term.focus(); },
    retheme() { term.options.theme = terminalTheme(); },
  };
}
