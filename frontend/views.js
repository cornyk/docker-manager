// The pages of the app: what each lists, its columns, and the actions on
// its rows and in its toolbar. app.js renders them generically.
// Depends on docker.js and forms.js.
//
// View: {
//   list(ui) → docker args (output parsed with parseJSON unless parse is set)
//   parse?(out, ui) → rows;  id(row) → string;  cols: [{ k, label, w?, mono?, fmt?(row, ui) → text, html?(row, ui) → HTML }]
//   group?(row) → group label ('' for none);  filters?: [{ k, label, test(row) }]
//   actions: [action] (toolbar);  rowActions: [action];  tabs?: [tab names] (detail dock)
//   needs?: 'swarm' | 'manager' | 'buildx' | 'compose' (shown disabled with a note otherwise)
// }
// Action: { id, label, icon, form?, args?(rows, ui), confirm?, danger?, mode?, result?, bulk?, when?(rows, ui),
//           minCompose?, minApi? (hidden on older versions) }

const J = '{{json .}}';

// Compose projects are found from the containers' labels, so that stopped
// projects and those whose files are gone are listed too.
function composeProjects(containers) {
  const byName = new Map();
  for (const c of containers) {
    const ci = c.compose;
    if (!ci || ci.oneoff) continue;
    let p = byName.get(ci.project);
    if (!p) {
      p = { name: ci.project, files: ci.files, stdin: ci.stdin, workdir: ci.workdir, envFiles: ci.envFiles, containers: [], services: new Set() };
      byName.set(ci.project, p);
    }
    p.containers.push(c);
    if (ci.service) p.services.add(ci.service);
  }
  return [...byName.values()].map((p) => {
    const running = p.containers.filter((c) => c.state === 'running').length;
    return { ...p, services: [...p.services].sort(), running, total: p.containers.length };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// containerRow adds the fields the UI uses to a docker ps row.
function containerRow(r) {
  const labels = parseLabels(r.Labels);
  return {
    ...r, id: r.ID, name: (r.Names || '').split(',')[0], state: containerState(r), labels,
    compose: composeInfo(labels), stack: stackOf(labels), ports: parsePorts(r.Ports), exit: exitCode(r.Status),
  };
}

// shortStatus shortens docker's status ("Up 3 hours (healthy)", "Exited (1)
// 2 minutes ago") to the duration.
function shortStatus(s) {
  const m = /^(?:Up|Exited \(-?\d+\)|Restarting \(-?\d+\))\s+(.*?)(?:\s+ago)?(?:\s+\((?:healthy|unhealthy|health: starting|Paused)\))?$/.exec(s || '');
  return m ? m[1].replace(/^About /, '~').replace(/Less than a second/, '<1s') : s || '';
}

const stateClass = (s) => ({ running: 'run', paused: 'pause', restarting: 'pause', created: 'idle', exited: 'exit', dead: 'exit' }[s] || 'idle');

const VIEWS = {
  containers: {
    list: () => ['ps', '-a', '--no-trunc', '--format', J],
    parse: (out) => parseJSON(out).map(containerRow),
    id: (r) => r.id,
    group: (r) => (r.compose ? r.compose.project : r.stack ? 'stack:' + r.stack : ''),
    filters: [
      { k: 'all', test: () => true },
      { k: 'running', test: (r) => r.state === 'running' },
      { k: 'stopped', test: (r) => r.state !== 'running' },
    ],
    cols: [
      { k: 'name', label: 'col.name', w: '22%', mono: true, fmt: (r) => r.name },
      { k: 'state', label: 'col.state', w: '104px', html: (r, ui) => `<span class="st ${stateClass(r.state)}" title="${escapeHTML(r.Status || '')}">${escapeHTML(ui.stateText(r))}</span>` },
      { k: 'image', label: 'col.image', mono: true, fmt: (r) => r.Image },
      { k: 'ports', label: 'col.ports', w: '17%', mono: true, min: 720, fmt: (r) => r.ports.join(', ') || '—' },
      { k: 'cpu', label: 'col.cpu', w: '62px', min: 760, fmt: (r, ui) => ui.statOf(r, 'CPUPerc') },
      { k: 'mem', label: 'col.mem', w: '84px', mono: true, min: 860, fmt: (r, ui) => ui.memOf(r) },
      { k: 'uptime', label: 'col.status', w: '96px', min: 1040, fmt: (r) => shortStatus(r.Status) },
    ],
    actions: [
      { id: 'run', label: 'act.run', icon: 'plus', form: 'run', primary: true },
      { id: 'prune', label: 'act.pruneStopped', icon: 'trash', form: 'pruneContainers' },
    ],
    rowActions: [
      { id: 'start', label: 'act.start', icon: 'play', args: (rs) => ['start', ...rs.map((r) => r.id)], when: (rs) => rs.some((r) => r.state !== 'running'), bulk: true },
      { id: 'stop', label: 'act.stop', icon: 'stop', form: 'stop', ctx: { verb: 'stop' }, when: (rs) => rs.some((r) => r.state === 'running'), bulk: true },
      { id: 'restart', label: 'act.restart', icon: 'restart', form: 'stop', ctx: { verb: 'restart' }, bulk: true },
      { id: 'terminal', label: 'act.terminal', icon: 'terminal', tab: 'terminal', when: (rs) => rs.length === 1 && rs[0].state === 'running' },
      { id: 'pause', label: 'act.pause', icon: 'pause', args: (rs) => ['pause', ...rs.map((r) => r.id)], when: (rs) => rs.some((r) => r.state === 'running'), bulk: true, more: true },
      { id: 'unpause', label: 'act.unpause', icon: 'play', args: (rs) => ['unpause', ...rs.map((r) => r.id)], when: (rs) => rs.some((r) => r.state === 'paused'), bulk: true, more: true },
      { id: 'kill', label: 'act.kill', icon: 'zap', form: 'kill', when: (rs) => rs.some((r) => r.state === 'running'), bulk: true, more: true },
      { id: 'exec', label: 'act.exec', icon: 'terminal', form: 'exec', when: (rs) => rs.length === 1 && rs[0].state === 'running', more: true },
      { id: 'attach', label: 'act.attach', icon: 'terminal', form: 'attach', when: (rs) => rs.length === 1 && rs[0].state === 'running', more: true },
      { id: 'rename', label: 'act.rename', icon: 'pencil', form: 'rename', when: (rs) => rs.length === 1, more: true },
      { id: 'update', label: 'act.update', icon: 'settings', form: 'update', bulk: true, more: true },
      { id: 'commit', label: 'act.commit', icon: 'image', form: 'commit', when: (rs) => rs.length === 1, more: true },
      { id: 'export', label: 'act.export', icon: 'download', mode: 'download', args: (rs) => ['export', rs[0].id], fileName: (rs) => rs[0].name + '.tar', when: (rs) => rs.length === 1, more: true },
      { id: 'port', label: 'act.port', icon: 'net', mode: 'run', result: 'text', args: (rs) => ['port', rs[0].id], when: (rs) => rs.length === 1 && rs[0].state === 'running', more: true },
      { id: 'wait', label: 'act.wait', icon: 'clock', form: 'waitContainer', bulk: true, more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', form: 'rmContainer', danger: true, bulk: true, ctx: (rs) => ({ running: rs.some((r) => r.state === 'running') }) },
    ],
    tabs: ['overview', 'logs', 'terminal', 'files', 'stats', 'top', 'diff', 'inspect'],
  },

  compose: {
    needs: 'compose',
    derived: 'containers', // built from the container list
    id: (r) => r.name,
    cols: [
      { k: 'name', label: 'col.project', w: '20%', mono: true, fmt: (r) => r.name },
      { k: 'state', label: 'col.state', w: '130px', html: (r, ui) => `<span class="st ${r.running === r.total ? 'run' : r.running ? 'pause' : 'exit'}">${escapeHTML(ui.t('compose.count', { n: r.running, total: r.total }))}</span>` },
      { k: 'services', label: 'col.services', w: '24%', min: 760, fmt: (r) => r.services.join(', ') },
      { k: 'files', label: 'col.files', mono: true, fmt: (r, ui) => (r.stdin ? ui.t('compose.stdin') : r.files.join(', ') || '—') },
    ],
    actions: [{ id: 'new', label: 'act.composeNew', icon: 'plus', form: 'composeNew', primary: true }],
    rowActions: [
      { id: 'up', label: 'compose.up', icon: 'play', form: 'composeUp', needsFiles: true },
      { id: 'stop', label: 'compose.stop', icon: 'stop', form: 'composeSimple', ctx: { verb: 'stop' } },
      { id: 'restart', label: 'compose.restart', icon: 'restart', form: 'composeSimple', ctx: { verb: 'restart' } },
      { id: 'pull', label: 'compose.pull', icon: 'download', form: 'composeSimple', ctx: { verb: 'pull' }, needsFiles: true },
      { id: 'start', label: 'compose.start', icon: 'play', form: 'composeSimple', ctx: { verb: 'start' }, more: true },
      { id: 'build', label: 'compose.build', icon: 'hammer', form: 'composeSimple', ctx: { verb: 'build' }, needsFiles: true, more: true },
      { id: 'push', label: 'compose.push', icon: 'upload', form: 'composeSimple', ctx: { verb: 'push' }, needsFiles: true, more: true },
      { id: 'create', label: 'compose.create', icon: 'plus', form: 'composeSimple', ctx: { verb: 'create' }, needsFiles: true, more: true },
      { id: 'pause', label: 'compose.pause', icon: 'pause', form: 'composeSimple', ctx: { verb: 'pause' }, more: true },
      { id: 'unpause', label: 'compose.unpause', icon: 'play', form: 'composeSimple', ctx: { verb: 'unpause' }, more: true },
      { id: 'kill', label: 'compose.kill', icon: 'zap', form: 'composeSimple', ctx: { verb: 'kill' }, more: true },
      { id: 'scale', label: 'compose.scale', icon: 'chart', form: 'composeScale', needsFiles: true, more: true },
      { id: 'run', label: 'compose.run', icon: 'terminal', form: 'composeRun', needsFiles: true, more: true },
      { id: 'exec', label: 'compose.exec', icon: 'terminal', form: 'composeExec', more: true },
      { id: 'port', label: 'compose.port', icon: 'net', form: 'composePort', more: true },
      { id: 'attach', label: 'compose.attach', icon: 'terminal', form: 'composeAttach', more: true, minCompose: '2.24' },
      { id: 'cp', label: 'compose.cp', icon: 'copy', form: 'composeCp', more: true },
      { id: 'stats', label: 'compose.stats', icon: 'chart', mode: 'run', result: 'text', args: (rs, ui) => [...composeBase(ui.projectOf(rs[0])), 'stats', '--no-stream', '-a'], more: true, minCompose: '2.24' },
      { id: 'events', label: 'compose.events', icon: 'clock', mode: 'stream', args: (rs, ui) => [...composeBase(ui.projectOf(rs[0])), 'events'], more: true },
      { id: 'volumes', label: 'compose.volumes', icon: 'disk', mode: 'run', result: 'text', args: (rs, ui) => [...composeBase(ui.projectOf(rs[0])), 'volumes'], needsFiles: true, more: true, minCompose: '2.39' },
      { id: 'commit', label: 'compose.commit', icon: 'image', form: 'composeCommit', more: true, minCompose: '2.31' },
      { id: 'export', label: 'compose.export', icon: 'download', form: 'composeExport', more: true, minCompose: '2.30' },
      { id: 'watch', label: 'compose.watch', icon: 'activity', form: 'composeWatch', needsFiles: true, more: true, minCompose: '2.22' },
      { id: 'wait', label: 'compose.wait', icon: 'clock', form: 'composeWait', more: true, minCompose: '2.20' },
      { id: 'publish', label: 'compose.publish', icon: 'upload', form: 'composePublish', needsFiles: true, more: true, minCompose: '2.34' },
      { id: 'bridge', label: 'compose.bridge', icon: 'layers', form: 'composeBridge', needsFiles: true, more: true, minCompose: '2.40' },
      { id: 'rm', label: 'compose.rm', icon: 'trash', form: 'composeSimple', ctx: { verb: 'rm' }, danger: true, more: true },
      { id: 'down', label: 'compose.down', icon: 'trash', form: 'composeDown', danger: true },
    ],
    tabs: ['services', 'file', 'config', 'logs', 'images', 'top'],
  },

  images: {
    // Docker 29 hides dangling images unless -a (which before 29 also lists
    // the intermediate images of the classic builder).
    list: (ui) => ['images', ...(versionAtLeast(ui.probe?.client, '29') ? ['-a'] : []), '--no-trunc', '--format', J],
    parse: (out) => parseJSON(out).map((r) => {
      // One image can have several tags: each tag is a row, so the row id is the reference.
      const ref = r.Repository !== '<none>' ? (r.Tag !== '<none>' ? `${r.Repository}:${r.Tag}` : `${r.Repository}@${r.Digest}`) : r.ID;
      return { ...r, id: ref, ref, dangling: r.Repository === '<none>' && r.Tag === '<none>' };
    }),
    id: (r) => r.id,
    filters: [
      { k: 'all', test: () => true },
      { k: 'used', test: (r, ui) => ui.imageUsed(r) },
      { k: 'unused', test: (r, ui) => !ui.imageUsed(r) },
      { k: 'dangling', test: (r) => r.dangling },
    ],
    cols: [
      { k: 'repo', label: 'col.repository', mono: true, fmt: (r) => r.Repository },
      { k: 'tag', label: 'col.tag', w: '14%', mono: true, fmt: (r) => r.Tag },
      { k: 'id', label: 'col.id', w: '120px', mono: true, min: 760, fmt: (r) => r.ID.replace(/^sha256:/, '').slice(0, 12) },
      { k: 'size', label: 'col.size', w: '90px', fmt: (r) => r.Size },
      { k: 'created', label: 'col.created', w: '120px', min: 900, fmt: (r) => r.CreatedSince },
      { k: 'used', label: 'col.used', w: '96px', fmt: (r, ui) => ui.imageUsedText(r) },
    ],
    actions: [
      { id: 'pull', label: 'act.pull', icon: 'download', form: 'pull', primary: true },
      { id: 'build', label: 'act.build', icon: 'hammer', form: 'build' },
      { id: 'load', label: 'act.load', icon: 'upload', form: 'load' },
      { id: 'import', label: 'act.import', icon: 'upload', form: 'import', more: true },
      { id: 'search', label: 'act.search', icon: 'search', form: 'search', more: true },
      { id: 'prune', label: 'act.prune', icon: 'trash', form: 'pruneImages' },
    ],
    rowActions: [
      { id: 'runFrom', label: 'act.runFrom', icon: 'play', form: 'run', ctx: (rs) => ({ image: rs[0].ref }), when: (rs) => rs.length === 1 },
      { id: 'push', label: 'act.push', icon: 'upload', form: 'push', ctx: (rs) => ({ image: rs[0].ref }), when: (rs) => rs.length === 1 && !rs[0].dangling },
      { id: 'tag', label: 'act.tag', icon: 'pencil', form: 'tag', ctx: (rs) => ({ image: rs[0].ref }), when: (rs) => rs.length === 1 },
      { id: 'save', label: 'act.save', icon: 'download', form: 'save', bulk: true, more: true, ctx: (rs) => ({ ids: rs.map((r) => r.ref) }) },
      { id: 'imagetools', label: 'act.imagetoolsInspect', icon: 'info', form: 'imagetoolsInspect', ctx: (rs) => ({ image: rs[0].ref }), when: (rs, ui) => rs.length === 1 && !!ui.probe?.buildx && !rs[0].dangling, more: true },
      { id: 'manifest', label: 'act.manifestInspect', icon: 'info', form: 'manifestInspect', ctx: (rs) => ({ image: rs[0].ref }), when: (rs) => rs.length === 1 && !rs[0].dangling, more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', form: 'rmImage', danger: true, bulk: true, ctx: (rs) => ({ ids: rs.map((r) => r.ref) }) },
    ],
    tabs: ['history', 'inspect'],
  },

  build: {
    needs: 'buildx',
    sub: [
      { k: 'builders', label: 'build.builders' },
      { k: 'history', label: 'build.history', minBuildx: '0.20' }, // experimental before
      { k: 'cache', label: 'build.cache' },
    ],
    list: (ui) => (ui.sub === 'history' ? ['buildx', 'history', 'ls', '--format', 'json']
      : ui.sub === 'cache' ? ['buildx', 'du', '--verbose'] : ['buildx', 'ls']),
    parse: (out, ui) => {
      if (ui.sub === 'history') return parseJSON(out).map((r) => ({ ...r, id: r.ref || r.Ref || r.ID || r.Name }));
      if (ui.sub === 'cache') return parseBuildCache(out);
      return parseBuilders(out);
    },
    id: (r) => r.id,
    colsFor: (ui) => (ui.sub === 'history' ? [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.name || r.Name || r.ref || r.Ref || '' },
      { k: 'status', label: 'col.state', w: '110px', fmt: (r) => r.status || r.Status || '' },
      { k: 'created', label: 'col.created', w: '170px', min: 680, fmt: (r) => fmtLogTime(r.created_at || r.CreatedAt || '') },
      { k: 'duration', label: 'col.duration', w: '90px', min: 760, fmt: (r) => r.duration ? (r.duration / 1e9).toFixed(1) + ' s' : (r.Duration || '') },
    ] : ui.sub === 'cache' ? [
      { k: 'id', label: 'col.id', w: '200px', mono: true, min: 900, fmt: (r) => r.id },
      { k: 'desc', label: 'col.description', fmt: (r) => r.description },
      { k: 'size', label: 'col.size', w: '90px', fmt: (r) => r.size },
      { k: 'lastUsed', label: 'col.lastUsed', w: '140px', min: 700, fmt: (r) => r.lastUsed },
    ] : [
      { k: 'name', label: 'col.name', w: '24%', mono: true, fmt: (r) => r.name + (r.current ? ' *' : '') },
      { k: 'driver', label: 'col.driver', w: '150px', min: 800, fmt: (r) => r.driver },
      { k: 'status', label: 'col.state', w: '110px', fmt: (r) => r.status },
      { k: 'platforms', label: 'col.platforms', mono: true, fmt: (r) => r.platforms },
    ]),
    actions: [
      { id: 'build', label: 'act.build', icon: 'hammer', form: 'build', primary: true },
      { id: 'bake', label: 'act.bake', icon: 'layers', form: 'bake' },
      { id: 'builderCreate', label: 'act.builderCreate', icon: 'plus', form: 'builderCreate' },
      { id: 'prune', label: 'act.buildPrune', icon: 'trash', form: 'buildPrune' },
      { id: 'imagetoolsCreate', label: 'act.imagetoolsCreate', icon: 'layers', form: 'imagetoolsCreate', more: true },
      { id: 'manifestCreate', label: 'act.manifestCreate', icon: 'layers', form: 'manifestCreate', more: true },
      { id: 'manifestAnnotate', label: 'act.manifestAnnotate', icon: 'pencil', form: 'manifestAnnotate', more: true },
      { id: 'manifestPush', label: 'act.manifestPush', icon: 'upload', form: 'manifestPush', more: true },
      { id: 'manifestRm', label: 'act.manifestRm', icon: 'trash', form: 'manifestRm', more: true },
    ],
    rowActionsFor: (ui) => (ui.sub === 'history' ? [
      { id: 'logs', label: 'act.buildLogs', icon: 'file', mode: 'stream', args: (rs) => ['buildx', 'history', 'logs', rs[0].id], when: (rs) => rs.length === 1 },
      { id: 'rm', label: 'act.rm', icon: 'trash', form: 'historyRm', danger: true, bulk: true },
    ] : ui.sub === 'cache' ? [] : [
      { id: 'use', label: 'act.use', icon: 'check', args: (rs) => ['buildx', 'use', rs[0].name], when: (rs) => rs.length === 1 && !rs[0].current },
      { id: 'bootstrap', label: 'act.bootstrap', icon: 'play', mode: 'stream', args: (rs) => ['buildx', 'inspect', '--bootstrap', rs[0].name], when: (rs) => rs.length === 1 },
      { id: 'stop', label: 'act.stop', icon: 'stop', confirm: true, args: (rs) => ['buildx', 'stop', rs[0].name], when: (rs) => rs.length === 1 && rs[0].driver !== 'docker' },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, args: (rs) => ['buildx', 'rm', rs[0].name], when: (rs) => rs.length === 1 && rs[0].driver !== 'docker' },
    ]),
    tabsFor: (ui) => (ui.sub === 'history' ? ['buildInspect'] : ui.sub === 'cache' ? [] : ['builderInspect']),
  },

  volumes: {
    list: () => ['volume', 'ls', '--format', J],
    parse: (out) => parseJSON(out).map((r) => ({ ...r, id: r.Name, labels: parseLabels(r.Labels) })),
    id: (r) => r.Name,
    group: (r) => (r.labels['com.docker.compose.project'] || (r.labels['com.docker.stack.namespace'] ? 'stack:' + r.labels['com.docker.stack.namespace'] : '')),
    cols: [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.Name },
      { k: 'driver', label: 'col.driver', w: '110px', fmt: (r) => r.Driver },
      { k: 'scope', label: 'col.scope', w: '90px', min: 700, fmt: (r) => r.Scope },
      { k: 'used', label: 'col.used', w: '120px', fmt: (r, ui) => ui.volumeUsedText(r) },
    ],
    actions: [
      { id: 'create', label: 'act.volumeCreate', icon: 'plus', form: 'volumeCreate', primary: true },
      { id: 'prune', label: 'act.prune', icon: 'trash', form: 'volumePrune' },
    ],
    rowActions: [
      { id: 'update', label: 'act.availability', icon: 'settings', form: 'volumeUpdate', when: (rs) => rs.length === 1 && rs[0].Scope === 'global', minApi: '1.42' },
      { id: 'rm', label: 'act.rm', icon: 'trash', form: 'volumeRm', danger: true, bulk: true },
    ],
    tabs: ['inspect'],
  },

  networks: {
    list: () => ['network', 'ls', '--no-trunc', '--format', J],
    // Names are not unique (a swarm and a local network may share one): the id is.
    parse: (out) => parseJSON(out).map((r) => ({ ...r, id: r.ID, labels: parseLabels(r.Labels) })),
    id: (r) => r.ID,
    cols: [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.Name },
      { k: 'driver', label: 'col.driver', w: '110px', fmt: (r) => r.Driver },
      { k: 'scope', label: 'col.scope', w: '90px', min: 680, fmt: (r) => r.Scope },
      { k: 'internal', label: 'col.internal', w: '90px', min: 760, fmt: (r, ui) => (r.Internal === 'true' ? ui.t('misc.yes') : '') },
      { k: 'id', label: 'col.id', w: '130px', mono: true, min: 860, fmt: (r) => r.ID.slice(0, 12) },
    ],
    actions: [
      { id: 'create', label: 'act.networkCreate', icon: 'plus', form: 'networkCreate', primary: true },
      { id: 'prune', label: 'act.prune', icon: 'trash', form: 'networkPrune' },
    ],
    rowActions: [
      { id: 'connect', label: 'act.connect', icon: 'plug', form: 'networkConnect', when: (rs) => rs.length === 1 },
      { id: 'disconnect', label: 'act.disconnect', icon: 'x', form: 'networkDisconnect', when: (rs) => rs.length === 1 },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, bulk: true, args: (rs) => ['network', 'rm', ...rs.map((r) => r.ID.slice(0, 12))],
        when: (rs) => rs.every((r) => !['bridge', 'host', 'none'].includes(r.Name)) },
    ],
    tabs: ['inspect'],
  },

  services: {
    needs: 'manager',
    list: () => ['service', 'ls', '--format', J],
    parse: (out) => parseJSON(out).map((r) => ({ ...r, id: r.Name, rep: replicas(r.Replicas), stack: '' })),
    id: (r) => r.Name,
    group: (r) => (r.stack ? 'stack:' + r.stack : ''),
    cols: [
      { k: 'name', label: 'col.name', w: '22%', mono: true, fmt: (r) => r.Name },
      { k: 'mode', label: 'col.mode', w: '100px', min: 700, fmt: (r) => r.Mode },
      { k: 'replicas', label: 'col.replicas', w: '90px', html: (r) => `<span class="pill ${r.rep && r.rep.running >= r.rep.desired ? 'ok' : 'warn'}">${escapeHTML(r.Replicas)}</span>` },
      { k: 'image', label: 'col.image', mono: true, fmt: (r) => r.Image.replace(/@sha256:.*/, '') },
      { k: 'ports', label: 'col.ports', w: '15%', mono: true, min: 820, fmt: (r) => r.Ports || '—' },
    ],
    actions: [{ id: 'create', label: 'act.serviceCreate', icon: 'plus', form: 'serviceCreate', primary: true }],
    rowActions: [
      { id: 'scale', label: 'act.scale', icon: 'chart', form: 'serviceScale', when: (rs) => rs.length === 1 && rs[0].Mode !== 'global', ctx: (rs) => ({ replicas: rs[0].rep?.desired }) },
      { id: 'update', label: 'act.update', icon: 'pencil', form: 'serviceUpdate', when: (rs) => rs.length === 1, ctx: (rs) => ({ image: rs[0].Image.replace(/@sha256:.*/, '') }) },
      { id: 'restart', label: 'act.forceRestart', icon: 'restart', confirm: true, args: (rs) => ['service', 'update', '--detach', '--force', rs[0].Name], when: (rs) => rs.length === 1 },
      { id: 'rollback', label: 'act.rollback', icon: 'refresh', confirm: true, args: (rs) => ['service', 'rollback', '--detach', rs[0].Name], when: (rs) => rs.length === 1, more: true },
      { id: 'logs', label: 'act.logs', icon: 'file', form: 'serviceLogs', when: (rs) => rs.length === 1, more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, bulk: true, args: (rs) => ['service', 'rm', ...rs.map((r) => r.Name)] },
    ],
    tabs: ['tasks', 'serviceLogs', 'inspect'],
  },

  stacks: {
    needs: 'manager',
    list: () => ['stack', 'ls', '--format', J],
    id: (r) => r.Name,
    cols: [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.Name },
      { k: 'services', label: 'col.services', w: '110px', fmt: (r) => r.Services },
      { k: 'orch', label: 'col.orchestrator', w: '130px', fmt: (r) => r.Orchestrator || 'Swarm' },
    ],
    actions: [
      { id: 'deploy', label: 'act.stackDeploy', icon: 'plus', form: 'stackDeploy', primary: true },
      { id: 'config', label: 'act.stackConfig', icon: 'file', form: 'stackConfig', minApi: '1.42' },
    ],
    rowActions: [
      { id: 'redeploy', label: 'act.redeploy', icon: 'refresh', form: 'stackDeploy', when: (rs) => rs.length === 1, ctx: (rs) => ({ id: rs[0].Name }) },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, bulk: true, args: (rs) => ['stack', 'rm', ...rs.map((r) => r.Name)] },
    ],
    tabs: ['stackServices', 'stackTasks'],
  },

  nodes: {
    needs: 'manager',
    list: () => ['node', 'ls', '--format', J],
    id: (r) => r.ID,
    cols: [
      { k: 'host', label: 'col.hostname', w: '22%', mono: true, fmt: (r) => r.Hostname + (r.Self ? ' *' : '') },
      { k: 'status', label: 'col.state', w: '90px', fmt: (r) => r.Status },
      { k: 'avail', label: 'col.availability', w: '110px', fmt: (r) => r.Availability },
      { k: 'manager', label: 'col.managerStatus', w: '130px', min: 860, fmt: (r) => r.ManagerStatus || '—' },
      { k: 'engine', label: 'col.engine', w: '110px', min: 760, fmt: (r) => r.EngineVersion },
      { k: 'id', label: 'col.id', mono: true, min: 960, fmt: (r) => r.ID },
    ],
    actions: [],
    rowActions: [
      { id: 'update', label: 'act.update', icon: 'pencil', form: 'nodeUpdate', when: (rs) => rs.length === 1 },
      { id: 'drain', label: 'act.drain', icon: 'pause', confirm: true, args: (rs) => ['node', 'update', '--availability', 'drain', rs[0].ID], when: (rs) => rs.length === 1 && rs[0].Availability !== 'Drain' },
      { id: 'activate', label: 'act.activate', icon: 'play', args: (rs) => ['node', 'update', '--availability', 'active', rs[0].ID], when: (rs) => rs.length === 1 && rs[0].Availability !== 'Active' },
      { id: 'promote', label: 'act.promote', icon: 'chevron', confirm: true, args: (rs) => ['node', 'promote', ...rs.map((r) => r.ID)], when: (rs) => rs.every((r) => !r.ManagerStatus), bulk: true, more: true },
      { id: 'demote', label: 'act.demote', icon: 'chevron', confirm: true, danger: true, args: (rs) => ['node', 'demote', ...rs.map((r) => r.ID)], when: (rs) => rs.every((r) => !!r.ManagerStatus), bulk: true, more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', form: 'nodeRm', danger: true, bulk: true, more: true },
    ],
    tabs: ['nodeTasks', 'inspect'],
  },

  secrets: {
    needs: 'manager',
    sub: [{ k: 'secret', label: 'swarm.secrets' }, { k: 'config', label: 'swarm.configs' }],
    list: (ui) => [ui.sub, 'ls', '--format', J],
    id: (r) => r.Name,
    cols: [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.Name },
      { k: 'created', label: 'col.created', w: '160px', fmt: (r) => r.CreatedAt },
      { k: 'updated', label: 'col.updated', w: '160px', min: 760, fmt: (r) => r.UpdatedAt },
      { k: 'id', label: 'col.id', w: '220px', mono: true, min: 960, fmt: (r) => r.ID },
    ],
    actions: [{ id: 'create', label: 'act.create', icon: 'plus', form: 'secretCreate', primary: true, ctx: (rs, ui) => ({ kind: ui.sub }) }],
    rowActions: [{ id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, bulk: true, args: (rs, ui) => [ui.sub, 'rm', ...rs.map((r) => r.Name)] }],
    tabs: ['inspect'],
  },

  contexts: {
    sub: [{ k: 'context', label: 'sys.contexts' }, { k: 'plugin', label: 'sys.plugins' }],
    list: (ui) => [ui.sub, 'ls', '--format', J],
    id: (r) => r.Name,
    colsFor: (ui) => (ui.sub === 'plugin' ? [
      { k: 'name', label: 'col.name', mono: true, fmt: (r) => r.Name },
      { k: 'desc', label: 'col.description', fmt: (r) => r.Description },
      { k: 'enabled', label: 'col.enabled', w: '90px', fmt: (r, ui) => (r.Enabled ? ui.t('misc.yes') : ui.t('misc.no')) },
    ] : [
      { k: 'name', label: 'col.name', w: '22%', mono: true, fmt: (r) => r.Name + (r.Current ? ' *' : '') },
      { k: 'desc', label: 'col.description', fmt: (r) => r.Description },
      { k: 'endpoint', label: 'col.endpoint', w: '30%', mono: true, fmt: (r) => r.DockerEndpoint },
    ]),
    actionsFor: (ui) => (ui.sub === 'plugin' ? [
      { id: 'install', label: 'act.pluginInstall', icon: 'plus', form: 'pluginInstall', primary: true },
      { id: 'create', label: 'act.pluginCreate', icon: 'hammer', form: 'pluginCreate', more: true },
    ] : [
      { id: 'create', label: 'act.contextCreate', icon: 'plus', form: 'contextCreate', primary: true },
      { id: 'import', label: 'act.contextImport', icon: 'upload', form: 'contextImport' },
    ]),
    rowActionsFor: (ui) => (ui.sub === 'plugin' ? [
      { id: 'enable', label: 'act.enable', icon: 'play', args: (rs) => ['plugin', 'enable', rs[0].Name], when: (rs) => rs.length === 1 && !rs[0].Enabled },
      { id: 'disable', label: 'act.disable', icon: 'pause', confirm: true, args: (rs) => ['plugin', 'disable', rs[0].Name], when: (rs) => rs.length === 1 && rs[0].Enabled },
      { id: 'set', label: 'act.pluginSet', icon: 'settings', form: 'pluginSet', when: (rs) => rs.length === 1 },
      { id: 'upgrade', label: 'act.pluginUpgrade', icon: 'download', form: 'pluginUpgrade', when: (rs) => rs.length === 1, more: true },
      { id: 'push', label: 'act.push', icon: 'upload', form: 'pluginPush', when: (rs) => rs.length === 1, more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, args: (rs) => ['plugin', 'rm', '-f', ...rs.map((r) => r.Name)], bulk: true },
    ] : [
      { id: 'use', label: 'act.use', icon: 'check', args: (rs) => ['context', 'use', rs[0].Name], when: (rs) => rs.length === 1 && !rs[0].Current },
      { id: 'update', label: 'act.update', icon: 'pencil', form: 'contextUpdate', when: (rs) => rs.length === 1 && rs[0].Name !== 'default' },
      { id: 'export', label: 'act.export', icon: 'download', mode: 'download', args: (rs) => ['context', 'export', rs[0].Name, '-'], fileName: (rs) => rs[0].Name + '.dockercontext', when: (rs) => rs.length === 1 && rs[0].Name !== 'default', more: true },
      { id: 'rm', label: 'act.rm', icon: 'trash', confirm: true, danger: true, args: (rs) => ['context', 'rm', '-f', ...rs.map((r) => r.Name)], when: (rs) => rs.every((r) => r.Name !== 'default'), bulk: true },
    ]),
    tabs: ['inspect'],
  },
};

// parseBuilders parses "docker buildx ls" (text: the JSON format needs
// Buildx 0.15). A builder line is followed by indented node lines:
//   NAME/NODE     DRIVER/ENDPOINT   STATUS    BUILDKIT   PLATFORMS
//   default*      docker
//    \_ default    \_ default       running   v0.12.5    linux/amd64
// Buildx before 0.12 puts one space between the header names, writes
// "default *" and indents node lines with spaces only.
function parseBuilders(out) {
  const text = stripAnsi(out);
  const { header, rows } = parseColumns(text, true);
  const lines = String(text || '').split('\n').filter((l) => l.trim() !== '').slice(1);
  const col = (name) => header.findIndex((h) => h.toUpperCase().startsWith(name));
  const iName = col('NAME'), iDriver = col('DRIVER'), iStatus = col('STATUS'), iPlat = col('PLATFORMS');
  const builders = [];
  for (const [i, r] of rows.entries()) {
    const name = (r[iName] || '').replace(/^\\_\s*/, '').trim();
    const isNode = /^\s/.test(lines[i] || '') || /^\\_/.test(r[iName] || '');
    if (!isNode && name) {
      builders.push({ id: name.replace(/\*$/, '').trim(), name: name.replace(/\*$/, '').trim(), current: name.endsWith('*'),
        driver: (r[iDriver] || '').trim(), status: (r[iStatus] || '').trim(), platforms: iPlat >= 0 ? (r[iPlat] || '').trim() : '' });
    } else if (builders.length) {
      const b = builders[builders.length - 1];
      if (!b.status) b.status = (r[iStatus] || '').trim();
      if (!b.platforms && iPlat >= 0) b.platforms = (r[iPlat] || '').trim();
    }
  }
  return builders;
}

// parseBuildCache parses "docker buildx du --verbose": records separated by
// blank lines, each "Key: value" lines.
function parseBuildCache(out) {
  const recs = [];
  for (const block of String(out || '').split(/\n\s*\n/)) {
    const rec = {};
    for (const l of block.split('\n')) {
      const m = /^([A-Za-z ]+):\s*(.*)$/.exec(l.trim());
      if (m) rec[m[1].trim().toLowerCase()] = m[2].trim();
    }
    if (rec.id) recs.push({ id: rec.id, description: rec.description || '', size: rec.size || '', lastUsed: rec['last used'] || '', shared: rec.shared || '' });
  }
  return recs;
}

if (typeof module !== 'undefined') {
  module.exports = { VIEWS, composeProjects, containerRow, parseBuilders, parseBuildCache, shortStatus };
}
