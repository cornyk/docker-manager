// Forms of the docker commands that take options. Each form lists its fields
// (rendered by the generic form dialog) and builds the docker arguments from
// the values; the dialog shows the resulting command before it runs.
// Depends on docker.js (splitCommand).
//
// Field: { k, type, label?, hint?, req?, def?, opts?, ph?, show?(v, ctx) }
//   type: text | number | bool | select | lines (one value per line) |
//         words (a command line, split like a shell) | textarea (text sent
//         on standard input) | localfile | localdir | services (choose
//         Compose services) | radio
//   label defaults to 'f.' + k; def may be a function of the context.
// build(v, ctx) returns { args, stdin?, inFile?, inDir?, ignore?, outFile? }
// or just args. mode: run (quick, result shown) | stream (output window) |
// tty (terminal window) | download (save dialog, output into a file).

// Small helpers for build functions.
const A = {
  // opt adds "flag value" when value is not empty.
  opt(args, flag, value) { if (value !== undefined && value !== null && String(value).trim() !== '') args.push(flag, String(value).trim()); },
  // flag adds the flag when on.
  flag(args, flag, on) { if (on) args.push(flag); },
  // each adds "flag line" for every non-empty line.
  each(args, flag, text) {
    for (const l of String(text || '').split('\n')) if (l.trim()) args.push(flag, l.trim());
  },
  // lines returns the non-empty lines.
  lines(text) { return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean); },
  // words splits a command line typed by the user (throws on open quotes).
  words(text) { return String(text || '').trim() ? splitCommand(String(text)) : []; },
};

const RESTART = ['', 'no', 'always', 'unless-stopped', 'on-failure'];
const SIGNALS = ['', 'SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2'];
const ids = (ctx) => ctx.ids || [];

const FORMS = {
  // ---------- Containers ----------
  run: {
    title: 'form.run', mode: (v) => (v.interactive ? 'tty' : 'stream'),
    fields: [
      { k: 'image', type: 'text', req: true, ph: 'nginx:1.27-alpine', def: (c) => c.image || '' },
      { k: 'name', type: 'text' },
      { k: 'command', type: 'words', ph: 'sh -c "…"' },
      { k: 'interactive', type: 'bool', hint: 'h.interactive' },
      { k: 'ports', type: 'lines', ph: '8080:80\n127.0.0.1:5432:5432' },
      { k: 'env', type: 'lines', ph: 'TZ=Asia/Shanghai' },
      { k: 'envFile', type: 'text', ph: '/srv/app/.env', hint: 'h.serverPath' },
      { k: 'volumes', type: 'lines', ph: '/srv/data:/data\nmy-volume:/var/lib/mysql' },
      { k: 'network', type: 'text', ph: 'bridge' },
      { k: 'restart', type: 'select', opts: RESTART },
      { k: 'workdir', type: 'text' },
      { k: 'user', type: 'text' },
      { k: 'entrypoint', type: 'text' },
      { k: 'labels', type: 'lines', ph: 'app=shop' },
      { k: 'memory', type: 'text', ph: '512m' },
      { k: 'cpus', type: 'text', ph: '1.5' },
      { k: 'pull', type: 'select', opts: ['', 'missing', 'always', 'never'] },
      { k: 'platform', type: 'text', ph: 'linux/amd64' },
      { k: 'rm', type: 'bool' },
      { k: 'privileged', type: 'bool' },
      { k: 'createOnly', type: 'bool' },
      { k: 'extra', type: 'words', ph: '--add-host db:10.0.0.5 --ulimit nofile=65536', hint: 'h.extra' },
    ],
    build(v) {
      const args = [v.createOnly ? 'create' : 'run'];
      if (!v.createOnly) args.push(v.interactive ? '-it' : '-d');
      else if (v.interactive) args.push('-it');
      A.opt(args, '--name', v.name);
      A.each(args, '-p', v.ports);
      A.each(args, '-e', v.env);
      A.opt(args, '--env-file', v.envFile);
      A.each(args, '-v', v.volumes);
      A.opt(args, '--network', v.network);
      A.opt(args, '--restart', v.restart);
      A.opt(args, '-w', v.workdir);
      A.opt(args, '-u', v.user);
      A.opt(args, '--entrypoint', v.entrypoint);
      A.each(args, '-l', v.labels);
      A.opt(args, '-m', v.memory);
      A.opt(args, '--cpus', v.cpus);
      A.opt(args, '--pull', v.pull);
      A.opt(args, '--platform', v.platform);
      A.flag(args, '--rm', v.rm);
      A.flag(args, '--privileged', v.privileged);
      args.push(...A.words(v.extra), v.image.trim(), ...A.words(v.command));
      return args;
    },
  },
  exec: {
    title: 'form.exec', mode: 'tty',
    fields: [
      { k: 'command', type: 'words', req: true, def: 'sh' },
      { k: 'user', type: 'text' },
      { k: 'workdir', type: 'text' },
      { k: 'env', type: 'lines' },
      { k: 'privileged', type: 'bool' },
    ],
    build(v, c) {
      const args = ['exec', '-it'];
      A.opt(args, '-u', v.user);
      A.opt(args, '-w', v.workdir);
      A.each(args, '-e', v.env);
      A.flag(args, '--privileged', v.privileged);
      return [...args, c.id, ...A.words(v.command)];
    },
  },
  rename: {
    title: 'form.rename', mode: 'run',
    fields: [{ k: 'newName', type: 'text', req: true, def: (c) => c.name }],
    build: (v, c) => ['rename', c.id, v.newName.trim()],
  },
  update: {
    title: 'form.update', mode: 'run',
    fields: [
      { k: 'restart', type: 'select', opts: RESTART },
      { k: 'memory', type: 'text', ph: '512m' },
      { k: 'memorySwap', type: 'text', ph: '1g' },
      { k: 'cpus', type: 'text', ph: '1.5' },
      { k: 'cpuShares', type: 'number' },
      { k: 'pidsLimit', type: 'number' },
      { k: 'extra', type: 'words', hint: 'h.extra' },
    ],
    build(v, c) {
      const args = ['update'];
      A.opt(args, '--restart', v.restart);
      A.opt(args, '-m', v.memory);
      A.opt(args, '--memory-swap', v.memorySwap);
      A.opt(args, '--cpus', v.cpus);
      A.opt(args, '--cpu-shares', v.cpuShares);
      A.opt(args, '--pids-limit', v.pidsLimit);
      args.push(...A.words(v.extra));
      if (args.length === 1) throw new Error(t('form.nothing'));
      return [...args, ...ids(c)];
    },
  },
  commit: {
    title: 'form.commit', mode: 'run',
    fields: [
      { k: 'ref', type: 'text', req: true, ph: 'myimage:snapshot' },
      { k: 'message', type: 'text' },
      { k: 'author', type: 'text' },
      { k: 'changes', type: 'lines', ph: 'ENV DEBUG=1\nCMD ["nginx", "-g", "daemon off;"]' },
      { k: 'noPause', type: 'bool' },
    ],
    build(v, c) {
      const args = ['commit'];
      A.opt(args, '-m', v.message);
      A.opt(args, '-a', v.author);
      A.each(args, '-c', v.changes);
      // Docker 29 replaced --pause (deprecated, ignored when false) with --no-pause.
      if (v.noPause) args.push(c.newCommit ? '--no-pause' : '--pause=false');
      return [...args, c.id, v.ref.trim()];
    },
  },
  stop: {
    title: 'form.stop', mode: 'run', danger: true,
    fields: [{ k: 'time', type: 'number', ph: '10' }, { k: 'signal', type: 'select', opts: SIGNALS, show: (v, c) => c.newSignal }],
    build(v, c) {
      const args = [c.verb || 'stop'];
      A.opt(args, '-t', v.time);
      A.opt(args, '-s', v.signal);
      return [...args, ...ids(c)];
    },
  },
  kill: {
    title: 'form.kill', mode: 'run', danger: true,
    fields: [{ k: 'signal', type: 'select', opts: SIGNALS }],
    build(v, c) { const args = ['kill']; A.opt(args, '-s', v.signal); return [...args, ...ids(c)]; },
  },
  rmContainer: {
    title: 'form.rmContainer', mode: 'run', danger: true,
    fields: [{ k: 'force', type: 'bool', def: (c) => !!c.running }, { k: 'removeVolumes', type: 'bool' }],
    build(v, c) { const args = ['rm']; A.flag(args, '-f', v.force); A.flag(args, '-v', v.removeVolumes); return [...args, ...ids(c)]; },
  },
  pruneContainers: {
    title: 'form.pruneContainers', mode: 'stream', danger: true, // shows what was removed and the space reclaimed
    fields: [{ k: 'until', type: 'text', ph: '24h' }, { k: 'filterLabel', type: 'text', ph: 'app=shop' }],
    build(v) {
      const args = ['container', 'prune', '-f'];
      if (v.until) args.push('--filter', 'until=' + v.until.trim());
      if (v.filterLabel) args.push('--filter', 'label=' + v.filterLabel.trim());
      return args;
    },
  },
  attach: {
    title: 'form.attach', mode: 'tty',
    fields: [{ k: 'noStdin', type: 'bool' }, { k: 'detachKeys', type: 'text', ph: 'ctrl-p,ctrl-q' }],
    build(v, c) {
      const args = ['attach'];
      A.flag(args, '--no-stdin', v.noStdin);
      A.opt(args, '--detach-keys', v.detachKeys);
      return [...args, c.id];
    },
  },
  waitContainer: {
    title: 'form.wait', mode: 'stream', fields: [],
    build: (v, c) => ['wait', ...ids(c)],
  },

  // ---------- Images ----------
  pull: {
    title: 'form.pull', mode: 'stream',
    fields: [
      { k: 'image', type: 'text', req: true, ph: 'nginx:1.27-alpine', def: (c) => c.image || '' },
      { k: 'platform', type: 'text', ph: 'linux/amd64' },
      { k: 'allTags', type: 'bool' },
    ],
    build(v) { const args = ['pull']; A.opt(args, '--platform', v.platform); A.flag(args, '-a', v.allTags); return [...args, v.image.trim()]; },
  },
  push: {
    title: 'form.push', mode: 'stream',
    fields: [{ k: 'image', type: 'text', req: true, def: (c) => c.image || '' }, { k: 'allTags', type: 'bool' }],
    build(v) { const args = ['push']; A.flag(args, '-a', v.allTags); return [...args, v.image.trim()]; },
  },
  tag: {
    title: 'form.tag', mode: 'run',
    fields: [{ k: 'source', type: 'text', req: true, def: (c) => c.image || '' }, { k: 'target', type: 'text', req: true, ph: 'registry.example.com/app:1.0' }],
    build: (v) => ['tag', v.source.trim(), v.target.trim()],
  },
  rmImage: {
    title: 'form.rmImage', mode: 'run', danger: true,
    fields: [{ k: 'force', type: 'bool' }, { k: 'noPrune', type: 'bool' }],
    build(v, c) { const args = ['rmi']; A.flag(args, '-f', v.force); A.flag(args, '--no-prune', v.noPrune); return [...args, ...ids(c)]; },
  },
  pruneImages: {
    title: 'form.pruneImages', mode: 'stream', danger: true, // shows what was removed and the space reclaimed
    fields: [{ k: 'all', type: 'bool' }, { k: 'until', type: 'text', ph: '240h' }],
    build(v) { const args = ['image', 'prune', '-f']; A.flag(args, '-a', v.all); if (v.until) args.push('--filter', 'until=' + v.until.trim()); return args; },
  },
  save: {
    title: 'form.save', mode: 'download',
    fields: [{ k: 'images', type: 'lines', req: true, def: (c) => (c.ids || []).join('\n') }, { k: 'platform', type: 'text', show: (v, c) => c.newSave }],
    build(v) { const args = ['save']; A.opt(args, '--platform', v.platform); return { args: [...args, ...A.lines(v.images)], fileName: A.lines(v.images)[0].replace(/[/:@]/g, '_') + '.tar' }; },
  },
  load: {
    title: 'form.load', mode: 'stream',
    fields: [{ k: 'file', type: 'localfile', req: true, filter: 'tar' }],
    build: (v) => ({ args: ['load'], inFile: v.file }),
  },
  import: {
    title: 'form.import', mode: 'stream',
    fields: [
      { k: 'file', type: 'localfile', req: true, filter: 'tar' },
      { k: 'ref', type: 'text', ph: 'myimage:imported' },
      { k: 'message', type: 'text' },
      { k: 'changes', type: 'lines' },
      { k: 'platform', type: 'text' },
    ],
    build(v) {
      const args = ['import'];
      A.opt(args, '-m', v.message);
      A.each(args, '-c', v.changes);
      A.opt(args, '--platform', v.platform);
      args.push('-');
      if (v.ref?.trim()) args.push(v.ref.trim());
      return { args, inFile: v.file };
    },
  },
  build: {
    title: 'form.build', mode: 'stream',
    fields: [
      { k: 'source', type: 'radio', opts: ['local', 'server'], def: 'local' },
      { k: 'dir', type: 'localdir', req: true, show: (v) => v.source === 'local' },
      { k: 'serverDir', type: 'text', req: true, ph: '/srv/app', show: (v) => v.source === 'server', hint: 'h.serverPath' },
      { k: 'dockerfile', type: 'text', ph: 'Dockerfile' },
      { k: 'tags', type: 'lines', ph: 'registry.example.com/app:1.0' },
      { k: 'buildArgs', type: 'lines', ph: 'VERSION=1.0' },
      { k: 'target', type: 'text' },
      { k: 'platform', type: 'text', ph: 'linux/amd64', show: (v, c) => c.buildx },
      { k: 'noCache', type: 'bool' },
      { k: 'pullBase', type: 'bool' },
      { k: 'pushAfter', type: 'bool', show: (v, c) => c.buildx },
      { k: 'extra', type: 'words', hint: 'h.extra' },
    ],
    build(v, c) {
      const args = c.buildx ? ['buildx', 'build'] : ['build'];
      if (v.dockerfile?.trim()) {
        // In an uploaded context, the Dockerfile path is relative to it.
        args.push('-f', v.dockerfile.trim());
      }
      A.each(args, '-t', v.tags);
      A.each(args, '--build-arg', v.buildArgs);
      A.opt(args, '--target', v.target);
      if (c.buildx) A.opt(args, '--platform', v.platform);
      A.flag(args, '--no-cache', v.noCache);
      A.flag(args, '--pull', v.pullBase);
      if (c.buildx) args.push(v.pushAfter ? '--push' : '--load');
      if (c.buildx) args.push('--progress', 'plain');
      args.push(...A.words(v.extra));
      if (v.source === 'server') return [...args, v.serverDir.trim()];
      return { args: [...args, '-'], inDir: v.dir, ignore: true };
    },
  },
  search: {
    title: 'form.search', mode: 'run', result: 'searchResult',
    fields: [{ k: 'term', type: 'text', req: true }, { k: 'limit', type: 'number', def: '25' }, { k: 'official', type: 'bool' }],
    build(v) {
      const args = ['search', '--no-trunc', '--format', '{{json .}}'];
      A.opt(args, '--limit', v.limit);
      if (v.official) args.push('--filter', 'is-official=true');
      return [...args, v.term.trim()];
    },
  },

  // ---------- Build (buildx), manifests ----------
  bake: {
    title: 'form.bake', mode: 'stream',
    fields: [
      { k: 'files', type: 'lines', ph: '/srv/app/docker-bake.hcl', hint: 'h.serverPath' },
      { k: 'targets', type: 'text', ph: 'default' },
      { k: 'set', type: 'lines', ph: '*.platform=linux/amd64' },
      { k: 'noCache', type: 'bool' },
      { k: 'pushAfter', type: 'bool' },
      { k: 'loadAfter', type: 'bool' },
    ],
    build(v) {
      const args = ['buildx', 'bake', '--progress', 'plain'];
      A.each(args, '-f', v.files);
      A.each(args, '--set', v.set);
      A.flag(args, '--no-cache', v.noCache);
      A.flag(args, '--push', v.pushAfter);
      A.flag(args, '--load', v.loadAfter);
      return [...args, ...A.words(v.targets)];
    },
  },
  builderCreate: {
    title: 'form.builderCreate', mode: 'stream',
    fields: [
      { k: 'name', type: 'text' },
      { k: 'driver', type: 'select', opts: ['docker-container', 'kubernetes', 'remote'] },
      { k: 'driverOpts', type: 'lines', ph: 'network=host' },
      { k: 'platform', type: 'text' },
      { k: 'use', type: 'bool' },
      { k: 'bootstrap', type: 'bool', def: true },
    ],
    build(v) {
      const args = ['buildx', 'create'];
      A.opt(args, '--name', v.name);
      A.opt(args, '--driver', v.driver);
      A.each(args, '--driver-opt', v.driverOpts);
      A.opt(args, '--platform', v.platform);
      A.flag(args, '--use', v.use);
      A.flag(args, '--bootstrap', v.bootstrap);
      return args;
    },
  },
  buildPrune: {
    title: 'form.buildPrune', mode: 'stream', danger: true,
    fields: [{ k: 'all', type: 'bool' }, { k: 'until', type: 'text', ph: '72h' }, { k: 'builder', type: 'text', def: (c) => c.builder || '' }],
    build(v, c) {
      const args = c.buildx ? ['buildx', 'prune', '-f'] : ['builder', 'prune', '-f'];
      A.flag(args, '-a', v.all);
      if (v.until) args.push('--filter', 'until=' + v.until.trim());
      if (c.buildx) A.opt(args, '--builder', v.builder);
      return args;
    },
  },
  imagetoolsInspect: {
    title: 'form.imagetoolsInspect', mode: 'run', result: 'text',
    fields: [{ k: 'image', type: 'text', req: true, def: (c) => c.image || '' }, { k: 'raw', type: 'bool' }],
    build(v) { const args = ['buildx', 'imagetools', 'inspect']; A.flag(args, '--raw', v.raw); return [...args, v.image.trim()]; },
  },
  imagetoolsCreate: {
    title: 'form.imagetoolsCreate', mode: 'stream',
    fields: [{ k: 'tags', type: 'lines', req: true }, { k: 'sources', type: 'lines', req: true }, { k: 'append', type: 'bool' }, { k: 'dryRun', type: 'bool' }],
    build(v) {
      const args = ['buildx', 'imagetools', 'create'];
      A.each(args, '-t', v.tags);
      A.flag(args, '--append', v.append);
      A.flag(args, '--dry-run', v.dryRun);
      return [...args, ...A.lines(v.sources)];
    },
  },
  manifestInspect: {
    title: 'form.manifestInspect', mode: 'run', result: 'text',
    fields: [{ k: 'image', type: 'text', req: true, def: (c) => c.image || '' }, { k: 'verbose', type: 'bool' }, { k: 'insecure', type: 'bool' }],
    build(v) { const args = ['manifest', 'inspect']; A.flag(args, '-v', v.verbose); A.flag(args, '--insecure', v.insecure); return [...args, v.image.trim()]; },
  },
  manifestCreate: {
    title: 'form.manifestCreate', mode: 'run',
    fields: [{ k: 'list', type: 'text', req: true }, { k: 'sources', type: 'lines', req: true }, { k: 'amend', type: 'bool' }, { k: 'insecure', type: 'bool' }],
    build(v) {
      const args = ['manifest', 'create'];
      A.flag(args, '--amend', v.amend);
      A.flag(args, '--insecure', v.insecure);
      return [...args, v.list.trim(), ...A.lines(v.sources)];
    },
  },
  manifestAnnotate: {
    title: 'form.manifestAnnotate', mode: 'run',
    fields: [{ k: 'list', type: 'text', req: true }, { k: 'image', type: 'text', req: true }, { k: 'os', type: 'text' }, { k: 'arch', type: 'text' }, { k: 'variant', type: 'text' }],
    build(v) {
      const args = ['manifest', 'annotate'];
      A.opt(args, '--os', v.os); A.opt(args, '--arch', v.arch); A.opt(args, '--variant', v.variant);
      return [...args, v.list.trim(), v.image.trim()];
    },
  },
  manifestPush: {
    title: 'form.manifestPush', mode: 'stream',
    fields: [{ k: 'list', type: 'text', req: true }, { k: 'purge', type: 'bool' }, { k: 'insecure', type: 'bool' }],
    build(v) { const args = ['manifest', 'push']; A.flag(args, '--purge', v.purge); A.flag(args, '--insecure', v.insecure); return [...args, v.list.trim()]; },
  },
  manifestRm: {
    title: 'form.manifestRm', mode: 'run', danger: true,
    fields: [{ k: 'lists', type: 'lines', req: true }],
    build: (v) => ['manifest', 'rm', ...A.lines(v.lists)],
  },

  // ---------- Volumes, networks ----------
  volumeCreate: {
    title: 'form.volumeCreate', mode: 'run',
    fields: [
      { k: 'name', type: 'text' }, { k: 'driver', type: 'text', ph: 'local' },
      { k: 'driverOpts', type: 'lines', ph: 'type=nfs\no=addr=10.0.0.5,rw\ndevice=:/exports/data' }, { k: 'labels', type: 'lines' },
      { k: 'extra', type: 'words', ph: '--scope multi --sharing onewriter', hint: 'h.extra' },
    ],
    build(v) {
      const args = ['volume', 'create'];
      A.opt(args, '-d', v.driver);
      A.each(args, '-o', v.driverOpts);
      A.each(args, '--label', v.labels); // volume create has no -l
      args.push(...A.words(v.extra));
      if (v.name?.trim()) args.push(v.name.trim());
      return args;
    },
  },
  volumeUpdate: {
    // Cluster (CSI) volumes of a swarm.
    title: 'form.volumeUpdate', mode: 'run',
    fields: [{ k: 'availability', type: 'select', opts: ['active', 'pause', 'drain'] }],
    build: (v, c) => ['volume', 'update', '--availability', v.availability, c.id],
  },
  volumeRm: {
    title: 'form.volumeRm', mode: 'run', danger: true,
    fields: [{ k: 'force', type: 'bool' }],
    build(v, c) { const args = ['volume', 'rm']; A.flag(args, '-f', v.force); return [...args, ...ids(c)]; },
  },
  volumePrune: {
    title: 'form.volumePrune', mode: 'stream', danger: true, // shows what was removed and the space reclaimed
    fields: [{ k: 'allVolumes', type: 'bool', show: (v, c) => c.newVolumePrune }, { k: 'filterLabel', type: 'text' }],
    build(v) {
      const args = ['volume', 'prune', '-f'];
      A.flag(args, '-a', v.allVolumes);
      if (v.filterLabel) args.push('--filter', 'label=' + v.filterLabel.trim());
      return args;
    },
  },
  networkCreate: {
    title: 'form.networkCreate', mode: 'run',
    fields: [
      { k: 'name', type: 'text', req: true },
      { k: 'driver', type: 'select', opts: ['', 'bridge', 'overlay', 'macvlan', 'ipvlan'] },
      { k: 'subnet', type: 'text', ph: '172.30.0.0/16' },
      { k: 'gateway', type: 'text', ph: '172.30.0.1' },
      { k: 'ipRange', type: 'text' },
      { k: 'internal', type: 'bool' },
      { k: 'attachable', type: 'bool' },
      { k: 'ipv6', type: 'bool' },
      { k: 'driverOpts', type: 'lines', ph: 'com.docker.network.bridge.name=br-shop' },
      { k: 'labels', type: 'lines' },
    ],
    build(v) {
      const args = ['network', 'create'];
      A.opt(args, '-d', v.driver);
      A.opt(args, '--subnet', v.subnet);
      A.opt(args, '--gateway', v.gateway);
      A.opt(args, '--ip-range', v.ipRange);
      A.flag(args, '--internal', v.internal);
      A.flag(args, '--attachable', v.attachable);
      A.flag(args, '--ipv6', v.ipv6);
      A.each(args, '-o', v.driverOpts);
      A.each(args, '--label', v.labels);
      return [...args, v.name.trim()];
    },
  },
  networkConnect: {
    title: 'form.networkConnect', mode: 'run',
    fields: [{ k: 'container', type: 'text', req: true }, { k: 'aliases', type: 'lines' }, { k: 'ip', type: 'text' }],
    build(v, c) {
      const args = ['network', 'connect'];
      A.each(args, '--alias', v.aliases);
      A.opt(args, '--ip', v.ip);
      return [...args, c.id, v.container.trim()];
    },
  },
  networkDisconnect: {
    title: 'form.networkDisconnect', mode: 'run', danger: true,
    fields: [{ k: 'container', type: 'text', req: true, def: (c) => c.container || '' }, { k: 'force', type: 'bool' }],
    build(v, c) { const args = ['network', 'disconnect']; A.flag(args, '-f', v.force); return [...args, c.id, v.container.trim()]; },
  },
  networkPrune: {
    title: 'form.networkPrune', mode: 'stream', danger: true, // shows what was removed and the space reclaimed
    fields: [{ k: 'until', type: 'text' }],
    build(v) { const args = ['network', 'prune', '-f']; if (v.until) args.push('--filter', 'until=' + v.until.trim()); return args; },
  },

  // ---------- Compose ----------
  composeUp: {
    title: 'form.composeUp', mode: 'stream',
    fields: [
      { k: 'services', type: 'services' },
      { k: 'buildFirst', type: 'bool' },
      { k: 'pullPolicy', type: 'select', opts: ['', 'missing', 'always', 'never'] },
      { k: 'forceRecreate', type: 'bool' },
      { k: 'noRecreate', type: 'bool' },
      { k: 'removeOrphans', type: 'bool' },
      { k: 'noDeps', type: 'bool' },
      { k: 'scale', type: 'lines', ph: 'worker=3' },
      { k: 'extra', type: 'words', hint: 'h.extra' },
    ],
    build(v, c) {
      const args = [...c.base, 'up', '-d'];
      A.flag(args, '--build', v.buildFirst);
      A.opt(args, '--pull', v.pullPolicy);
      A.flag(args, '--force-recreate', v.forceRecreate);
      A.flag(args, '--no-recreate', v.noRecreate);
      A.flag(args, '--remove-orphans', v.removeOrphans);
      A.flag(args, '--no-deps', v.noDeps);
      A.each(args, '--scale', v.scale);
      return [...args, ...A.words(v.extra), ...(v.services || [])];
    },
  },
  composeNew: {
    title: 'form.composeNew', mode: 'stream',
    fields: [
      { k: 'project', type: 'text', req: true, ph: 'shop' },
      { k: 'source', type: 'radio', opts: ['server', 'paste'], def: 'server' },
      { k: 'files', type: 'lines', req: true, ph: '/srv/shop/compose.yaml', show: (v) => v.source === 'server', hint: 'h.serverPath' },
      { k: 'yaml', type: 'textarea', req: true, ph: 'services:\n  web:\n    image: nginx:1.27-alpine', show: (v) => v.source === 'paste' },
      { k: 'workdir', type: 'text', ph: '/srv/shop', hint: 'h.workdir' },
      { k: 'envFiles', type: 'lines', hint: 'h.serverPath' },
      { k: 'pullPolicy', type: 'select', opts: ['', 'missing', 'always', 'never'] },
      { k: 'buildFirst', type: 'bool' },
    ],
    build(v) {
      const args = ['compose', '-p', v.project.trim()];
      A.opt(args, '--project-directory', v.workdir);
      if (v.source === 'paste') args.push('-f', '-'); else A.each(args, '-f', v.files);
      A.each(args, '--env-file', v.envFiles);
      args.push('up', '-d');
      A.opt(args, '--pull', v.pullPolicy);
      A.flag(args, '--build', v.buildFirst);
      return v.source === 'paste' ? { args, stdin: v.yaml } : args;
    },
  },
  composeDown: {
    title: 'form.composeDown', mode: 'stream', danger: true,
    fields: [{ k: 'removeVolumes', type: 'bool', hint: 'h.downVolumes' }, { k: 'rmi', type: 'select', opts: ['', 'local', 'all'] }, { k: 'removeOrphans', type: 'bool' }, { k: 'time', type: 'number' }],
    build(v, c) {
      const args = [...c.base, 'down'];
      A.flag(args, '-v', v.removeVolumes);
      A.opt(args, '--rmi', v.rmi);
      A.flag(args, '--remove-orphans', v.removeOrphans);
      A.opt(args, '-t', v.time);
      return args;
    },
  },
  composeSimple: {
    // pull, build, push, restart, stop, start, pause, unpause, kill, rm,
    // create: the verb comes from the context.
    title: (c) => 'compose.' + c.verb, mode: 'stream', danger: (c) => ['stop', 'restart', 'kill', 'rm'].includes(c.verb),
    fields: [
      { k: 'services', type: 'services' },
      { k: 'time', type: 'number', show: (v, c) => ['stop', 'restart'].includes(c.verb) },
      { k: 'signal', type: 'select', opts: SIGNALS, show: (v, c) => c.verb === 'kill' },
      { k: 'noCache', type: 'bool', show: (v, c) => c.verb === 'build' },
      // Compose 5.7 replaced push --ignore-push-failures with --ignore-missing.
      { k: 'ignoreFailures', type: 'bool', show: (v, c) => c.verb === 'pull' || (c.verb === 'push' && !versionAtLeast(c.compose, '5.7')) },
      { k: 'ignoreMissing', type: 'bool', show: (v, c) => c.verb === 'push' && versionAtLeast(c.compose, '5.7') },
      { k: 'removeVolumes', type: 'bool', show: (v, c) => c.verb === 'rm' },
    ],
    build(v, c) {
      const args = [...c.base, c.verb];
      if (c.verb === 'rm') args.push('-f', '-s');
      A.opt(args, '-t', ['stop', 'restart'].includes(c.verb) ? v.time : '');
      if (c.verb === 'kill') A.opt(args, '-s', v.signal);
      if (c.verb === 'build') A.flag(args, '--no-cache', v.noCache);
      if (c.verb === 'pull') A.flag(args, '--ignore-pull-failures', v.ignoreFailures);
      if (c.verb === 'push') {
        if (versionAtLeast(c.compose, '5.7')) A.flag(args, '--ignore-missing', v.ignoreMissing);
        else A.flag(args, '--ignore-push-failures', v.ignoreFailures);
      }
      if (c.verb === 'rm') A.flag(args, '-v', v.removeVolumes);
      return [...args, ...(v.services || [])];
    },
  },
  composeScale: {
    title: 'form.composeScale', mode: 'stream',
    fields: [{ k: 'scale', type: 'lines', req: true, ph: 'worker=3', def: (c) => (c.services || []).map((s) => s + '=').join('\n') }, { k: 'noDeps', type: 'bool' }],
    build(v, c) {
      if (c.newScale) { const args = [...c.base, 'scale']; A.flag(args, '--no-deps', v.noDeps); return [...args, ...A.lines(v.scale)]; }
      const args = [...c.base, 'up', '-d', '--no-recreate'];
      A.flag(args, '--no-deps', v.noDeps);
      A.each(args, '--scale', v.scale);
      return args;
    },
  },
  composeRun: {
    title: 'form.composeRun', mode: 'tty',
    fields: [
      { k: 'service', type: 'select', req: true, opts: (c) => c.services || [] },
      { k: 'command', type: 'words' },
      { k: 'env', type: 'lines' },
      { k: 'user', type: 'text' },
      { k: 'workdir', type: 'text' },
      { k: 'servicePorts', type: 'bool' },
      { k: 'noDeps', type: 'bool' },
      { k: 'rm', type: 'bool', def: true },
    ],
    build(v, c) {
      const args = [...c.base, 'run'];
      A.flag(args, '--rm', v.rm);
      A.each(args, '-e', v.env);
      A.opt(args, '-u', v.user);
      A.opt(args, '-w', v.workdir);
      A.flag(args, '--service-ports', v.servicePorts);
      A.flag(args, '--no-deps', v.noDeps);
      return [...args, v.service, ...A.words(v.command)];
    },
  },
  composeExec: {
    title: 'form.composeExec', mode: 'tty',
    fields: [
      { k: 'service', type: 'select', req: true, opts: (c) => c.services || [] },
      { k: 'command', type: 'words', req: true, def: 'sh' },
      { k: 'index', type: 'number' },
      { k: 'user', type: 'text' },
      { k: 'workdir', type: 'text' },
    ],
    build(v, c) {
      const args = [...c.base, 'exec'];
      A.opt(args, '--index', v.index);
      A.opt(args, '-u', v.user);
      A.opt(args, '-w', v.workdir);
      return [...args, v.service, ...A.words(v.command)];
    },
  },
  composeWatch: {
    title: 'form.composeWatch', mode: 'stream',
    fields: [{ k: 'services', type: 'services' }, { k: 'noUp', type: 'bool' }],
    build(v, c) { const args = [...c.base, 'watch']; A.flag(args, '--no-up', v.noUp); return [...args, ...(v.services || [])]; },
  },
  composePublish: {
    title: 'form.composePublish', mode: 'stream',
    fields: [{ k: 'repository', type: 'text', req: true, ph: 'registry.example.com/shop-compose:1.0' }, { k: 'withEnv', type: 'bool' }],
    build(v, c) { const args = [...c.base, 'publish']; A.flag(args, '--with-env', v.withEnv); return [...args, v.repository.trim()]; },
  },
  composeWait: {
    title: 'form.composeWait', mode: 'stream',
    fields: [{ k: 'services', type: 'services', req: true }, { k: 'downProject', type: 'bool' }],
    build(v, c) { const args = [...c.base, 'wait']; A.flag(args, '--down-project', v.downProject); return [...args, ...(v.services || [])]; },
  },
  composePort: {
    title: 'form.composePort', mode: 'run', result: 'text',
    fields: [{ k: 'service', type: 'select', req: true, opts: (c) => c.services || [] }, { k: 'privatePort', type: 'number', req: true, ph: '80' }, { k: 'protocol', type: 'select', opts: ['', 'tcp', 'udp'] }],
    build(v, c) { const args = [...c.base, 'port']; A.opt(args, '--protocol', v.protocol); return [...args, v.service, String(v.privatePort).trim()]; },
  },
  composeAttach: {
    title: 'form.composeAttach', mode: 'tty',
    fields: [
      { k: 'service', type: 'select', req: true, opts: (c) => c.services || [] },
      { k: 'index', type: 'number' },
      { k: 'noStdin', type: 'bool' },
      { k: 'detachKeys', type: 'text', ph: 'ctrl-p,ctrl-q' },
    ],
    build(v, c) {
      const args = [...c.base, 'attach'];
      A.opt(args, '--index', v.index);
      A.flag(args, '--no-stdin', v.noStdin);
      A.opt(args, '--detach-keys', v.detachKeys);
      return [...args, v.service];
    },
  },
  composeCp: {
    // Between a service container and the server (docker cp in the Files tab
    // of a container copies to and from this computer).
    title: 'form.composeCp', mode: 'run',
    fields: [
      { k: 'direction', type: 'radio', opts: ['fromService', 'toService'], def: 'fromService' },
      { k: 'service', type: 'select', req: true, opts: (c) => c.services || [] },
      { k: 'index', type: 'number' },
      { k: 'containerPath', type: 'text', req: true, ph: '/etc/nginx/conf.d' },
      { k: 'serverPath', type: 'text', req: true, ph: '/srv/backup/', hint: 'h.serverPath' },
      { k: 'archive', type: 'bool' },
      { k: 'followLink', type: 'bool' },
    ],
    build(v, c) {
      const args = [...c.base, 'cp'];
      A.opt(args, '--index', v.index);
      A.flag(args, '-a', v.archive);
      A.flag(args, '-L', v.followLink);
      const inside = v.service + ':' + v.containerPath.trim(), outside = v.serverPath.trim();
      return v.direction === 'toService' ? [...args, outside, inside] : [...args, inside, outside];
    },
  },
  composeCommit: {
    title: 'form.composeCommit', mode: 'run',
    fields: [
      { k: 'service', type: 'select', req: true, opts: (c) => c.services || [] },
      { k: 'index', type: 'number' },
      { k: 'ref', type: 'text', req: true, ph: 'myimage:snapshot' },
      { k: 'message', type: 'text' },
      { k: 'author', type: 'text' },
      { k: 'changes', type: 'lines', ph: 'ENV DEBUG=1' },
      { k: 'noPause', type: 'bool' },
    ],
    build(v, c) {
      const args = [...c.base, 'commit'];
      A.opt(args, '--index', v.index);
      A.opt(args, '-m', v.message);
      A.opt(args, '-a', v.author);
      A.each(args, '-c', v.changes);
      if (v.noPause) args.push('--pause=false');
      return [...args, v.service, v.ref.trim()];
    },
  },
  composeExport: {
    title: 'form.composeExport', mode: 'download',
    fields: [{ k: 'service', type: 'select', req: true, opts: (c) => c.services || [] }, { k: 'index', type: 'number' }],
    build(v, c) {
      const args = [...c.base, 'export'];
      A.opt(args, '--index', v.index);
      return { args: [...args, v.service], fileName: `${c.name}-${v.service}.tar` };
    },
  },
  composeBridge: {
    title: 'form.composeBridge', mode: 'stream',
    fields: [
      { k: 'outputDir', type: 'text', req: true, ph: '/srv/shop/k8s', hint: 'h.serverPath' },
      { k: 'transformations', type: 'lines', ph: 'docker/compose-bridge-kubernetes' },
      { k: 'templates', type: 'text', hint: 'h.serverPath' },
    ],
    build(v, c) {
      const args = [...c.base, 'bridge', 'convert', '-o', v.outputDir.trim()];
      if (versionAtLeast(c.compose, '5.6')) args.push('-y'); // else it does not ask
      A.each(args, '-t', v.transformations);
      A.opt(args, '--templates', v.templates);
      return args;
    },
  },

  // ---------- Swarm ----------
  swarmInit: {
    title: 'form.swarmInit', mode: 'run', result: 'text',
    fields: [
      { k: 'advertiseAddr', type: 'text', ph: '10.0.3.10' },
      { k: 'listenAddr', type: 'text', ph: '0.0.0.0:2377' },
      { k: 'dataPathAddr', type: 'text' },
      { k: 'defaultAddrPool', type: 'lines', ph: '10.20.0.0/16' },
      { k: 'autolock', type: 'bool' },
      { k: 'forceNewCluster', type: 'bool' },
    ],
    build(v) {
      const args = ['swarm', 'init'];
      A.opt(args, '--advertise-addr', v.advertiseAddr);
      A.opt(args, '--listen-addr', v.listenAddr);
      A.opt(args, '--data-path-addr', v.dataPathAddr);
      A.each(args, '--default-addr-pool', v.defaultAddrPool);
      A.flag(args, '--autolock', v.autolock);
      A.flag(args, '--force-new-cluster', v.forceNewCluster);
      return args;
    },
  },
  swarmJoin: {
    title: 'form.swarmJoin', mode: 'run', result: 'text',
    fields: [
      { k: 'token', type: 'text', req: true, ph: 'SWMTKN-1-…' },
      { k: 'remoteAddr', type: 'text', req: true, ph: '10.0.3.10:2377' },
      { k: 'advertiseAddr', type: 'text' },
      { k: 'listenAddr', type: 'text' },
      { k: 'availability', type: 'select', opts: ['', 'active', 'pause', 'drain'] },
    ],
    build(v) {
      const args = ['swarm', 'join', '--token', v.token.trim()];
      A.opt(args, '--advertise-addr', v.advertiseAddr);
      A.opt(args, '--listen-addr', v.listenAddr);
      A.opt(args, '--availability', v.availability);
      return [...args, v.remoteAddr.trim()];
    },
  },
  swarmLeave: {
    title: 'form.swarmLeave', mode: 'run', danger: true,
    fields: [{ k: 'force', type: 'bool', hint: 'h.leaveForce' }],
    build(v) { const args = ['swarm', 'leave']; A.flag(args, '-f', v.force); return args; },
  },
  swarmJoinToken: {
    title: 'form.swarmJoinToken', mode: 'run', result: 'text',
    fields: [{ k: 'role', type: 'select', opts: ['worker', 'manager'] }, { k: 'rotate', type: 'bool' }],
    build(v) { const args = ['swarm', 'join-token']; A.flag(args, '--rotate', v.rotate); return [...args, v.role || 'worker']; },
  },
  swarmUpdate: {
    title: 'form.swarmUpdate', mode: 'run',
    fields: [
      { k: 'autolockState', type: 'select', opts: ['', 'true', 'false'] },
      { k: 'certExpiry', type: 'text', ph: '2160h0m0s' },
      { k: 'dispatcherHeartbeat', type: 'text', ph: '5s' },
      { k: 'taskHistoryLimit', type: 'number', ph: '5' },
      { k: 'snapshotInterval', type: 'number' },
    ],
    build(v) {
      const args = ['swarm', 'update'];
      if (v.autolockState) args.push('--autolock=' + v.autolockState);
      A.opt(args, '--cert-expiry', v.certExpiry);
      A.opt(args, '--dispatcher-heartbeat', v.dispatcherHeartbeat);
      A.opt(args, '--task-history-limit', v.taskHistoryLimit);
      A.opt(args, '--snapshot-interval', v.snapshotInterval);
      if (args.length === 2) throw new Error(t('form.nothing'));
      return args;
    },
  },
  swarmUnlock: {
    title: 'form.swarmUnlock', mode: 'run',
    fields: [{ k: 'unlockKey', type: 'text', req: true, secret: true, ph: 'SWMKEY-1-…' }],
    build: (v) => ({ args: ['swarm', 'unlock'], stdin: v.unlockKey.trim() + '\n' }),
  },
  swarmUnlockKey: {
    title: 'form.swarmUnlockKey', mode: 'run', result: 'text',
    fields: [{ k: 'rotate', type: 'bool' }],
    build(v) { const args = ['swarm', 'unlock-key']; A.flag(args, '--rotate', v.rotate); return args; },
  },
  swarmCa: {
    title: 'form.swarmCa', mode: 'stream',
    fields: [{ k: 'rotate', type: 'bool' }, { k: 'certExpiry', type: 'text' }, { k: 'externalCa', type: 'text' }],
    build(v) {
      const args = ['swarm', 'ca'];
      A.flag(args, '--rotate', v.rotate);
      A.opt(args, '--cert-expiry', v.certExpiry);
      A.opt(args, '--external-ca', v.externalCa);
      return args;
    },
  },
  serviceCreate: {
    title: 'form.serviceCreate', mode: 'run',
    fields: [
      { k: 'image', type: 'text', req: true },
      { k: 'name', type: 'text' },
      { k: 'mode', type: 'select', opts: ['', 'replicated', 'global'] },
      { k: 'replicas', type: 'number', show: (v) => v.mode !== 'global' },
      { k: 'command', type: 'words' },
      { k: 'ports', type: 'lines', ph: '80:8080' },
      { k: 'env', type: 'lines' },
      { k: 'mounts', type: 'lines', ph: 'type=volume,source=data,target=/data' },
      { k: 'networks', type: 'lines' },
      { k: 'constraints', type: 'lines', ph: 'node.role==worker' },
      { k: 'secrets', type: 'lines' },
      { k: 'configs', type: 'lines' },
      { k: 'labels', type: 'lines' },
      { k: 'limitCpu', type: 'text' },
      { k: 'limitMemory', type: 'text' },
      { k: 'withRegistryAuth', type: 'bool' },
      { k: 'extra', type: 'words', hint: 'h.extra' },
    ],
    build(v) {
      const args = ['service', 'create', '--detach'];
      A.opt(args, '--name', v.name);
      A.opt(args, '--mode', v.mode);
      if (v.mode !== 'global') A.opt(args, '--replicas', v.replicas);
      A.each(args, '-p', v.ports);
      A.each(args, '-e', v.env);
      A.each(args, '--mount', v.mounts);
      A.each(args, '--network', v.networks);
      A.each(args, '--constraint', v.constraints);
      A.each(args, '--secret', v.secrets);
      A.each(args, '--config', v.configs);
      A.each(args, '-l', v.labels);
      A.opt(args, '--limit-cpu', v.limitCpu);
      A.opt(args, '--limit-memory', v.limitMemory);
      A.flag(args, '--with-registry-auth', v.withRegistryAuth);
      return [...args, ...A.words(v.extra), v.image.trim(), ...A.words(v.command)];
    },
  },
  serviceUpdate: {
    title: 'form.serviceUpdate', mode: 'run',
    fields: [
      { k: 'image', type: 'text', def: (c) => c.image || '' },
      { k: 'envAdd', type: 'lines' },
      { k: 'envRm', type: 'lines' },
      { k: 'publishAdd', type: 'lines' },
      { k: 'publishRm', type: 'lines' },
      { k: 'labelAdd', type: 'lines' },
      { k: 'force', type: 'bool', hint: 'h.forceUpdate' },
      { k: 'withRegistryAuth', type: 'bool' },
      { k: 'extra', type: 'words', hint: 'h.extra' },
    ],
    build(v, c) {
      const args = ['service', 'update', '--detach'];
      if (v.image?.trim() && v.image.trim() !== c.image) args.push('--image', v.image.trim());
      A.each(args, '--env-add', v.envAdd);
      A.each(args, '--env-rm', v.envRm);
      A.each(args, '--publish-add', v.publishAdd);
      A.each(args, '--publish-rm', v.publishRm);
      A.each(args, '--label-add', v.labelAdd);
      A.flag(args, '--force', v.force);
      A.flag(args, '--with-registry-auth', v.withRegistryAuth);
      args.push(...A.words(v.extra));
      if (args.length === 3) throw new Error(t('form.nothing'));
      return [...args, c.id];
    },
  },
  serviceScale: {
    title: 'form.serviceScale', mode: 'run',
    fields: [{ k: 'replicas', type: 'number', req: true, def: (c) => c.replicas ?? '' }],
    build: (v, c) => ['service', 'scale', '--detach', `${c.id}=${String(v.replicas).trim()}`],
  },
  serviceLogs: {
    title: 'form.serviceLogs', mode: 'stream',
    fields: [{ k: 'tail', type: 'number', def: '200' }, { k: 'follow', type: 'bool', def: true }, { k: 'timestamps', type: 'bool' }],
    build(v, c) {
      const args = ['service', 'logs'];
      A.opt(args, '--tail', v.tail);
      A.flag(args, '-f', v.follow);
      A.flag(args, '-t', v.timestamps);
      return [...args, c.id];
    },
  },
  stackDeploy: {
    title: 'form.stackDeploy', mode: 'stream',
    fields: [
      { k: 'stack', type: 'text', req: true, def: (c) => c.id || '' },
      { k: 'source', type: 'radio', opts: ['server', 'paste'], def: 'server' },
      { k: 'files', type: 'lines', req: true, show: (v) => v.source === 'server', hint: 'h.serverPath' },
      { k: 'yaml', type: 'textarea', req: true, show: (v) => v.source === 'paste' },
      { k: 'prune', type: 'bool' },
      { k: 'withRegistryAuth', type: 'bool' },
      { k: 'resolveImage', type: 'select', opts: ['', 'always', 'changed', 'never'] },
    ],
    build(v) {
      const args = ['stack', 'deploy'];
      if (v.source === 'paste') args.push('-c', '-'); else A.each(args, '-c', v.files);
      A.flag(args, '--prune', v.prune);
      A.flag(args, '--with-registry-auth', v.withRegistryAuth);
      A.opt(args, '--resolve-image', v.resolveImage);
      args.push(v.stack.trim());
      return v.source === 'paste' ? { args, stdin: v.yaml } : args;
    },
  },
  stackConfig: {
    // The merged configuration of compose files, as stack deploy reads them.
    title: 'form.stackConfig', mode: 'run', result: 'text',
    fields: [
      { k: 'source', type: 'radio', opts: ['server', 'paste'], def: 'server' },
      { k: 'files', type: 'lines', req: true, show: (v) => v.source === 'server', hint: 'h.serverPath' },
      { k: 'yaml', type: 'textarea', req: true, show: (v) => v.source === 'paste' },
      { k: 'skipInterpolation', type: 'bool' },
    ],
    build(v) {
      const args = ['stack', 'config'];
      if (v.source === 'paste') args.push('-c', '-'); else A.each(args, '-c', v.files);
      A.flag(args, '--skip-interpolation', v.skipInterpolation);
      return v.source === 'paste' ? { args, stdin: v.yaml } : args;
    },
  },
  nodeUpdate: {
    title: 'form.nodeUpdate', mode: 'run',
    fields: [
      { k: 'availability', type: 'select', opts: ['', 'active', 'pause', 'drain'] },
      { k: 'role', type: 'select', opts: ['', 'worker', 'manager'] },
      { k: 'labelAdd', type: 'lines', ph: 'zone=east' },
      { k: 'labelRm', type: 'lines' },
    ],
    build(v, c) {
      const args = ['node', 'update'];
      A.opt(args, '--availability', v.availability);
      A.opt(args, '--role', v.role);
      A.each(args, '--label-add', v.labelAdd);
      A.each(args, '--label-rm', v.labelRm);
      if (args.length === 2) throw new Error(t('form.nothing'));
      return [...args, c.id];
    },
  },
  nodeRm: {
    title: 'form.nodeRm', mode: 'run', danger: true,
    fields: [{ k: 'force', type: 'bool' }],
    build(v, c) { const args = ['node', 'rm']; A.flag(args, '-f', v.force); return [...args, ...ids(c)]; },
  },
  secretCreate: {
    // secret or config: the kind comes from the context.
    title: (c) => (c.kind === 'config' ? 'form.configCreate' : 'form.secretCreate'), mode: 'run',
    fields: [
      { k: 'name', type: 'text', req: true },
      { k: 'source', type: 'radio', opts: ['paste', 'file'], def: 'paste' },
      { k: 'content', type: 'textarea', req: true, show: (v) => v.source === 'paste' },
      { k: 'file', type: 'localfile', req: true, show: (v) => v.source === 'file' },
      { k: 'labels', type: 'lines' },
      { k: 'templateDriver', type: 'text', ph: 'golang' },
    ],
    build(v, c) {
      const args = [c.kind || 'secret', 'create'];
      A.each(args, '-l', v.labels);
      A.opt(args, '--template-driver', v.templateDriver);
      args.push(v.name.trim(), '-');
      return v.source === 'file' ? { args, inFile: v.file } : { args, stdin: v.content };
    },
  },

  // ---------- System ----------
  systemPrune: {
    title: 'form.systemPrune', mode: 'stream', danger: true,
    fields: [{ k: 'all', type: 'bool', hint: 'h.pruneAll' }, { k: 'volumes', type: 'bool', hint: 'h.pruneVolumes' }, { k: 'until', type: 'text', ph: '24h' }],
    build(v) {
      const args = ['system', 'prune', '-f'];
      A.flag(args, '-a', v.all);
      A.flag(args, '--volumes', v.volumes);
      if (v.until) args.push('--filter', 'until=' + v.until.trim());
      return args;
    },
  },
  events: {
    title: 'form.events', mode: 'stream',
    // Without --until docker events keeps waiting for new events.
    fields: [{ k: 'since', type: 'text', ph: '10m', def: '1h' }, { k: 'until', type: 'text', def: '0s', ph: '0s' }, { k: 'filters', type: 'lines', ph: 'type=container\nevent=die' }],
    build(v) {
      const args = ['events'];
      A.opt(args, '--since', v.since);
      A.opt(args, '--until', v.until);
      A.each(args, '--filter', v.filters);
      return args;
    },
  },
  login: {
    title: 'form.login', mode: 'run',
    fields: [{ k: 'server', type: 'text', ph: 'registry.example.com', hint: 'h.loginServer' }, { k: 'username', type: 'text', req: true }, { k: 'password', type: 'text', req: true, secret: true }],
    build(v) {
      const args = ['login', '-u', v.username.trim(), '--password-stdin'];
      if (v.server?.trim()) args.push(v.server.trim());
      return { args, stdin: v.password };
    },
  },
  logout: {
    title: 'form.logout', mode: 'run',
    fields: [{ k: 'server', type: 'text', ph: 'registry.example.com' }],
    build(v) { const args = ['logout']; if (v.server?.trim()) args.push(v.server.trim()); return args; },
  },
  contextCreate: {
    title: 'form.contextCreate', mode: 'run',
    fields: [{ k: 'name', type: 'text', req: true }, { k: 'description', type: 'text' }, { k: 'dockerEndpoint', type: 'text', req: true, ph: 'host=ssh://user@10.0.0.5' }],
    build(v) {
      const args = ['context', 'create'];
      A.opt(args, '--description', v.description);
      return [...args, '--docker', v.dockerEndpoint.trim(), v.name.trim()];
    },
  },
  contextUpdate: {
    title: 'form.contextUpdate', mode: 'run',
    fields: [{ k: 'description', type: 'text' }, { k: 'dockerEndpoint', type: 'text', ph: 'host=ssh://user@10.0.0.5' }],
    build(v, c) {
      const args = ['context', 'update'];
      A.opt(args, '--description', v.description);
      A.opt(args, '--docker', v.dockerEndpoint);
      if (args.length === 2) throw new Error(t('form.nothing'));
      return [...args, c.id];
    },
  },
  contextImport: {
    title: 'form.contextImport', mode: 'run',
    fields: [{ k: 'name', type: 'text', req: true }, { k: 'file', type: 'localfile', req: true }],
    build: (v) => ({ args: ['context', 'import', v.name.trim(), '-'], inFile: v.file }),
  },
  pluginInstall: {
    title: 'form.pluginInstall', mode: 'stream',
    fields: [{ k: 'plugin', type: 'text', req: true, ph: 'vieux/sshfs' }, { k: 'alias', type: 'text' }, { k: 'grantAll', type: 'bool', hint: 'h.grantAll' }, { k: 'disable', type: 'bool' }, { k: 'settings', type: 'lines', ph: 'DEBUG=1' }],
    build(v) {
      const args = ['plugin', 'install'];
      A.opt(args, '--alias', v.alias);
      A.flag(args, '--grant-all-permissions', v.grantAll);
      A.flag(args, '--disable', v.disable);
      return [...args, v.plugin.trim(), ...A.lines(v.settings)];
    },
  },
  pluginSet: {
    title: 'form.pluginSet', mode: 'run',
    fields: [{ k: 'settings', type: 'lines', req: true, ph: 'DEBUG=1' }],
    build: (v, c) => ['plugin', 'set', c.id, ...A.lines(v.settings)],
  },
  pluginUpgrade: {
    title: 'form.pluginUpgrade', mode: 'stream',
    fields: [{ k: 'remote', type: 'text' }, { k: 'grantAll', type: 'bool' }, { k: 'skipRemoteCheck', type: 'bool' }],
    build(v, c) {
      const args = ['plugin', 'upgrade'];
      A.flag(args, '--grant-all-permissions', v.grantAll);
      A.flag(args, '--skip-remote-check', v.skipRemoteCheck);
      args.push(c.id);
      if (v.remote?.trim()) args.push(v.remote.trim());
      return args;
    },
  },
  pluginCreate: {
    title: 'form.pluginCreate', mode: 'stream',
    fields: [{ k: 'name', type: 'text', req: true }, { k: 'serverDir', type: 'text', req: true, hint: 'h.serverPath' }, { k: 'compress', type: 'bool' }],
    build(v) { const args = ['plugin', 'create']; A.flag(args, '--compress', v.compress); return [...args, v.name.trim(), v.serverDir.trim()]; },
  },
  pluginPush: {
    title: 'form.pluginPush', mode: 'stream', fields: [],
    build: (v, c) => ['plugin', 'push', c.id],
  },
  historyRm: {
    title: 'form.historyRm', mode: 'run', danger: true, fields: [],
    build: (v, c) => ['buildx', 'history', 'rm', ...ids(c)],
  },
};

// formTitle returns the title key of form f in context ctx.
function formTitle(f, ctx) { return typeof f.title === 'function' ? f.title(ctx) : f.title; }
function formMode(f, values) { return typeof f.mode === 'function' ? f.mode(values) : f.mode; }
function formDanger(f, ctx) { return typeof f.danger === 'function' ? f.danger(ctx) : !!f.danger; }

// formDefaults returns the initial values of form f.
function formDefaults(f, ctx) {
  const v = {};
  for (const fd of f.fields) {
    let d = typeof fd.def === 'function' ? fd.def(ctx) : fd.def;
    // A select shows its first option when its value is none of them: start there.
    if (d === undefined && fd.type === 'select') d = (typeof fd.opts === 'function' ? fd.opts(ctx) : fd.opts || [])[0];
    if (d === undefined) d = fd.type === 'bool' ? false : fd.type === 'services' ? [] : '';
    v[fd.k] = d;
  }
  return v;
}

// visibleFields returns the fields shown for values v.
function visibleFields(f, v, ctx) { return f.fields.filter((fd) => !fd.show || fd.show(v, ctx)); }

// missingFields returns the required visible fields left empty.
function missingFields(f, v, ctx) {
  return visibleFields(f, v, ctx).filter((fd) => fd.req && (fd.type === 'services' ? !(v[fd.k] || []).length : !String(v[fd.k] ?? '').trim()));
}

// buildForm returns what form f runs for values v: { args, stdin, inFile,
// inDir, ignore, fileName } (throws on bad input such as an open quote).
function buildForm(f, v, ctx) {
  const r = f.build(v, ctx);
  return Array.isArray(r) ? { args: r } : r;
}

if (typeof module !== 'undefined') {
  module.exports = { FORMS, A, formTitle, formMode, formDanger, formDefaults, visibleFields, missingFields, buildForm };
}
