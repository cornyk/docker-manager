// UI logic (Alpine.js component). Backend methods are called through
// window.go.main.App (injected by Wails, returning Promises); events come
// through window.runtime. There is no build step.
// Depends on i18n.js, icons.js, docker.js, forms.js, views.js, terminal.js.

const api = new Proxy({}, {
  get: (_, name) => (...args) => window.go.main.App[name](...args),
});

function waitForWails(timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function check() {
      if (window.go?.main?.App && window.runtime) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('runtime'));
      setTimeout(check, 20);
    })();
  });
}

const errText = (e) => (typeof e === 'string' ? e : e?.message || String(e));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
};
// A quick command that runs longer than this shows how long it has run and
// can be stopped (removing many images, for one).
const SLOW_RUN_MS = 2000;
let runSeq = 0;

const emptyModal = () => ({
  type: '', title: '', error: '', busy: false, running: null,
  form: null, formId: '', ctx: null, values: null, confirmed: false, confirmText: '', // command forms
  spec: null, danger: false, onOk: null, // confirmations
  text: '', rows: null, // results
  conn: null, test: null, testing: false, distros: null, distroError: '', // connection editor
  hostKey: null, back: null, task: null, // host key prompt, output windows
});
const emptyDetail = () => ({ view: '', id: '', row: null, tab: '', loading: false, error: '', data: null, text: '', seq: 0, term: null, termProc: '', termEnded: false });
// The logs view keeps at most this many lines.
const LOG_LINES = 5000;
// A task window keeps at most this much output.
const TASK_OUTPUT = 2 << 20;

const NAV = [
  { group: 'nav.gContainers', items: ['containers', 'compose'] },
  { group: 'nav.gImages', items: ['images', 'build', 'volumes', 'networks'] },
  { group: 'nav.gSwarm', items: ['services', 'stacks', 'nodes', 'secrets'] },
  { group: 'nav.gSystem', items: ['system', 'events', 'registry', 'contexts', 'console'] },
];
// Pane widths: [min, max, default] in pixels. The list keeps at least
// MIN_LIST pixels, what the default widths leave in the smallest window.
const PANE_WIDTH = { side: [180, 380, 228], nav: [150, 320, 172] };
const MIN_LIST = 560;
// Steps that make a list head narrower, in order (style.css).
const HEAD_STAGES = ['snug', 'compact', 'wrap'];
const NAV_ICONS = {
  containers: 'box', compose: 'stack', images: 'image', build: 'hammer', volumes: 'disk', networks: 'net',
  services: 'hex', stacks: 'layers', nodes: 'node', secrets: 'secret', system: 'info', events: 'activity',
  registry: 'user', contexts: 'ctx', console: 'terminal',
};
// Pages without a list of their own.
const PAGES = ['system', 'events', 'registry', 'console'];

// b64 encodes text as UTF-8 base64 (keys typed in a terminal).
function b64(text) {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

document.addEventListener('alpine:init', () => {
  Alpine.data('dm', () => ({
    // Preferences
    settings: { theme: store.get('dm-theme') || 'auto', language: '' },
    lang: systemLang(), langs: LANGS,
    // Config and connections
    configPath: '', configError: '', configCreated: false, connections: [], clientOS: '',
    conn: '', probe: null, connecting: false, connectError: '', connectHint: '', hostKeyPending: false, status: {}, connSeq: 0,
    // Pages
    nav: NAV, view: 'containers', sub: '', filter: 'all', search: '',
    lists: {}, listErrors: {}, loading: {}, lastRefresh: '',
    autoRefresh: Number(store.get('dm-auto') ?? 5), timer: null, refreshing: false,
    selected: [], lastClicked: null, menu: '', menuStyle: '', menuRow: null, menuRowKey: '',
    stats: {}, statsProc: '', statsBuf: '',
    stacks: [],
    detail: emptyDetail(), dockHeight: Number(store.get('dm-dock-h')) || 330,
    logs: { proc: '', lines: [], follow: true, timestamps: true, tail: 500, query: '', partial: '', ended: false },
    files: { path: '/', entries: [], error: '', loading: false },
    composeFile: { path: '', text: '', original: '', loading: false, error: '', saving: false },
    sys: { df: null, dfError: '' },
    events: { proc: '', lines: [], filter: '' },
    dockShell: store.get('dm-shell') || 'sh', dockUser: '', dockWorkdir: '',
    // Output windows and terminals
    tasks: [], procs: {},
    // History
    history: [], historyOpen: false, showBackground: false, lastCmd: null,
    // Console
    consoleLine: '', consoleTTY: false,
    // Layout
    sideCollapsed: store.get('dm-side') === 'collapsed', sideWidth: Number(store.get('dm-side-w')) || 0, navWidth: Number(store.get('dm-nav-w')) || 0, drag: null,
    modal: emptyModal(), toasts: [], toastSeq: 0,

    icon, escapeHTML, markMatches, fmtBytes, fmtLogTime, commandLine, visibleFields, stripAnsi, joinPath, NAV_ICONS, PAGES,
    t(key, vars) { return translate(this.lang, key, vars); },

    async init() {
      this.applyTheme();
      try {
        await waitForWails();
      } catch (e) {
        this.configError = this.t('err.runtime');
        return;
      }
      try {
        const s = await api.GetSettings();
        this.settings = { theme: s.theme, language: s.language };
      } catch (e) { /* keep defaults */ }
      this.applyTheme();
      this.applyLanguage();
      await api.ApplyLanguage(this.lang);
      window.addEventListener('resize', () => { this.winW = window.innerWidth; });
      window.runtime.EventsOn('proc', (ev) => this.onProc(ev));
      window.runtime.EventsOn('history', (ev) => this.onHistory(ev));
      window.runtime.EventsOn('conn:idle', (name) => this.onIdle(name));
      this.startTimer();
      await this.reloadConfig(false);
    },

    // ---------- Preferences ----------
    applyTheme() {
      const th = this.settings.theme;
      const root = document.documentElement;
      if (th === 'light' || th === 'dark') root.dataset.theme = th;
      else delete root.dataset.theme;
      store.set('dm-theme', th);
      for (const task of this.tasks) task.term?.retheme();
      this.detail.term?.retheme();
    },
    applyLanguage() {
      this.lang = this.settings.language || systemLang();
      document.documentElement.lang = this.lang;
      document.title = this.t('app.title');
    },
    async saveSettings() {
      try {
        const s = await api.SaveSettings(this.settings, systemLang());
        this.settings = { theme: s.theme, language: s.language };
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    setTheme(th) { this.settings.theme = th; this.applyTheme(); this.saveSettings(); },
    setLanguage(l) { this.settings.language = l; this.applyLanguage(); this.saveSettings(); },
    saveAutoRefresh() { store.set('dm-auto', String(this.autoRefresh)); this.startTimer(); },
    startTimer() {
      clearInterval(this.timer);
      if (this.autoRefresh > 0) this.timer = setInterval(() => this.tick(), this.autoRefresh * 1000);
    },
    tick() {
      // Not behind a dialog (its form may depend on the list), nor while the
      // previous refresh runs.
      if (this.conn && this.probe && !this.refreshing && !document.hidden && !this.modal.type) this.refresh(true);
    },

    // ---------- Config and connections ----------
    async reloadConfig(manual = true) {
      let st;
      try { st = await api.LoadConfig(); } catch (e) { this.configError = errText(e); return; }
      this.configPath = st.configPath;
      this.configCreated = st.created;
      this.clientOS = st.os || '';
      this.applyState(st);
      if (!this.configError && manual) this.toast(this.t('cfg.reloaded'), 'ok');
    },
    async openConfig() { try { await api.OpenConfig(); } catch (e) { this.toast(errText(e), 'err'); } },
    get connInfo() { return this.connections.find((c) => c.name === this.conn) || null; },
    // applyState shows a (re)loaded config. A shown connection that was changed
    // or removed is left; a changed one is opened again.
    applyState(st) {
      this.configError = st.error || '';
      this.connections = st.connections || [];
      const kept = new Set(st.kept || []);
      for (const name of Object.keys(this.status)) if (!kept.has(name)) delete this.status[name];
      if (this.conn && !kept.has(this.conn)) {
        const name = this.conn;
        const still = this.connections.some((c) => c.name === name);
        this.leave();
        if (still) { this.conn = name; this.connect(); }
      }
    },

    async selectConn(name) {
      if (this.conn === name && (this.probe || this.connecting)) return;
      this.leave();
      this.conn = name;
      await this.connect();
    },
    // leave forgets the shown connection (it stays open in the backend).
    leave() {
      this.stopStreams();
      this.closeDetail();
      this.stopEvents();
      this.conn = ''; this.probe = null; this.connectError = ''; this.connectHint = ''; this.hostKeyPending = false; this.connecting = false;
      this.lists = {}; this.listErrors = {}; this.selected = []; this.stats = {}; this.stacks = [];
      this.history = []; this.lastCmd = null; this.historyOpen = false;
      this.connSeq++;
    },
    async connect() {
      const name = this.conn, seq = ++this.connSeq;
      this.connecting = true; this.connectError = ''; this.connectHint = ''; this.hostKeyPending = false;
      let res;
      try {
        res = await api.Connect(name);
      } catch (e) {
        if (seq !== this.connSeq) return;
        this.connecting = false;
        const msg = errText(e);
        const nl = msg.indexOf('\n');
        this.connectError = nl > 0 ? msg.slice(0, nl) : msg;
        this.connectHint = nl > 0 ? msg.slice(nl + 1) : '';
        this.status[name] = 'error';
        return;
      }
      if (seq !== this.connSeq) return;
      this.connecting = false;
      if (res.hostKey) {
        this.hostKeyPending = true;
        this.connectError = this.t('hk.pending', { host: res.hostKey.host });
        this.openHostKey(res.hostKey, false);
        return;
      }
      this.probe = res.probe;
      this.status[name] = 'ok';
      try { this.history = (await api.History(name)) || []; } catch (e) { /* none */ }
      this.lastCmd = [...this.history].reverse().find((h) => !h.background) || null;
      if (seq !== this.connSeq) return;
      this.sub = VIEWS[this.view]?.sub ? VIEWS[this.view].sub[0].k : '';
      await this.refresh();
    },
    openHostKey(hk, test) {
      this.modal = { ...emptyModal(), type: 'hostkey', hostKey: hk, test, back: test ? this.modal : null };
    },
    async trustHostKey() {
      const m = this.modal;
      try {
        if (m.test) await api.TrustTestHostKey(m.hostKey.fingerprint);
        else await api.TrustHostKey(this.conn, m.hostKey.fingerprint);
      } catch (e) { m.error = errText(e); return; }
      if (m.test) { this.modal = m.back; this.testConn(); return; }
      this.closeModal();
      this.connect();
    },
    cancelHostKey() {
      const m = this.modal;
      if (m.test && m.back) { this.modal = m.back; this.modal.test = { ok: false, text: this.t('hk.notTrusted') }; return; }
      this.closeModal();
    },
    async disconnect(name) {
      let running = 0;
      try { running = await api.Running(name); } catch (e) { /* none */ }
      const go = async () => {
        await api.Disconnect(name);
        delete this.status[name];
        if (this.conn === name) {
          this.leave();
          this.conn = name;
          this.connectError = this.t('conn.disconnectedHint');
        }
        this.toast(this.t('conn.disconnected', { name }), 'ok');
      };
      if (running > 0) {
        this.modal = { ...emptyModal(), type: 'confirm', title: this.t('conn.disconnectTitle'), text: this.t('conn.disconnectRunning', { n: running }), danger: true, onOk: go };
        return;
      }
      await go();
    },
    onIdle(name) {
      delete this.status[name];
      if (this.conn === name) {
        this.stopStreams(false);
        this.probe = null;
        this.connectError = this.t('conn.idleClosed', { name });
      }
    },

    // ---------- Connection editor ----------
    emptyLogin() { return { host: '', port: '', user: '', authMode: 'agent', keyFile: '', passphrase: '', password: '', clearPassphrase: false, hasPassphrase: false, hasPassword: false }; },
    async openConnEditor(name = '') {
      let form = { name: '', type: 'ssh', server: this.emptyLogin(), useJump: false, jump: this.emptyLogin(), distro: '', wslUser: '', docker: '', sudo: true, secretsFrom: '' };
      if (name) {
        try {
          const f = await api.GetConnection(name);
          form = { ...form, ...f, server: { ...this.emptyLogin(), ...f.server, passphrase: '', password: '' }, jump: { ...this.emptyLogin(), ...f.jump, passphrase: '', password: '' }, secretsFrom: name };
        } catch (e) { this.toast(errText(e), 'err'); return; }
      }
      this.modal = { ...emptyModal(), type: 'conn', conn: { form, oldName: name, missing: [] } };
      if (form.type === 'wsl') this.loadDistros();
    },
    // WSL connections exist only on Windows (an existing one stays editable).
    get connTypes() {
      return ['ssh', 'local', ...(this.clientOS === 'windows' || this.modal.conn?.form?.type === 'wsl' ? ['wsl'] : [])];
    },
    connType(type) {
      const f = this.modal.conn.form;
      f.type = type;
      f.sudo = type === 'ssh';
      this.modal.test = null;
      if (type === 'wsl' && !this.modal.distros) this.loadDistros();
    },
    async loadDistros() {
      try { this.modal.distros = (await api.ListWSL()) || []; this.modal.distroError = ''; } catch (e) { this.modal.distros = []; this.modal.distroError = errText(e); }
    },
    connMissing() {
      const f = this.modal.conn.form, miss = [];
      if (!f.name.trim()) miss.push('name');
      const login = (l, p) => {
        if (!l.host.trim()) miss.push(p + 'host');
        if (!l.user.trim()) miss.push(p + 'user');
        if (l.authMode === 'key' && !l.keyFile.trim()) miss.push(p + 'keyFile');
        if (l.authMode === 'password' && !l.password && !l.hasPassword) miss.push(p + 'password');
      };
      if (f.type === 'ssh') { login(f.server, 'server.'); if (f.useJump) login(f.jump, 'jump.'); }
      if (f.type === 'wsl' && !f.distro.trim()) miss.push('distro');
      return miss;
    },
    isMissing(k) { return this.modal.conn?.missing.includes(k); },
    async testConn() {
      const m = this.modal;
      const miss = this.connMissing();
      m.conn.missing = miss;
      if (miss.length) { m.test = { ok: false, text: this.t('conn.missing') }; return; }
      m.testing = true; m.test = null;
      try {
        const r = await api.TestConnection(m.conn.form);
        if (this.modal !== m) return;
        if (r.hostKey) { m.testing = false; this.openHostKey(r.hostKey, true); return; }
        const p = r.probe;
        m.test = { ok: true, text: this.t('conn.testOk', { server: p.server, compose: p.compose || this.t('conn.none'), buildx: p.buildx || this.t('conn.none') }) + (p.sudo ? this.t('conn.sudoOk') : '') };
        if (p.composeUserOnly) m.test.warn = this.t('conn.composeUserOnly');
      } catch (e) { m.test = { ok: false, text: errText(e) }; }
      m.testing = false;
    },
    async saveConn() {
      const m = this.modal;
      const miss = this.connMissing();
      m.conn.missing = miss;
      if (miss.length) { m.error = this.t('conn.missing'); return; }
      m.busy = true; m.error = '';
      try {
        const st = await api.SaveConnection(m.conn.oldName, m.conn.form);
        this.closeModal();
        this.applyState(st);
        this.toast(this.t('conn.saved'), 'ok');
      } catch (e) { m.error = errText(e); }
      m.busy = false;
    },
    deleteConn() {
      const name = this.modal.conn.oldName;
      this.modal = { ...emptyModal(), type: 'confirm', title: this.t('conn.deleteTitle'), text: this.t('conn.deleteText', { name }), danger: true,
        onOk: async () => { this.applyState(await api.DeleteConnection(name)); this.toast(this.t('conn.deleted', { name }), 'ok'); } };
    },
    async pickKeyFile(login) {
      try { const p = await api.PickOpenFile(this.t('conn.pickKey'), []); if (p) login.keyFile = p; } catch (e) { this.toast(errText(e), 'err'); }
    },

    // ---------- Pages ----------
    get viewDef() { return VIEWS[this.view] || null; },
    // subs are the sub-pages that this Buildx has.
    get subs() {
      return (this.viewDef?.sub || []).filter((s) => !s.minBuildx || versionAtLeast(this.probe?.buildx, s.minBuildx));
    },
    // viewNeeds explains why page v cannot be used here, or returns ''.
    viewNeeds(v) {
      const need = VIEWS[v]?.needs;
      if (!need || !this.probe) return '';
      const sw = this.probe.info?.Swarm || {};
      if (need === 'compose' && !this.probe.compose) return this.t('need.compose');
      if (need === 'buildx' && !this.probe.buildx) return this.t('need.buildx');
      if (need === 'manager') {
        if (sw.LocalNodeState !== 'active') return this.t('need.swarm');
        if (!sw.ControlAvailable) return this.t('need.manager');
      }
      return '';
    },
    navCount(v) {
      if (!this.probe) return '';
      if (v === 'compose') return this.lists.containers ? this.composeRows().length : '';
      const l = this.lists[this.listKey(v)];
      return Array.isArray(l) ? l.length : '';
    },
    setView(v) {
      if (this.view === v) return;
      if (this.view === 'events') this.stopEvents();
      this.view = v;
      this.sub = VIEWS[v]?.sub ? VIEWS[v].sub[0].k : '';
      this.filter = 'all'; this.search = ''; this.selected = []; this.menu = '';
      this.closeDetail();
      this.refresh();
    },
    setSub(k) { if (this.sub === k) return; this.sub = k; this.selected = []; this.closeDetail(); this.refresh(); },
    listKey(v = this.view) {
      const def = VIEWS[v];
      if (!def?.sub) return v;
      return v + ':' + (v === this.view && this.sub ? this.sub : def.sub[0].k);
    },

    // refresh loads the list of the page (and what it depends on).
    async refresh(quiet = false) {
      if (!this.conn || !this.probe) return;
      const seq = this.connSeq;
      this.refreshing = true;
      try {
        const v = this.view;
        const need = new Set();
        if (VIEWS[v] && !VIEWS[v].derived && !this.viewNeeds(v)) need.add(v);
        // The container list also feeds Compose and the "in use" columns.
        if (['containers', 'compose', 'images', 'volumes'].includes(v)) need.add('containers');
        if (v === 'services' && !this.viewNeeds('stacks')) need.add('stacks');
        const jobs = [...need].map((x) => this.loadList(x, quiet));
        if (v === 'system') jobs.push(this.loadSystem(quiet));
        await Promise.all(jobs);
        if (seq !== this.connSeq) return;
        if (v === 'services') this.lists.services = (this.lists.services || []).map((s) => ({ ...s, stack: this.stackOfService(s.Name) }));
        this.ensureStats();
        if (this.detail.id && ['tasks', 'services', 'nodeTasks', 'stackServices', 'stackTasks'].includes(this.detail.tab)) this.loadTab(true);
        this.lastRefresh = new Date().toLocaleTimeString();
      } finally {
        if (seq === this.connSeq) this.refreshing = false;
      }
    },
    async loadList(v, quiet) {
      const def = VIEWS[v];
      const sub = def.sub ? (v === this.view && this.sub ? this.sub : def.sub[0].k) : '';
      const key = def.sub ? v + ':' + sub : v;
      const ctx = { sub, probe: this.probe };
      const conn = this.conn, seq = this.connSeq;
      if (!this.lists[key]) this.loading[key] = true;
      try {
        const r = await api.Run(conn, def.list(ctx), { background: true });
        if (seq !== this.connSeq) return;
        if (r.code !== 0) {
          this.listErrors[key] = ((r.stderr || '').trim() + (r.hint ? '\n' + r.hint : '')) || this.t('cmd.failed', { code: r.code });
          this.lists[key] = this.lists[key] || [];
        } else {
          this.listErrors[key] = '';
          this.lists[key] = def.parse ? def.parse(r.stdout, ctx) : parseJSON(r.stdout).map((x) => ({ ...x, id: def.id(x) }));
          if (v === 'stacks') this.stacks = this.lists[key].map((s) => s.Name);
        }
      } catch (e) {
        if (seq !== this.connSeq) return;
        this.listErrors[key] = errText(e);
        if (!quiet) this.toast(errText(e), 'err');
      }
      this.loading[key] = false;
      // Forget the selection of rows that are gone.
      if (v === this.view || (v === 'containers' && this.view === 'compose')) {
        const ids = new Set(this.rowsAll().map((r) => this.rowId(r)));
        this.selected = this.selected.filter((id) => ids.has(id));
        if (this.detail.id && this.detail.view === this.view && !ids.has(this.detail.id)) this.closeDetail();
      }
    },
    stackOfService(name) {
      return this.stacks.filter((st) => name.startsWith(st + '_')).sort((a, b) => b.length - a.length)[0] || '';
    },
    composeRows() { return composeProjects(this.lists.containers || []); },
    rowsAll() {
      if (this.view === 'compose') return this.composeRows();
      return this.lists[this.listKey()] || [];
    },
    rowId(r) { return this.view === 'compose' ? r.name : r.id; },
    get rows() {
      const def = this.viewDef;
      if (!def) return [];
      let rows = this.rowsAll();
      const f = def.filters?.find((x) => x.k === this.filter);
      if (f) rows = rows.filter((r) => f.test(r, this));
      // docker lists containers by creation time, which changes the order of
      // those created together (Compose): sort by name instead.
      if (this.view === 'containers') rows = rows.slice().sort((a, b) => a.name.localeCompare(b.name));
      const q = this.search.trim().toLowerCase();
      if (q) rows = rows.filter((r) => this.cols.some((c) => String(c.fmt ? c.fmt(r, this) : r[c.k] ?? '').toLowerCase().includes(q)) || String(r.id || '').toLowerCase().includes(q));
      return rows;
    },
    // grouped returns the rows with group headings ({ group } items).
    get grouped() {
      const def = this.viewDef;
      const rows = this.rows;
      if (!def?.group) return rows.map((r) => ({ row: r, key: 'r:' + this.rowId(r) }));
      const groups = new Map();
      for (const r of rows) {
        const g = def.group(r) || '';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(r);
      }
      const names = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
      const out = [];
      for (const g of names) {
        if (names.length > 1 || g) out.push({ group: g, key: 'g:' + g, count: groups.get(g).length });
        for (const r of groups.get(g)) out.push({ row: r, key: 'r:' + this.rowId(r) });
      }
      return out;
    },
    groupLabel(g) {
      if (!g) return this.t('group.none');
      if (g.startsWith('stack:')) return this.t('group.stack', { name: g.slice(6) });
      return this.t('group.compose', { name: g });
    },
    // cols are the columns that fit: a column with min is shown when the
    // list is at least that wide.
    get cols() {
      const d = this.viewDef;
      if (!d) return [];
      const all = d.colsFor ? d.colsFor(this) : d.cols;
      const { side, nav } = this.paneWidths, width = this.winW - side - nav;
      return all.filter((c) => !c.min || width >= c.min);
    },
    winW: window.innerWidth || 1280,
    // paneWidths are the widths the connection list and the page list are shown
    // at: as dragged, but in a narrower window the page list and then the
    // connection list give way (down to their defaults) to keep MIN_LIST for
    // the list.
    get paneWidths() {
      let side = this.sideCollapsed ? 0 : this.sideWidth || PANE_WIDTH.side[2], nav = this.navWidth || PANE_WIDTH.nav[2];
      let over = side + nav + MIN_LIST - this.winW;
      const give = (w, which) => { const d = Math.min(Math.max(over, 0), Math.max(0, w - PANE_WIDTH[which][2])); over -= d; return w - d; };
      nav = give(nav, 'nav');
      if (side) side = give(side, 'side');
      return { side, nav };
    },
    get toolbarActions() {
      const d = this.viewDef;
      return d ? (d.actionsFor ? d.actionsFor(this) : d.actions).filter((a) => !a.minApi || versionAtLeast(this.probe?.api, a.minApi)) : [];
    },
    get rowActionList() { const d = this.viewDef; return d ? (d.rowActionsFor ? d.rowActionsFor(this) : d.rowActions) : []; },
    cell(col, r) { return col.html ? col.html(r, this) : escapeHTML(col.fmt ? (col.fmt(r, this) ?? '') : (r[col.k] ?? '')); },
    // openMenu opens the "more" menu of a row at its button. The menu is
    // fixed to the window, outside the list: the cells and the scrolling list
    // would cut it off. It opens upwards when there is more room above.
    openMenu(key, row, ev) {
      if (this.menu === key) { this.menu = ''; return; }
      this.menuRow = row; this.menuRowKey = key;
      const r = ev.currentTarget.getBoundingClientRect(), h = window.innerHeight;
      const below = h - r.bottom - 12, above = r.top - 12, right = Math.max(8, (window.innerWidth || r.right) - r.right);
      this.menuStyle = below >= 240 || below >= above
        ? `top:${Math.round(r.bottom + 4)}px;bottom:auto;right:${Math.round(right)}px;max-height:${Math.round(below)}px`
        : `top:auto;bottom:${Math.round(h - r.top + 4)}px;right:${Math.round(right)}px;max-height:${Math.round(above)}px`;
      this.menu = key;
    },
    // The actions that do not fit on the row, the destructive ones last.
    get menuActions() {
      const r = this.menuRow;
      const all = r ? [...this.actionsFor([r], false).slice(3), ...this.actionsFor([r], true)] : [];
      return [...all.filter((a) => !a.danger), ...all.filter((a) => a.danger)];
    },
    actionsFor(rows, more) {
      return this.rowActionList.filter((a) => !!a.more === more && this.actionUsable(a, rows));
    },
    actionUsable(a, rows) {
      if (!rows.length) return false;
      if (rows.length > 1 && !a.bulk) return false;
      if (a.when && !a.when(rows, this)) return false;
      if (a.minCompose && !(this.probe?.composeCmd === 'docker compose' && versionAtLeast(this.probe.compose, a.minCompose))) return false;
      if (a.minApi && !versionAtLeast(this.probe?.api, a.minApi)) return false;
      return true;
    },
    get selectedRows() { const ids = new Set(this.selected); return this.rowsAll().filter((r) => ids.has(this.rowId(r))); },
    toggleSelect(id, ev) {
      const list = this.rows.map((r) => this.rowId(r));
      if (ev?.shiftKey && this.lastClicked && list.includes(this.lastClicked)) {
        const [a, b] = [list.indexOf(this.lastClicked), list.indexOf(id)].sort((x, y) => x - y);
        this.selected = [...new Set([...this.selected, ...list.slice(a, b + 1)])];
      } else if (this.selected.includes(id)) this.selected = this.selected.filter((x) => x !== id);
      else this.selected = [...this.selected, id];
      this.lastClicked = id;
    },
    toggleAll() {
      const ids = this.rows.map((r) => this.rowId(r));
      this.selected = ids.length && ids.every((id) => this.selected.includes(id)) ? [] : ids;
    },

    // Helpers used by the columns.
    stateText(r) {
      if (r.state === 'exited') return this.t('state.exitedCode', { code: r.exit ?? '?' });
      return this.t('state.' + r.state);
    },
    statsFor(r) { return this.stats[(r.id || '').slice(0, 12)] || this.stats[r.name] || null; },
    statOf(r, k) { const s = this.statsFor(r); return s && r.state === 'running' ? s[k] : r.state === 'running' ? '…' : '—'; },
    memOf(r) { const s = this.statsFor(r); return s && r.state === 'running' ? (s.MemUsage || '').split(' / ')[0] : r.state === 'running' ? '…' : '—'; },
    imageUsers(img) {
      const short = img.ID.replace(/^sha256:/, '').slice(0, 12);
      return (this.lists.containers || []).filter((c) => c.Image === img.ref || (img.Tag === 'latest' && c.Image === img.Repository) || c.Image === short || c.Image === img.ID);
    },
    imageUsed(img) { return this.imageUsers(img).length > 0; },
    imageUsedText(img) {
      const n = this.imageUsers(img).length;
      return n ? this.t('used.containers', { n }) : this.t('used.no');
    },
    volumeUsedText(vol) {
      const n = (this.lists.containers || []).filter((c) => (c.Mounts || '').split(',').map((s) => s.trim()).includes(vol.Name)).length;
      return n ? this.t('used.containers', { n }) : this.t('used.no');
    },

    // ---------- Live stats ----------
    // While the container list is shown, docker stats runs in the background
    // and updates the CPU and memory columns.
    ensureStats() {
      const want = this.view === 'containers' && !!this.conn && !!this.probe && (this.lists.containers || []).some((c) => c.state === 'running');
      if (want && !this.statsProc) {
        this.statsProc = 'pending';
        const seq = this.connSeq;
        api.Start(this.conn, ['stats', '--format', '{{json .}}'], { background: true }).then((id) => {
          if (this.statsProc !== 'pending' || seq !== this.connSeq) { api.Stop(id); return; }
          this.statsProc = id;
          this.procs[id] = { onOut: (s) => this.onStats(s), onEnd: () => { delete this.procs[id]; if (this.statsProc === id) this.statsProc = ''; } };
        }, () => { if (this.statsProc === 'pending') this.statsProc = ''; });
      } else if (!want && this.statsProc) {
        if (this.statsProc !== 'pending') api.Stop(this.statsProc);
        this.statsProc = '';
      }
    },
    onStats(chunk) {
      const { rows, rest } = statsFrames(this.statsBuf + chunk);
      this.statsBuf = rest.length > 1 << 16 ? '' : rest;
      for (const r of rows) {
        const key = (r.ID || r.Container || '').slice(0, 12);
        if (key) this.stats[key] = r;
        if (r.Name) this.stats[r.Name] = r;
      }
    },
    stopStreams(stopBackend = true) {
      if (this.statsProc && this.statsProc !== 'pending' && stopBackend) api.Stop(this.statsProc);
      this.statsProc = ''; this.statsBuf = '';
      this.stopLogs(stopBackend);
    },

    // ---------- Actions and forms ----------
    actionCtx(a, rows) {
      const p = this.probe || {};
      const base = {
        ids: rows.map((r) => this.rowId(r)), id: rows[0] ? this.rowId(rows[0]) : '', name: rows[0]?.name || rows[0]?.Name || '',
        buildx: !!p.buildx, sub: this.sub, kind: this.sub,
        newSignal: versionAtLeast(p.api, '1.42'), newSave: versionAtLeast(p.client, '28'), newVolumePrune: versionAtLeast(p.api, '1.42'),
        newScale: p.composeCmd === 'docker compose' && versionAtLeast(p.compose, '2.24'),
        newCommit: versionAtLeast(p.client, '29'), compose: p.composeCmd === 'docker compose' ? p.compose : '',
      };
      if (this.view === 'compose' && rows[0]) {
        base.base = composeBase(this.projectOf(rows[0]));
        base.services = rows[0].services;
      }
      const extra = typeof a.ctx === 'function' ? a.ctx(rows, this) : a.ctx || {};
      return { ...base, ...extra };
    },
    async doAction(a, rows = []) {
      this.menu = '';
      if (a.tab) { this.openDetail(rows[0], a.tab); return; }
      if (a.needsFiles && rows[0] && !rows[0].files?.length) { this.toast(this.t(rows[0].stdin ? 'compose.stdinNoFiles' : 'compose.noFiles'), 'err'); return; }
      const ctx = this.actionCtx(a, rows);
      if (a.form) { this.openForm(a.form, ctx); return; }
      const spec = { args: a.args(rows, this), mode: a.mode || 'run', result: a.result, fileName: a.fileName ? a.fileName(rows) : '', title: this.t(a.label) };
      if (a.confirm) { this.confirmRun(spec, !!a.danger); return; }
      await this.exec(spec);
    },
    openForm(id, ctx = {}) {
      const form = FORMS[id];
      this.modal = { ...emptyModal(), type: 'form', form, formId: id, ctx, values: formDefaults(form, ctx), title: this.t(formTitle(form, ctx)), danger: formDanger(form, ctx) };
    },
    fieldLabel(fd) { return this.t(fd.label || 'f.' + fd.k); },
    fieldOpts(fd) { return typeof fd.opts === 'function' ? fd.opts(this.modal.ctx) : fd.opts || []; },
    optLabel(fd, o) {
      if (o === '') return this.t('f.default');
      if (fd.type === 'radio') return this.t('opt.' + o);
      return o;
    },
    // formPreview is the command the form would run (or why it cannot).
    get formPreview() {
      const m = this.modal;
      if (m.type !== 'form') return { text: '', error: '' };
      try {
        const spec = buildForm(m.form, m.values, m.ctx);
        let text = commandLine(spec.args, this.cmdOpts());
        if (spec.stdin !== undefined) text += '  ' + this.t('form.withStdin');
        if (spec.inFile) text = this.t('form.fromFile', { file: spec.inFile }) + ' | ' + text;
        if (spec.inDir) text = this.t('form.fromDir', { dir: spec.inDir }) + ' | ' + text;
        if (formMode(m.form, m.values) === 'download') text += '  ' + this.t('form.toFile');
        return { text, error: '' };
      } catch (e) { return { text: '', error: errText(e) }; }
    },
    cmdOpts() { return { sudo: !!this.probe?.sudo, compose: this.probe?.composeCmd || 'docker compose' }; },
    get formMissing() { const m = this.modal; return m.type === 'form' ? missingFields(m.form, m.values, m.ctx).map((f) => f.k) : []; },
    async pickLocal(fd) {
      try {
        const p = fd.type === 'localdir' ? await api.PickDir(this.t('dlg.pickDir'))
          : await api.PickOpenFile(this.t('dlg.pickFile'), fd.filter === 'tar' ? [{ name: this.t('dlg.tar'), pattern: '*.tar;*.tar.gz;*.tgz;*.tar.xz' }] : []);
        if (p) this.modal.values[fd.k] = p;
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    toggleService(fd, s) {
      const list = this.modal.values[fd.k];
      this.modal.values[fd.k] = list.includes(s) ? list.filter((x) => x !== s) : [...list, s];
    },
    async submitForm() {
      const m = this.modal;
      if (m.busy) return;
      if (this.formMissing.length) {
        m.error = this.t('form.missing', { fields: this.formMissing.map((k) => this.fieldLabel(m.form.fields.find((f) => f.k === k))).join(this.t('list.sep')) });
        return;
      }
      let spec;
      try { spec = buildForm(m.form, m.values, m.ctx); } catch (e) { m.error = errText(e); return; }
      spec.mode = formMode(m.form, m.values);
      spec.title = m.title;
      spec.result = m.form.result;
      // Destructive commands: the first click shows the command once more.
      if (m.danger && !m.confirmed) { m.confirmed = true; m.error = ''; m.confirmText = this.t('form.confirmDanger'); return; }
      m.busy = true; m.error = '';
      const ok = await this.exec(spec, m);
      if (this.modal === m) { m.busy = false; if (ok) this.closeModal(); }
    },
    confirmRun(spec, danger) {
      this.modal = { ...emptyModal(), type: 'confirm', title: spec.title, spec, danger, text: commandLine(spec.args, this.cmdOpts()), onOk: (m) => this.exec(spec, m) };
    },
    async confirmOk() {
      const m = this.modal;
      if (m.busy) return;
      m.busy = true; m.error = '';
      try {
        const ok = await m.onOk(m);
        // An error stays in the dialog; otherwise it closes.
        m.busy = false;
        if (this.modal === m && !(ok === false && m.error)) this.closeModal();
      } catch (e) { m.error = errText(e); m.busy = false; }
    },
    // exec runs a command spec: quick (result or error shown), in an output
    // window, on a terminal, or into a local file. It returns true when the
    // dialog that started it may close.
    async exec(spec, fromModal = null) {
      const conn = this.conn;
      // A local file or folder goes on standard input: only streams carry it.
      const mode = (spec.inFile || spec.inDir) && (spec.mode || 'run') === 'run' ? 'stream' : spec.mode || 'run';
      try {
        if (mode === 'run') {
          // No time limit: removing many images can take minutes. After a
          // moment the dialog (or a small window) shows the time and a stop button.
          const id = 'q' + (++runSeq);
          let slow = null;
          const timer = setTimeout(() => { slow = this.showRunning(id, spec, fromModal); }, SLOW_RUN_MS);
          let r;
          try {
            r = await api.Run(conn, spec.args, { stdin: spec.stdin || '', background: false, timeout: -1, id });
          } finally {
            clearTimeout(timer);
            slow?.done();
          }
          // The small window closes; results and errors show as usual.
          if (slow?.own && this.modal === slow.modal) this.modal = emptyModal();
          if (r.code !== 0) {
            const msg = ((r.stderr || r.stdout || '').trim() || this.t('cmd.failed', { code: r.code })) + (r.hint ? '\n\n' + r.hint : '');
            if (fromModal && this.modal === fromModal) { fromModal.error = msg; return false; }
            this.showResult(spec.title, msg, true);
            return false;
          }
          this.refresh(true);
          if (spec.result === 'searchResult') { this.showRows(spec.title, parseJSON(r.stdout)); return false; }
          if (spec.result === 'text') { this.showResult(spec.title, r.stdout.trim() || this.t('cmd.ok'), false); return false; }
          this.toast(this.t('cmd.done', { cmd: spec.title }), 'ok');
          return true;
        }
        let outFile = '';
        if (mode === 'download') {
          outFile = await api.PickSaveFile(this.t('dlg.saveTo'), spec.fileName || 'download', []);
          if (!outFile) return false;
        }
        const opts = { stdin: mode === 'tty', tty: mode === 'tty', rows: 30, cols: 110, background: false,
          inText: spec.stdin || '', inFile: spec.inFile || '', inDir: spec.inDir || '', ignore: !!spec.ignore, outFile, extract: !!spec.extract };
        const id = await api.Start(conn, spec.args, opts);
        const task = this.addTask({ id, conn, title: spec.title, cmd: commandLine(spec.args, this.cmdOpts()), kind: mode === 'tty' ? 'tty' : mode === 'download' ? 'download' : 'stream', outFile });
        if (mode === 'tty') this.$nextTick(() => this.mountTerm(task));
        return true;
      } catch (e) {
        if (fromModal && this.modal === fromModal) { fromModal.error = errText(e); return false; }
        this.toast(errText(e), 'err');
        return false;
      }
    },
    // showRunning shows that quick command id still runs: in the dialog that
    // started it, or in a small window when none is open. It returns
    // { modal, own, done }.
    showRunning(id, spec, fromModal) {
      let m = fromModal && this.modal === fromModal ? fromModal : null, own = false;
      if (!m && !this.modal.type) {
        this.modal = { ...emptyModal(), type: 'running', title: spec.title, text: commandLine(spec.args, this.cmdOpts()) };
        m = this.modal; own = true;
      }
      if (!m) return null;
      const since = Date.now();
      m.running = { id, secs: Math.round(SLOW_RUN_MS / 1000), stopping: false };
      const iv = setInterval(() => { if (m.running) m.running.secs = Math.round((Date.now() - since + SLOW_RUN_MS) / 1000); }, 1000);
      return { modal: m, own, done: () => { clearInterval(iv); m.running = null; } };
    },
    stopRun(m) { if (m.running && !m.running.stopping) { m.running.stopping = true; api.StopRun(m.running.id); } },
    showResult(title, text, error) { this.modal = { ...emptyModal(), type: 'result', title, text, error: error ? 'x' : '' }; },
    showRows(title, rows) { this.modal = { ...emptyModal(), type: 'rows', title, rows }; },

    // ---------- Output windows and terminals ----------
    addTask(t) {
      const task = Alpine.reactive({ out: '', ended: false, code: null, error: '', hint: '', progress: 0, total: 0, started: Date.now(), ms: 0, term: null, pending: [], ...t });
      this.tasks.push(task);
      this.procs[t.id] = {
        onOut: (s) => { task.out = (task.out + s).slice(-TASK_OUTPUT); this.$nextTick(() => this.scrollTask(task)); },
        onTTY: (bytes) => { if (task.term) task.term.write(bytes); else task.pending.push(bytes); },
        onProgress: (p, total) => { task.progress = p; task.total = total; },
        onEnd: (ev) => {
          task.ended = true; task.code = ev.code; task.error = ev.error || ''; task.hint = ev.hint || ''; task.ms = Date.now() - task.started;
          if (task.kind === 'tty') task.term?.write(new TextEncoder().encode('\r\n' + this.t('term.ended', { code: ev.code }) + '\r\n'));
          if (ev.code === 0) this.refresh(true);
          if (task.kind === 'download' && ev.code === 0) this.toast(this.t('task.saved', { path: task.outFile }), 'ok');
        },
      };
      this.modal = { ...emptyModal(), type: 'task', task };
      return task;
    },
    scrollTask(task) {
      const el = document.querySelector('.taskout[data-id="' + task.id + '"]');
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
    },
    get runningTasks() { return this.tasks.filter((x) => !x.ended && x.conn === this.conn); },
    get connTasks() { return this.tasks.filter((x) => x.conn === this.conn); },
    showTask(task) { this.modal = { ...emptyModal(), type: 'task', task }; if (task.kind === 'tty') this.$nextTick(() => this.mountTerm(task)); },
    stopTask(task) { api.Stop(task.id); },
    dropTask(task) {
      if (!task.ended) api.Stop(task.id);
      task.term?.dispose();
      this.tasks = this.tasks.filter((x) => x !== task);
      delete this.procs[task.id];
      if (this.modal.task === task) this.modal = emptyModal();
    },
    mountTerm(task) {
      const el = document.querySelector('.term-host[data-id="' + task.id + '"]');
      if (!el) return;
      if (task.term) { task.term.attach(el); return; }
      task.term = createTerminal(el, {
        onData: (d) => { if (!task.ended) api.Write(task.id, b64(d), true); },
        onResize: (rows, cols) => { if (!task.ended) api.Resize(task.id, rows, cols); },
      });
      for (const b of task.pending) task.term.write(b);
      task.pending = [];
      task.term.focus();
    },
    onProc(ev) {
      const h = this.procs[ev.id];
      if (!h) return;
      if (ev.out !== undefined) h.onOut?.(ev.out);
      if (ev.err !== undefined) (h.onErr || h.onOut)?.(ev.err);
      if (ev.tty !== undefined) {
        const bin = atob(ev.tty);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        h.onTTY?.(bytes);
      }
      if (ev.progress !== undefined) h.onProgress?.(ev.progress, ev.total);
      if (ev.end) { h.onEnd?.(ev); if (!this.tasks.some((x) => x.id === ev.id)) delete this.procs[ev.id]; }
    },
    taskStatus(task) {
      if (!task.ended) return task.total ? this.t('task.progress', { done: fmtBytes(task.progress), total: fmtBytes(task.total) }) : task.progress ? fmtBytes(task.progress) : this.t('task.running');
      if (task.code === 0) return this.t('task.ok', { s: (task.ms / 1000).toFixed(1) });
      return task.error || this.t('task.failed', { code: task.code });
    },

    // ---------- Detail dock ----------
    get tabs() { const d = this.viewDef; return d ? (d.tabsFor ? d.tabsFor(this) : d.tabs || []) : []; },
    openDetail(row, tab) {
      const id = this.rowId(row);
      if (this.detail.id === id && this.detail.view === this.view && !tab) { this.closeDetail(); return; }
      const keepTab = this.detail.view === this.view && this.tabs.includes(this.detail.tab) ? this.detail.tab : '';
      this.closeDetail();
      this.files.path = '/';
      this.detail = { ...emptyDetail(), view: this.view, id, row, tab: tab || keepTab || this.tabs[0] || '' };
      this.loadTab();
    },
    closeDetail() {
      this.stopLogs();
      this.stopDockTerm();
      this.detail = emptyDetail();
    },
    get detailRow() {
      if (!this.detail.id) return null;
      return this.rowsAll().find((r) => this.rowId(r) === this.detail.id) || this.detail.row;
    },
    setTab(tab) {
      if (this.detail.tab === tab) return;
      this.stopLogs();
      this.stopDockTerm();
      this.detail.tab = tab;
      this.detail.error = ''; this.detail.text = ''; this.detail.data = null;
      this.loadTab();
    },
    // loadTab fills the current tab of the dock.
    async loadTab(quiet = false) {
      const d = this.detail, r = this.detailRow, seq = ++d.seq, conn = this.conn;
      if (!r) return;
      const run = async (args) => {
        const res = await api.Run(conn, args, { background: true });
        if (res.code !== 0) throw new Error(((res.stderr || '').trim() || this.t('cmd.failed', { code: res.code })) + (res.hint ? '\n' + res.hint : ''));
        return res.stdout;
      };
      const mine = () => seq === this.detail.seq && this.detail === d;
      if (!quiet) { d.loading = true; d.error = ''; }
      try {
        switch (d.tab) {
          case 'overview': case 'inspect': {
            const kind = { containers: 'container', images: 'image', volumes: 'volume', networks: 'network', services: 'service', nodes: 'node', secrets: this.sub, contexts: this.sub }[this.view];
            const data = parseInspect(await run([kind, 'inspect', this.view === 'images' ? r.ID : r.id]));
            if (!mine()) return;
            d.data = data[0] || null;
            d.text = JSON.stringify(data.length === 1 ? data[0] : data, null, 2);
            break;
          }
          case 'logs':
            if (this.view === 'compose') this.startLogs([...composeBase(this.projectOf(r)), 'logs'], '');
            else this.startLogs(['logs'], r.id);
            break;
          case 'serviceLogs': this.startLogs(['service', 'logs'], r.Name); break;
          case 'terminal': this.$nextTick(() => this.startDockTerm()); break;
          case 'files': await this.listFiles(this.files.path || '/'); break;
          case 'stats': break; // shown from the stats stream
          case 'top': {
            const out = await run(this.view === 'compose' ? [...composeBase(this.projectOf(r)), 'top'] : ['top', r.id]);
            if (!mine()) return;
            d.text = out; d.data = this.view === 'compose' ? null : parseColumns(out);
            break;
          }
          case 'diff': { const out = await run(['diff', r.id]); if (mine()) d.text = out.trim() || this.t('diff.none'); break; }
          case 'history': { const out = await run(['history', '--no-trunc', '--format', '{{json .}}', r.ID]); if (mine()) d.data = parseJSON(out); break; }
          case 'services': {
            const out = await run([...composeBase(this.projectOf(r)), 'ps', '-a', '--format', 'json']);
            if (mine()) d.data = normalizeComposePs(out);
            break;
          }
          case 'file': if (!quiet) await this.loadComposeFile(r); break;
          case 'config': { const out = await run([...composeBase(this.projectOf(r)), 'config']); if (mine()) d.text = out; break; }
          case 'images': { const out = await run([...composeBase(this.projectOf(r)), 'images']); if (mine()) d.text = out; break; }
          case 'tasks': case 'stackTasks': case 'nodeTasks': {
            const args = d.tab === 'tasks' ? ['service', 'ps', '--no-trunc', '--format', '{{json .}}', r.Name]
              : d.tab === 'stackTasks' ? ['stack', 'ps', '--no-trunc', '--format', '{{json .}}', r.Name] : ['node', 'ps', '--no-trunc', '--format', '{{json .}}', r.ID];
            const out = await run(args);
            if (mine()) d.data = parseJSON(out);
            break;
          }
          case 'stackServices': { const out = await run(['stack', 'services', '--format', '{{json .}}', r.Name]); if (mine()) d.data = parseJSON(out); break; }
          case 'builderInspect': { const out = await run(['buildx', 'inspect', r.name]); if (mine()) d.text = out; break; }
          case 'buildInspect': { const out = await run(['buildx', 'history', 'inspect', r.id]); if (mine()) d.text = out; break; }
        }
      } catch (e) {
        if (mine() && !quiet) d.error = errText(e);
      }
      if (mine()) d.loading = false;
    },
    projectOf(p) { return { project: p.name, files: p.files, workdir: p.workdir, envFiles: p.envFiles }; },
    // Overview of a container from docker inspect.
    get overview() {
      const c = this.detail.data;
      if (!c || this.detail.tab !== 'overview') return null;
      const env = (c.Config?.Env || []).map((e) => {
        const eq = e.indexOf('=');
        const k = eq > 0 ? e.slice(0, eq) : e;
        return { k, v: eq > 0 ? e.slice(eq + 1) : '', secret: SECRET_ENV.test(k) };
      });
      return {
        image: c.Config?.Image, cmd: [...(c.Config?.Entrypoint || []), ...(c.Config?.Cmd || [])].map(quoteArg).join(' '),
        created: fmtLogTime(c.Created), started: c.State?.StartedAt && !c.State.StartedAt.startsWith('0001') ? fmtLogTime(c.State.StartedAt) : '—',
        restart: (c.HostConfig?.RestartPolicy?.Name || 'no') + (c.RestartCount ? ' · ' + this.t('ov.restarts', { n: c.RestartCount }) : ''),
        health: c.State?.Health?.Status || '',
        ports: Object.entries(c.NetworkSettings?.Ports || {}).flatMap(([p, b]) => (b || []).map((x) => `${x.HostIp || '0.0.0.0'}:${x.HostPort} → ${p}`).concat(b ? [] : [p])),
        mounts: (c.Mounts || []).map((m) => `${m.Name || m.Source} → ${m.Destination}${m.RW === false ? ' (ro)' : ''}`),
        networks: Object.entries(c.NetworkSettings?.Networks || {}).map(([n, v]) => `${n}${v.IPAddress ? ' · ' + v.IPAddress : ''}`),
        env, labels: Object.entries(c.Config?.Labels || {}).map(([k, v]) => `${k}=${v}`),
      };
    },
    showSecrets: false,

    // Logs: docker logs -f runs while the tab is open.
    startLogs(cmd, target) {
      this.stopLogs();
      const lg = this.logs;
      lg.lines = []; lg.partial = ''; lg.ended = false;
      const args = [...cmd, '--tail', String(Number(lg.tail) > 0 ? Number(lg.tail) : 500)];
      if (lg.timestamps) args.push('--timestamps');
      if (lg.follow) args.push('-f');
      if (target) args.push(target);
      const seq = this.detail.seq, conn = this.conn;
      api.Start(conn, args, { background: !lg.follow }).then((id) => {
        if (this.detail.seq !== seq || !['logs', 'serviceLogs'].includes(this.detail.tab) || this.conn !== conn) { api.Stop(id); return; }
        lg.proc = id;
        const add = (s) => { if (lg.proc === id) this.addLogText(s); };
        this.procs[id] = { onOut: add, onErr: add, onEnd: (ev) => {
          delete this.procs[id];
          if (lg.proc !== id) return;
          lg.ended = true; lg.proc = '';
          if (lg.partial) this.addLogText('\n');
          if (ev.code !== 0 && ev.error) lg.lines.push({ time: '', text: ev.error, level: 'error' });
        } };
      }, (e) => { this.detail.error = errText(e); });
    },
    addLogText(s) {
      const lg = this.logs;
      const parts = (lg.partial + s).split('\n');
      lg.partial = parts.pop();
      if (lg.partial.length > 1 << 16) { parts.push(lg.partial); lg.partial = ''; }
      for (const p of parts) {
        const line = stripAnsi(p).replace(/\r$/, '');
        const { time, text } = lg.timestamps ? splitLogTime(line) : { time: '', text: line };
        lg.lines.push({ time, text, level: logLevel(text) });
      }
      if (lg.lines.length > LOG_LINES) lg.lines.splice(0, lg.lines.length - LOG_LINES);
      this.$nextTick(() => {
        const el = document.querySelector('.logs-view');
        if (el && lg.follow) el.scrollTop = el.scrollHeight;
      });
    },
    stopLogs(stopBackend = true) {
      if (this.logs.proc && stopBackend) api.Stop(this.logs.proc);
      this.logs.proc = '';
    },
    restartLogs() {
      const r = this.detailRow;
      if (!r) return;
      if (this.detail.tab === 'serviceLogs') this.startLogs(['service', 'logs'], r.Name);
      else if (this.view === 'compose') this.startLogs([...composeBase(this.projectOf(r)), 'logs'], '');
      else this.startLogs(['logs'], r.id);
    },
    get visibleLogs() {
      const q = this.logs.query.trim().toLowerCase();
      return q ? this.logs.lines.filter((l) => l.text.toLowerCase().includes(q)) : this.logs.lines;
    },
    async saveLogs() {
      const r = this.detailRow;
      const text = this.logs.lines.map((l) => (l.time ? l.time + ' ' : '') + l.text).join('\n') + '\n';
      try {
        const p = await api.SaveTextFile(this.t('dlg.saveLogs'), (r?.name || r?.Name || 'logs') + '.log', text);
        if (p) this.toast(this.t('task.saved', { path: p }), 'ok');
      } catch (e) { this.toast(errText(e), 'err'); }
    },

    // Terminal in the dock: docker exec -it <container> <shell>.
    async startDockTerm() {
      const d = this.detail, r = this.detailRow, conn = this.conn;
      if (!r || d.tab !== 'terminal') return;
      this.stopDockTerm();
      if (r.state !== 'running') { d.error = this.t('term.notRunning'); return; }
      store.set('dm-shell', this.dockShell);
      const el = document.querySelector('.dock-term');
      if (!el) return;
      let shell;
      try { shell = splitCommand(this.dockShell || 'sh'); } catch (e) { d.error = errText(e); return; }
      const args = ['exec', '-it'];
      if (this.dockUser.trim()) args.push('-u', this.dockUser.trim());
      if (this.dockWorkdir.trim()) args.push('-w', this.dockWorkdir.trim());
      args.push(r.id, ...(shell.length ? shell : ['sh']));
      d.termEnded = false; d.error = '';
      // Objects stored in Alpine state come back as proxies: a sequence
      // number tells whether this terminal is still the current one.
      const mine = ++this.termSeq;
      const term = createTerminal(el, {
        onData: (s) => { if (d.termProc) api.Write(d.termProc, b64(s), true); },
        onResize: (rows, cols) => { if (d.termProc) api.Resize(d.termProc, rows, cols); },
      });
      d.term = term;
      try {
        const size = term.size();
        const id = await api.Start(conn, args, { stdin: true, tty: true, rows: size.rows, cols: size.cols });
        if (this.detail !== d || this.termSeq !== mine) { api.Stop(id); return; }
        d.termProc = id;
        this.procs[id] = { onTTY: (b) => term.write(b), onEnd: (ev) => {
          delete this.procs[id];
          if (d.termProc === id) { d.termProc = ''; d.termEnded = true; }
          term.write(new TextEncoder().encode('\r\n' + this.t('term.ended', { code: ev.code }) + '\r\n'));
        } };
        term.focus();
      } catch (e) { d.error = errText(e); }
    },
    termSeq: 0,
    stopDockTerm() {
      this.termSeq++;
      const d = this.detail;
      if (d.termProc) api.Stop(d.termProc);
      d.termProc = '';
      d.term?.dispose();
      d.term = null;
    },

    // Files in a container: ls through docker exec; docker cp for transfers.
    async listFiles(path) {
      const r = this.detailRow, f = this.files;
      f.loading = true; f.error = '';
      try {
        if (r.state !== 'running') throw new Error(this.t('files.notRunning'));
        const res = await api.Run(this.conn, ['exec', '-e', 'LC_TIME=C', r.id, 'ls', '-lAn', '--', path], { background: true });
        if (res.code !== 0) throw new Error((res.stderr || '').trim() || this.t('files.failed'));
        f.entries = parseLs(res.stdout); f.path = path;
      } catch (e) {
        f.error = errText(e);
        f.entries = [];
      }
      f.loading = false;
    },
    openEntry(e) {
      if (e.type === 'dir' || e.type === 'link') this.listFiles(joinPath(this.files.path, e.name));
    },
    async downloadEntry(e) {
      const r = this.detailRow;
      const src = joinPath(this.files.path, e.name);
      const dir = e.type !== 'file';
      await this.exec({ args: ['cp', r.id + ':' + src, '-'], mode: 'download', fileName: dir ? e.name + '.tar' : e.name, extract: !dir, title: this.t('files.download', { name: e.name }) });
    },
    async uploadFiles() {
      const r = this.detailRow, conn = this.conn;
      let paths;
      try { paths = await api.PickOpenFiles(this.t('files.pickUpload')); } catch (e) { this.toast(errText(e), 'err'); return; }
      if (!paths?.length) return;
      const args = ['cp', '-', r.id + ':' + this.files.path];
      try {
        const id = await api.StartUpload(conn, args, paths);
        this.addTask({ id, conn, title: this.t('files.upload', { n: paths.length }), cmd: commandLine(args, this.cmdOpts()), kind: 'stream' });
        const h = this.procs[id], end = h.onEnd;
        h.onEnd = (ev) => { end(ev); if (ev.code === 0 && this.detail.id === r.id) this.listFiles(this.files.path); };
      } catch (e) { this.toast(errText(e), 'err'); }
    },

    // Compose file: read and written where docker runs.
    async loadComposeFile(p) {
      const cf = this.composeFile;
      cf.error = ''; cf.text = ''; cf.original = '';
      cf.path = p.files[0] || '';
      if (!cf.path) { cf.error = this.t(p.stdin ? 'compose.stdinNoFiles' : 'compose.noFiles'); return; }
      await this.readComposeFile();
    },
    async readComposeFile() {
      const cf = this.composeFile;
      cf.loading = true; cf.error = '';
      try { cf.text = await api.ReadServerFile(this.conn, cf.path); cf.original = cf.text; } catch (e) { cf.error = errText(e); cf.text = ''; cf.original = ''; }
      cf.loading = false;
    },
    async saveComposeFile() {
      const cf = this.composeFile;
      cf.saving = true;
      try {
        await api.WriteServerFile(this.conn, cf.path, cf.text);
        cf.original = cf.text;
        this.toast(this.t('compose.fileSaved'), 'ok');
      } catch (e) { this.toast(errText(e), 'err'); }
      cf.saving = false;
    },

    // ---------- System, events, registry ----------
    async loadSystem(quiet) {
      const conn = this.conn, seq = this.connSeq;
      try {
        const [info, df] = await Promise.all([
          api.Run(conn, ['info', '--format', '{{json .}}'], { background: true }),
          api.Run(conn, ['system', 'df', '--format', '{{json .}}'], { background: true }),
        ]);
        if (seq !== this.connSeq) return;
        if (info.code === 0) { const js = parseJSON(info.stdout)[0]; if (js) this.probe.info = js; }
        this.sys.df = df.code === 0 ? parseJSON(df.stdout) : null;
        this.sys.dfError = df.code === 0 ? '' : (df.stderr || '').trim();
      } catch (e) { if (!quiet) this.toast(errText(e), 'err'); }
    },
    get info() { return this.probe?.info || {}; },
    get swarmState() { return this.info.Swarm?.LocalNodeState || 'inactive'; },
    get isManager() { return !!this.info.Swarm?.ControlAvailable; },
    dfLabel(type) { return this.t('df.' + ({ Images: 'images', Containers: 'containers', 'Local Volumes': 'volumes', 'Build Cache': 'cache' }[type] || 'other')); },
    dfPercent(r) { const m = /\((\d+)%\)/.exec(r.Reclaimable || ''); if (m) return Number(m[1]); const s = parseSize(r.Size), rc = parseSize(String(r.Reclaimable).split(' ')[0]); return s > 0 && rc >= 0 ? Math.round((rc / s) * 100) : 0; },
    startEvents() {
      this.stopEvents();
      const ev = this.events, conn = this.conn;
      ev.lines = [];
      const args = ['events', '--format', '{{json .}}'];
      for (const f of A.lines(ev.filter)) args.push('--filter', f);
      api.Start(conn, args, {}).then((id) => {
        if (this.view !== 'events' || this.conn !== conn) { api.Stop(id); return; }
        ev.proc = id;
        let buf = '';
        this.procs[id] = {
          onOut: (s) => {
            const parts = (buf + s).split('\n');
            buf = parts.pop();
            for (const p of parts) { try { ev.lines.unshift(JSON.parse(p)); } catch (x) { /* skip */ } }
            if (ev.lines.length > 2000) ev.lines.length = 2000;
          },
          onErr: (s) => { if (s.trim()) this.toast(s.trim(), 'err'); },
          onEnd: () => { delete this.procs[id]; if (ev.proc === id) ev.proc = ''; },
        };
      }, (e) => this.toast(errText(e), 'err'));
    },
    stopEvents() { if (this.events.proc) api.Stop(this.events.proc); this.events.proc = ''; },
    eventTime(e) { return e.timeNano ? new Date(e.timeNano / 1e6).toLocaleTimeString() : e.time ? new Date(e.time * 1000).toLocaleTimeString() : ''; },
    eventName(e) { return e.Actor?.Attributes?.name || (e.Actor?.ID || e.id || '').slice(0, 24); },

    // ---------- Console ----------
    consoleArgs() {
      let words = splitCommand(this.consoleLine.trim());
      if (words[0] === 'sudo') words.shift();
      if (words[0] === 'docker') words.shift();
      else if (words[0] === 'docker-compose') words = ['compose', ...words.slice(1)];
      return words;
    },
    get consolePreview() {
      try { const w = this.consoleArgs(); return w.length ? commandLine(w, this.cmdOpts()) : ''; } catch (e) { return errText(e); }
    },
    async runConsole() {
      let words;
      try { words = this.consoleArgs(); } catch (e) { this.toast(errText(e), 'err'); return; }
      if (!words.length) return;
      const interactive = this.consoleTTY || words.some((w) => /^-[a-z]*t[a-z]*$/i.test(w) && /i/.test(w) && w.startsWith('-') && !w.startsWith('--')) || words[0] === 'attach';
      await this.exec({ args: words, mode: interactive ? 'tty' : 'stream', title: commandLine(words, this.cmdOpts()) });
    },

    // ---------- History ----------
    onHistory(ev) {
      if (ev.conn !== this.conn) return;
      const e = ev.entry;
      const i = this.history.findIndex((h) => h.id === e.id);
      if (i >= 0) this.history[i] = e; else this.history.push(e);
      if (this.history.length > 300) this.history.splice(0, this.history.length - 300);
      if (!e.background && (!this.lastCmd || e.id >= this.lastCmd.id)) this.lastCmd = e;
    },
    get historyRows() { return this.history.filter((h) => this.showBackground || !h.background).slice().reverse(); },
    async copyText(text) {
      try { await window.runtime.ClipboardSetText(text); this.toast(this.t('toast.copied'), 'ok'); } catch (e) { this.toast(errText(e), 'err'); }
    },
    copyHistory() { this.copyText(this.historyRows.slice().reverse().map((h) => h.cmd).join('\n')); },
    fmtMs(ms) { return ms < 1000 ? ms + ' ms' : ms < 60000 ? (ms / 1000).toFixed(1) + ' s' : Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's'; },
    fmtClock(at) { return new Date(at).toLocaleTimeString(); },

    // ---------- Layout, modal, toasts ----------
    toggleSide() { this.sideCollapsed = !this.sideCollapsed; store.set('dm-side', this.sideCollapsed ? 'collapsed' : ''); },
    // startDrag resizes the connection list ('side'), the page list ('nav')
    // or the detail dock ('dock') while the mouse button is held.
    startDrag(which, ev) {
      if (ev.button !== 0 || this.drag) return;
      const startX = ev.clientX, startY = ev.clientY, startH = this.dockHeight, shown = this.paneWidths;
      const startW = shown[which], other = which === 'side' ? shown.nav : shown.side;
      this.drag = which;
      const move = (e) => {
        if (!(e.buttons & 1)) return up(); // released outside the window
        if (which === 'dock') this.dockHeight = Math.round(Math.min(window.innerHeight - 200, Math.max(150, startH - (e.clientY - startY))));
        else {
          const [lo, hi] = PANE_WIDTH[which], room = this.winW - MIN_LIST - other;
          this[which + 'Width'] = Math.round(Math.max(lo, Math.min(hi, room, startW + e.clientX - startX)));
        }
      };
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        this.drag = null;
        store.set('dm-side-w', this.sideWidth ? String(this.sideWidth) : ''); store.set('dm-nav-w', this.navWidth ? String(this.navWidth) : '');
        store.set('dm-dock-h', String(this.dockHeight));
        this.detail.term?.fit();
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    },
    resetWidth(which) { this[which + 'Width'] = 0; store.set(`dm-${which}-w`, ''); this.$nextTick(() => this.detail.term?.fit()); },
    // fitHead keeps a list head on one line: pages have different buttons and
    // the panes can be dragged wider, so a fixed width cannot tell when they
    // fit. When they do not, the auto refresh goes first, then the button
    // labels (the buttons keep their titles); last, the head takes two lines.
    fitHead(el) {
      // Content running into the padding does not count in scrollWidth: compare
      // the right edges of the children with the padding instead.
      const fits = () => {
        const end = el.getBoundingClientRect().right - (parseFloat(getComputedStyle(el).paddingRight) || 0);
        return [...el.children].every((c) => c.getBoundingClientRect().right <= end + 0.5);
      };
      const check = () => {
        el.classList.remove(...HEAD_STAGES);
        for (const s of HEAD_STAGES) {
          if (fits()) break;
          el.classList.add(s);
        }
      };
      check();
      new ResizeObserver(check).observe(el);
      // Buttons, counts and languages change the content, not the size.
      new MutationObserver(check).observe(el, { childList: true, subtree: true, characterData: true });
    },
    resetDock() { this.dockHeight = 330; store.set('dm-dock-h', '330'); this.$nextTick(() => this.detail.term?.fit()); },
    closeModal() {
      const m = this.modal;
      if (m.busy) return;
      if (m.type === 'task' && m.task?.term) m.task.term.detach();
      this.modal = emptyModal();
    },
    onKey(ev) {
      const inTerm = !!document.activeElement?.closest?.('.xterm');
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || inTerm;
      const mod = ev.metaKey || ev.ctrlKey;
      if (ev.key === 'Escape' && this.menu) { this.menu = ''; return; }
      if (ev.key === 'Escape' && this.modal.type && !inTerm) { ev.preventDefault(); this.closeModal(); return; }
      if (!typing && !this.modal.type && mod && (ev.key === 'b' || ev.key === 'B')) { ev.preventDefault(); this.toggleSide(); return; }
      if (!typing && !this.modal.type && ev.key === 'F5') { ev.preventDefault(); this.refresh(); }
    },
    toast(text, kind = 'info') {
      const id = ++this.toastSeq;
      this.toasts.push({ id, text, kind });
      setTimeout(() => { this.toasts = this.toasts.filter((x) => x.id !== id); }, kind === 'err' ? 8000 : 3500);
    },
    dismiss(id) { this.toasts = this.toasts.filter((x) => x.id !== id); },
  }));
});
