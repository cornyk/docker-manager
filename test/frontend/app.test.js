// The UI logic of frontend/app.js, forms.js and views.js with a fake backend.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain, settle, deferred } = require('./harness');

const PS = [
  { ID: 'a1'.repeat(32), Names: 'shop-api-1', Image: 'shop/api:1.8', State: 'running', Status: 'Up 3 hours', Ports: '0.0.0.0:8081->80/tcp, [::]:8081->80/tcp', Mounts: 'shop-data',
    Labels: 'com.docker.compose.project=shop,com.docker.compose.service=api,com.docker.compose.project.config_files=/srv/shop/compose.yaml,com.docker.compose.project.working_dir=/srv/shop,com.docker.compose.oneoff=False' },
  { ID: 'b2'.repeat(32), Names: 'shop-db-1', Image: 'mysql:8.4', State: 'running', Status: 'Up 3 hours', Ports: '', Mounts: '',
    Labels: 'com.docker.compose.project=shop,com.docker.compose.service=db,com.docker.compose.project.config_files=/srv/shop/compose.yaml,com.docker.compose.project.working_dir=/srv/shop' },
  { ID: 'c3'.repeat(32), Names: 'backup', Image: 'alpine:3.24.4', State: 'exited', Status: 'Exited (1) 2 hours ago', Ports: '', Mounts: '', Labels: '' },
].map((r) => JSON.stringify(r)).join('\n');
const IMAGES = [
  { ID: 'sha256:' + 'f'.repeat(64), Repository: 'alpine', Tag: '3.24.4', Size: '8.4MB', CreatedSince: '7 weeks ago', Digest: '<none>' },
  { ID: 'sha256:' + 'f'.repeat(64), Repository: 'registry.example.com/alpine', Tag: 'copy', Size: '8.4MB', CreatedSince: '7 weeks ago', Digest: '<none>' },
  { ID: 'sha256:' + 'e'.repeat(64), Repository: '<none>', Tag: '<none>', Size: '1MB', CreatedSince: '1 day ago', Digest: '<none>' },
].map((r) => JSON.stringify(r)).join('\n');
const PROBE = { client: '29.10.2', server: '29.10.2', api: '1.57', compose: '5.8.1', composeCmd: 'docker compose', buildx: '0.39.1', sudo: true, command: 'sudo docker',
  info: { ContainersRunning: 2, ContainersStopped: 1, Images: 3, NCPU: 8, MemTotal: 32e9, Swarm: { LocalNodeState: 'inactive' } } };

const ok = (stdout = '') => ({ stdout, stderr: '', code: 0, cmd: '', ms: 1, hint: '' });

// page loads the app connected to "prod" with the lists above.
async function page(extra = {}) {
  let seq = 0;
  const backend = {
    GetSettings: () => ({ theme: 'auto', language: 'en' }),
    SaveSettings: (s) => s,
    ApplyLanguage: () => {},
    LoadConfig: () => ({ configPath: '/cfg/config.yaml', connections: [{ name: 'prod', type: 'ssh', addr: 'deploy@10.0.0.5:22', via: '', sudo: true }, { name: 'wsl', type: 'wsl', addr: 'Ubuntu' }], kept: [] }),
    Connect: () => ({ probe: structuredClone(PROBE) }),
    History: () => [],
    Run: (conn, args) => {
      const cmd = args.join(' ');
      if (cmd.startsWith('ps -a')) return ok(PS);
      if (cmd.startsWith('images')) return ok(IMAGES);
      if (cmd.startsWith('volume ls')) return ok('{"Name":"shop-data","Driver":"local","Scope":"local","Labels":""}\n{"Name":"old","Driver":"local","Scope":"local","Labels":""}');
      if (cmd.startsWith('info')) return ok(JSON.stringify(PROBE.info));
      if (cmd.startsWith('system df')) return ok('{"Type":"Images","TotalCount":"3","Active":"1","Size":"10MB","Reclaimable":"2MB (20%)"}');
      return ok('');
    },
    Start: () => 'p' + (++seq),
    Stop: () => {}, StopRun: () => {},
    Write: () => {}, Resize: () => {},
    Running: () => 0,
    Disconnect: () => {},
    ...extra,
  };
  const p = load({ backend });
  await p.ui.init();
  await settle();
  await p.ui.selectConn('prod');
  await settle();
  return p;
}

test('connecting lists the containers, grouped by Compose project and sorted', async () => {
  const p = await page();
  const { ui } = p;
  assert.equal(ui.probe.server, '29.10.2');
  const g = plain(ui.grouped.map((x) => x.group ?? x.row.name));
  assert.deepEqual(g, ['shop', 'shop-api-1', 'shop-db-1', '', 'backup']);
  assert.deepEqual(plain(ui.rows.find((r) => r.name === 'shop-api-1').ports), ['8081->80/tcp']);
  assert.equal(ui.stateText(ui.rows.find((r) => r.name === 'backup')), 'Exited (1)');
  // The stats stream starts while containers run, as a background command.
  const start = p.called('Start').find((c) => c[1][0] === 'stats');
  assert.ok(start && start[2].background);
  // Compose projects come from the labels.
  ui.setView('compose');
  await settle();
  const proj = ui.rows[0];
  assert.equal(proj.name, 'shop');
  assert.deepEqual(plain(proj.services), ['api', 'db']);
  assert.equal(proj.running, 2);
});

test('images: one row per tag, usage from the containers', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('images');
  await settle();
  assert.equal(ui.rows.length, 3);
  assert.deepEqual(plain(ui.rows.map((r) => r.id)), ['alpine:3.24.4', 'registry.example.com/alpine:copy', 'sha256:' + 'e'.repeat(64)]);
  ui.filter = 'dangling';
  assert.equal(ui.rows.length, 1);
  ui.filter = 'all';
  ui.setView('volumes');
  await settle();
  assert.equal(ui.volumeUsedText(ui.rows.find((r) => r.Name === 'shop-data')), '1 container');
  assert.equal(ui.volumeUsedText(ui.rows.find((r) => r.Name === 'old')), 'unused');
});

test('every form builds a command once its required fields are filled', async () => {
  const p = await page();
  const { FORMS, formDefaults, missingFields, buildForm, visibleFields } = p.run('({ FORMS, formDefaults, missingFields, buildForm, visibleFields })');
  const ctx = { id: 'x', ids: ['x', 'y'], name: 'x', base: ['compose', '-p', 'shop'], services: ['api', 'db'], buildx: true, kind: 'secret', verb: 'stop', newScale: true };
  for (const [id, f] of Object.entries(FORMS)) {
    const v = formDefaults(f, ctx);
    for (const fd of visibleFields(f, v, ctx)) {
      if (!fd.req) continue;
      if (fd.type === 'services') v[fd.k] = ['api'];
      else if (fd.type === 'select') v[fd.k] = (typeof fd.opts === 'function' ? fd.opts(ctx) : fd.opts).find((o) => o) || 'x';
      else if (fd.type === 'number') v[fd.k] = '3';
      else if (fd.type === 'bool') v[fd.k] = true;
      else v[fd.k] = v[fd.k] || 'value';
    }
    // Forms that change things refuse to run without a change.
    if (['update', 'swarmUpdate', 'nodeUpdate', 'contextUpdate', 'serviceUpdate'].includes(id)) v[f.fields.find((x) => x.type !== 'bool').k] = 'v';
    assert.deepEqual(plain(missingFields(f, v, ctx)), [], id);
    const spec = buildForm(f, v, ctx);
    assert.ok(Array.isArray(spec.args) && spec.args.length > 0, id);
    for (const a of spec.args) assert.equal(typeof a, 'string', `${id}: ${JSON.stringify(spec.args)}`);
    assert.ok(!spec.args.includes(''), `${id} has an empty argument: ${JSON.stringify(spec.args)}`);
    // Every label is translated.
    for (const fd of f.fields) assert.notEqual(p.ui.fieldLabel(fd), 'f.' + fd.k, `${id}.${fd.k}`);
    assert.notEqual(p.ui.t(p.run('formTitle')(f, ctx)), p.run('formTitle')(f, ctx), id);
  }
});

test('run form: flags, extra words, interactive runs on a terminal', async () => {
  const p = await page();
  const { ui } = p;
  ui.openForm('run', {});
  Object.assign(ui.modal.values, { image: 'nginx:1.27', name: 'web', ports: '8080:80\n\n 8443:443 ', env: 'A=1', restart: 'always', extra: '--add-host "db:10.0.0.5"', command: 'nginx -g "daemon off;"' });
  assert.equal(ui.formPreview.text, "sudo docker run -d --name web -p 8080:80 -p 8443:443 -e A=1 --restart always --add-host db:10.0.0.5 nginx:1.27 nginx -g 'daemon off;'");
  ui.modal.values.extra = '--label "open';
  assert.match(ui.formPreview.error, /unterminated/);
  ui.modal.values.extra = '';
  ui.modal.values.interactive = true;
  await ui.submitForm();
  await settle();
  const [conn, args, opts] = p.called('Start').at(-1);
  assert.equal(conn, 'prod');
  assert.deepEqual(args.slice(0, 2), ['run', '-it']);
  assert.ok(opts.tty && opts.stdin);
  assert.equal(ui.modal.type, 'task');
  assert.equal(ui.modal.task.kind, 'tty');
});

test('destructive forms ask once more; errors stay in the dialog', async () => {
  let fail = true;
  const p = await page({
    Run: (conn, args) => (args[0] === 'rm' ? (fail ? { stdout: '', stderr: 'Error response from daemon: conflict', code: 1, hint: 'Use force' } : ok('x')) : args[0] === 'ps' ? ok(PS) : ok('')),
  });
  const { ui } = p;
  const rows = ui.rows.filter((r) => r.name === 'backup');
  const rm = ui.rowActionList.find((a) => a.id === 'rm');
  await ui.doAction(rm, rows);
  assert.equal(ui.modal.type, 'form');
  assert.equal(ui.modal.danger, true);
  await ui.submitForm();
  assert.ok(ui.modal.confirmed);
  assert.equal(p.called('Run').filter((c) => c[1][0] === 'rm').length, 0, 'not run before the confirmation');
  await ui.submitForm();
  await settle();
  assert.match(ui.modal.error, /conflict[\s\S]*Use force/);
  fail = false;
  await ui.submitForm();
  await settle();
  assert.equal(ui.modal.type, '');
  assert.deepEqual(p.called('Run').filter((c) => c[1][0] === 'rm').at(-1)[1], ['rm', 'c3'.repeat(32)]);
});

test('actions without a form: confirmation shows the command', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('volumes');
  await settle();
  const start = ui.lists.volumes;
  assert.equal(start.length, 2);
  ui.setView('networks');
  await settle();
  // network rm is confirmed and shows the exact command.
  ui.lists.networks = [{ ID: 'abcdef1234567890', Name: 'shop-net', id: 'abcdef1234567890', Driver: 'bridge', labels: {} }];
  const rm = ui.rowActionList.find((a) => a.id === 'rm');
  await ui.doAction(rm, ui.lists.networks);
  assert.equal(ui.modal.type, 'confirm');
  assert.equal(ui.modal.text, 'sudo docker network rm abcdef123456');
  await ui.confirmOk();
  await settle();
  assert.deepEqual(p.called('Run').at(-2)?.[1] || p.called('Run').at(-1)[1], ['network', 'rm', 'abcdef123456']);
  // The dialog closes after it ran (it used to stay open, busy).
  assert.equal(ui.modal.type, '');
});

test('a failed confirmed command keeps its error in the dialog', async () => {
  const p = await page({ Run: (conn, args) => (args[0] === 'network' ? { stdout: '', stderr: 'Error: network shop-net has active endpoints', code: 1, cmd: '', ms: 1, hint: '' } : { stdout: '', stderr: '', code: 0, cmd: '', ms: 1, hint: '' }) });
  const { ui } = p;
  ui.confirmRun({ args: ['network', 'rm', 'shop-net'], mode: 'run', title: 'rm' }, true);
  await ui.confirmOk();
  assert.equal(ui.modal.type, 'confirm');
  assert.equal(ui.modal.busy, false);
  assert.match(ui.modal.error, /active endpoints/);
});

test('output windows collect output and end', async () => {
  const p = await page();
  const { ui } = p;
  await ui.exec({ args: ['pull', 'nginx'], mode: 'stream', title: 'Pull' });
  const task = ui.modal.task;
  p.emit('proc', { id: task.id, out: 'Pulling\n' });
  p.emit('proc', { id: task.id, err: 'warn\n' });
  assert.equal(task.out, 'Pulling\nwarn\n');
  assert.equal(ui.runningTasks.length, 1);
  p.emit('proc', { id: task.id, end: true, code: 0 });
  assert.equal(task.ended, true);
  assert.equal(ui.runningTasks.length, 0);
  assert.match(ui.taskStatus(task), /done/);
  // A failed one shows the hint.
  await ui.exec({ args: ['pull', 'nope'], mode: 'stream', title: 'Pull' });
  const t2 = ui.modal.task;
  p.emit('proc', { id: t2.id, end: true, code: 1, error: '', hint: 'Log in first' });
  assert.equal(t2.hint, 'Log in first');
  assert.match(ui.taskStatus(t2), /exit code 1/);
});

test('download: the save dialog chooses the file; cancelling runs nothing', async () => {
  let answer = '';
  const p = await page({ PickSaveFile: () => answer });
  const { ui } = p;
  const exp = ui.rowActionList.find((a) => a.id === 'export');
  const row = ui.rows.find((r) => r.name === 'backup');
  const before = p.called('Start').length;
  await ui.doAction(exp, [row]);
  assert.equal(p.called('Start').length, before);
  answer = '/tmp/backup.tar';
  await ui.doAction(exp, [row]);
  const [, args, opts] = p.called('Start').at(-1);
  assert.deepEqual(args, ['export', 'c3'.repeat(32)]);
  assert.equal(opts.outFile, '/tmp/backup.tar');
  assert.deepEqual(p.called('PickSaveFile').at(-1).slice(1, 2), ['backup.tar']);
});

test('console: strips docker and sudo, detects interactive commands', async () => {
  const p = await page();
  const { ui } = p;
  ui.consoleLine = 'sudo docker ps -a --filter "name=shop api"';
  assert.equal(ui.consolePreview, "sudo docker ps -a --filter 'name=shop api'");
  await ui.runConsole();
  let [, args, opts] = p.called('Start').at(-1);
  assert.deepEqual(args, ['ps', '-a', '--filter', 'name=shop api']);
  assert.ok(!opts.tty);
  ui.consoleLine = 'exec -it shop-api-1 sh';
  await ui.runConsole();
  [, args, opts] = p.called('Start').at(-1);
  assert.ok(opts.tty);
  ui.consoleLine = 'docker-compose -p shop ps';
  assert.deepEqual(plain(ui.consoleArgs()), ['compose', '-p', 'shop', 'ps']);
});

test('history events: last command, background hidden', async () => {
  const p = await page();
  const { ui } = p;
  p.emit('history', { conn: 'prod', entry: { id: 50, cmd: 'sudo docker ps', background: true, running: false, code: 0, ms: 3 } });
  p.emit('history', { conn: 'prod', entry: { id: 51, cmd: 'sudo docker restart x', background: false, running: true } });
  p.emit('history', { conn: 'other', entry: { id: 52, cmd: 'elsewhere', background: false } });
  assert.equal(ui.lastCmd.cmd, 'sudo docker restart x');
  p.emit('history', { conn: 'prod', entry: { id: 51, cmd: 'sudo docker restart x', background: false, running: false, code: 0, ms: 1200 } });
  assert.equal(ui.lastCmd.running, false);
  assert.deepEqual(plain(ui.historyRows.map((h) => h.id)), [51]);
  ui.showBackground = true;
  assert.deepEqual(plain(ui.historyRows.map((h) => h.id)), [51, 50]);
});

test('disconnect asks when commands run; idle close keeps the page', async () => {
  let running = 2;
  const p = await page({ Running: () => running });
  const { ui } = p;
  await ui.disconnect('prod');
  assert.equal(ui.modal.type, 'confirm');
  assert.match(ui.modal.text, /2 commands/);
  await ui.confirmOk();
  await settle();
  assert.equal(p.called('Disconnect').length, 1);
  assert.equal(ui.probe, null);
  assert.equal(ui.conn, 'prod');
  running = 0;
  await ui.connect();
  await settle();
  assert.ok(ui.probe);
  p.emit('conn:idle', 'prod');
  assert.equal(ui.probe, null);
  assert.match(ui.connectError, /idle/);
});

test('host keys: confirm, then connect again', async () => {
  let asked = 0;
  const p = await page({
    Connect: () => (asked++ === 0 ? { hostKey: { host: 'jump:22', keyType: 'ssh-ed25519', fingerprint: 'SHA256:x' } } : { probe: structuredClone(PROBE) }),
    TrustHostKey: () => {},
  });
  const { ui } = p;
  assert.equal(ui.modal.type, 'hostkey');
  assert.ok(ui.hostKeyPending);
  await ui.trustHostKey();
  await settle();
  assert.deepEqual(p.called('TrustHostKey')[0], ['prod', 'SHA256:x']);
  assert.ok(ui.probe);
});

test('pages that need Swarm or Buildx explain why', async () => {
  const p = await page();
  const { ui } = p;
  assert.match(ui.viewNeeds('services'), /swarm/i);
  ui.probe.info.Swarm = { LocalNodeState: 'active', ControlAvailable: false };
  assert.match(ui.viewNeeds('nodes'), /worker/);
  ui.probe.info.Swarm.ControlAvailable = true;
  assert.equal(ui.viewNeeds('nodes'), '');
  ui.probe.buildx = '';
  assert.match(ui.viewNeeds('build'), /Buildx/);
  // A list of a page that cannot be used is not loaded.
  const before = p.called('Run').length;
  ui.setView('build');
  await settle();
  assert.ok(!p.called('Run').slice(before).some((c) => c[1][0] === 'buildx'));
});

test('compose actions use the project as it was started', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('compose');
  await settle();
  const up = ui.rowActionList.find((a) => a.id === 'up');
  await ui.doAction(up, [ui.rows[0]]);
  ui.modal.values.services = ['api'];
  ui.modal.values.forceRecreate = true;
  assert.equal(ui.formPreview.text, 'sudo docker compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yaml up -d --force-recreate api');
  const down = ui.rowActionList.find((a) => a.id === 'down');
  await ui.doAction(down, [ui.rows[0]]);
  assert.equal(ui.modal.danger, true);
  assert.equal(ui.formPreview.text, 'sudo docker compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yaml down');
});

test('logs: lines with time and level, filter, bounded', async () => {
  const p = await page();
  const { ui } = p;
  const row = ui.rows.find((r) => r.name === 'shop-api-1');
  ui.openDetail(row, 'logs');
  await settle();
  const [, args] = p.called('Start').at(-1);
  assert.deepEqual(args, ['logs', '--tail', '500', '--timestamps', '-f', row.id]);
  const id = ui.logs.proc;
  p.emit('proc', { id, out: '2026-12-25T09:41:02.1Z INFO ok\n2026-12-25T09:41:03.1Z ERROR bad\npart' });
  p.emit('proc', { id, out: 'ial\n' });
  assert.deepEqual(plain(ui.logs.lines.map((l) => [l.text, l.level])), [['INFO ok', 'info'], ['ERROR bad', 'error'], ['partial', '']]);
  ui.logs.query = 'bad';
  assert.equal(ui.visibleLogs.length, 1);
  ui.closeDetail();
  assert.deepEqual(p.called('Stop').at(-1), [id]);
});

test('a file on standard input runs as a stream, also for quick forms', async () => {
  const p = await page();
  const { ui } = p;
  ui.openForm('secretCreate', { kind: 'secret' });
  Object.assign(ui.modal.values, { name: 'db-pass', source: 'file', file: '/home/me/pass.txt' });
  ui.modal.confirmed = true;
  await ui.submitForm();
  await settle();
  const [, args, opts] = p.called('Start').at(-1);
  assert.deepEqual(args, ['secret', 'create', 'db-pass', '-']);
  assert.equal(opts.inFile, '/home/me/pass.txt');
  // Pasted content goes through Run with stdin.
  ui.openForm('secretCreate', { kind: 'config' });
  Object.assign(ui.modal.values, { name: 'nginx.conf', source: 'paste', content: 'server {}' });
  await ui.submitForm();
  await settle();
  const [, a2, o2] = p.called('Run').at(-1) ? p.called('Run').filter((c) => c[1][0] === 'config').at(-1) : [];
  assert.deepEqual(a2, ['config', 'create', 'nginx.conf', '-']);
  assert.equal(o2.stdin, 'server {}');
});

test('build records need Buildx 0.20 (experimental before)', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('build');
  assert.deepEqual(plain(ui.subs.map((s) => s.k)), ['builders', 'history', 'cache']);
  ui.probe.buildx = '0.19.3';
  assert.deepEqual(plain(ui.subs.map((s) => s.k)), ['builders', 'cache']);
  ui.probe.buildx = '0.20.1';
  assert.deepEqual(plain(ui.subs.map((s) => s.k)), ['builders', 'history', 'cache']);
});

test('buildx ls of old and new Buildx', async () => {
  const p = await page();
  const parse = p.run('parseBuilders');
  // Buildx 0.10 (Docker 20.10): one space between header names, "default *", nodes indented.
  const old = 'NAME/NODE DRIVER/ENDPOINT STATUS  BUILDKIT PLATFORMS\nctx1                      error            \ndefault * docker                           \n  default default         running 20.10.24 linux/amd64, linux/386\n';
  assert.deepEqual(plain(parse(old)), [
    { id: 'ctx1', name: 'ctx1', current: false, driver: '', status: 'error', platforms: '' },
    { id: 'default', name: 'default', current: true, driver: 'docker', status: 'running', platforms: 'linux/amd64, linux/386' },
  ]);
  const cur = 'NAME/NODE     DRIVER/ENDPOINT   STATUS    BUILDKIT   PLATFORMS\ndefault*      docker                                 \n \\_ default    \\_ default       running   v0.35.2    linux/amd64 (+3), linux/386\nctx1                            error                \n';
  assert.deepEqual(plain(parse(cur)), [
    { id: 'default', name: 'default', current: true, driver: 'docker', status: 'running', platforms: 'linux/amd64 (+3), linux/386' },
    { id: 'ctx1', name: 'ctx1', current: false, driver: '', status: 'error', platforms: '' },
  ]);
});

test('Docker 29 lists dangling images only with -a', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('images');
  await settle();
  assert.deepEqual(p.called('Run').filter((c) => c[1][0] === 'images').at(-1)[1], ['images', '-a', '--no-trunc', '--format', '{{json .}}']);
  ui.probe.client = '28.5.2';
  await ui.refresh();
  await settle();
  assert.deepEqual(p.called('Run').filter((c) => c[1][0] === 'images').at(-1)[1], ['images', '--no-trunc', '--format', '{{json .}}']);
});

test('a select starts on its first option, as the browser shows it', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('compose');
  await settle();
  await ui.doAction(ui.rowActionList.find((a) => a.id === 'exec'), [ui.rows[0]]);
  assert.equal(ui.modal.values.service, 'api');
  assert.deepEqual(plain(ui.formMissing), []);
  assert.equal(ui.formPreview.text, 'sudo docker compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yaml exec api sh');
});

test('flags follow the versions on the server', async () => {
  const p = await page();
  const { ui } = p;
  const container = ui.rows.find((r) => r.name === 'backup');
  // Docker 29 replaced commit --pause with --no-pause.
  const commit = ui.rowActionList.find((a) => a.id === 'commit');
  await ui.doAction(commit, [container]);
  Object.assign(ui.modal.values, { ref: 'snap:1', noPause: true });
  assert.match(ui.formPreview.text, / commit --no-pause /);
  ui.probe.client = '28.5.2';
  await ui.doAction(commit, [container]);
  Object.assign(ui.modal.values, { ref: 'snap:1', noPause: true });
  assert.match(ui.formPreview.text, / commit --pause=false /);
  // Compose 5.7 replaced push --ignore-push-failures with --ignore-missing.
  ui.setView('compose');
  await settle();
  const push = ui.rowActionList.find((a) => a.id === 'push');
  await ui.doAction(push, [ui.rows[0]]);
  ui.modal.values.ignoreMissing = true;
  assert.match(ui.formPreview.text, / push --ignore-missing$/);
  ui.probe.compose = '5.6.0';
  await ui.doAction(push, [ui.rows[0]]);
  ui.modal.values.ignoreFailures = true;
  assert.match(ui.formPreview.text, / push --ignore-push-failures$/);
  // Commands that old Compose does not have are not offered.
  const more = () => plain(ui.actionsFor([ui.rows[0]], true).map((a) => a.id));
  ui.probe.compose = '5.8.1';
  for (const id of ['attach', 'cp', 'stats', 'events', 'volumes', 'commit', 'export', 'wait', 'publish', 'bridge']) assert.ok(more().includes(id), id);
  ui.probe.compose = '2.17.3';
  for (const id of ['attach', 'stats', 'volumes', 'commit', 'export', 'wait', 'publish', 'bridge', 'watch']) assert.ok(!more().includes(id), id);
  for (const id of ['cp', 'events']) assert.ok(more().includes(id), id);
  // stack config needs Docker 23 (API 1.42).
  ui.probe.info.Swarm = { LocalNodeState: 'active', ControlAvailable: true };
  ui.setView('stacks');
  assert.ok(ui.toolbarActions.some((a) => a.id === 'config'));
  ui.probe.api = '1.41';
  assert.ok(!ui.toolbarActions.some((a) => a.id === 'config'));
});

test('new compose commands', async () => {
  const p = await page();
  const { ui } = p;
  ui.setView('compose');
  await settle();
  const proj = ui.rows[0];
  const base = 'sudo docker compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yaml';
  await ui.doAction(ui.rowActionList.find((a) => a.id === 'cp'), [proj]);
  Object.assign(ui.modal.values, { containerPath: '/etc/nginx', serverPath: '/srv/backup/' });
  assert.equal(ui.formPreview.text, base + ' cp api:/etc/nginx /srv/backup/');
  ui.modal.values.direction = 'toService';
  ui.modal.values.service = 'db';
  assert.equal(ui.formPreview.text, base + ' cp /srv/backup/ db:/etc/nginx');
  await ui.doAction(ui.rowActionList.find((a) => a.id === 'export'), [proj]);
  assert.equal(ui.formPreview.text, base + ' export api  ' + ui.t('form.toFile'));
  assert.equal(ui.modal.form.mode, 'download');
  // Results without a form: stats is shown as text, events streams.
  await ui.doAction(ui.rowActionList.find((a) => a.id === 'stats'), [proj]);
  await settle();
  assert.ok(p.called('Run').some((c) => c[1].join(' ') === 'compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yaml stats --no-stream -a'));
  assert.equal(ui.modal.type, 'result');
  await ui.doAction(ui.rowActionList.find((a) => a.id === 'events'), [proj]);
  await settle();
  assert.deepEqual(p.called('Start').at(-1)[1].slice(-2), ['/srv/shop/compose.yaml', 'events']);
});

test('the more menu of a row opens at its button, upwards near the bottom', async () => {
  const p = await page();
  const { ui } = p;
  const row = ui.rows.find((r) => r.name === 'shop-api-1');
  const at = (top) => ({ currentTarget: { getBoundingClientRect: () => ({ top, bottom: top + 26, right: 1270 }) } });
  ui.openMenu('r1', row, at(143));
  assert.equal(ui.menu, 'r1');
  assert.match(ui.menuStyle, /^top:173px;bottom:auto;right:8px;max-height:\d+px$/);
  const ids = plain(ui.menuActions.map((a) => a.id));
  for (const id of ['kill', 'exec', 'rename', 'commit', 'export', 'port']) assert.ok(ids.includes(id), id);
  assert.equal(ids.at(-1), 'rm'); // destructive actions last
  // Clicking the button again closes it; near the bottom it opens upwards.
  ui.openMenu('r1', row, at(143));
  assert.equal(ui.menu, '');
  ui.openMenu('r1', row, at(700));
  assert.match(ui.menuStyle, /^top:auto;bottom:104px;/);
  // An item runs for the row and closes the menu.
  await ui.doAction(ui.menuActions.find((a) => a.id === 'rename'), [ui.menuRow]);
  assert.equal(ui.menu, '');
  assert.equal(ui.modal.formId, 'rename');
  assert.equal(ui.modal.ctx.id, row.id);
});

test('quick commands have no time limit; a slow one shows its time and can be stopped', async () => {
  const slow = deferred();
  const p = await page({ Run: (conn, args) => (args[0] === 'rmi' ? slow.promise : { stdout: '', stderr: '', code: 0, cmd: '', ms: 1, hint: '' }) });
  const { ui } = p;
  ui.setView('images');
  await settle();
  // Removing many images from the form: the form shows the time and a stop button.
  ui.openForm('rmImage', { ids: ['a:1', 'b:2'] });
  const submit = ui.submitForm(); // first click: shows the command once more
  await submit;
  const run = ui.submitForm();
  await settle();
  const [, args, opts] = p.called('Run').filter((c) => c[1][0] === 'rmi').at(-1);
  assert.deepEqual(args, ['rmi', 'a:1', 'b:2']);
  assert.equal(opts.timeout, -1);
  assert.ok(opts.id);
  assert.equal(ui.modal.running, null);
  await p.advance(2000);
  assert.equal(ui.modal.type, 'form');
  assert.equal(ui.modal.running.id, opts.id);
  await p.advance(3000);
  assert.equal(ui.modal.running.secs, 5);
  ui.stopRun(ui.modal);
  assert.deepEqual(p.called('StopRun').at(-1), [opts.id]);
  slow.resolve({ stdout: '', stderr: 'stopped', code: -1, cmd: '', ms: 1, hint: '' });
  await run;
  await settle();
  assert.equal(ui.modal.running, null);
  assert.equal(ui.modal.error, 'stopped');
});

test('a slow quick command without a dialog gets a small window that closes at the end', async () => {
  const slow = deferred();
  const p = await page({ Run: (conn, args) => (args[0] === 'start' ? slow.promise : ok(args[0] === 'ps' ? PS : '')) });
  const { ui } = p;
  const row = ui.rows.find((r) => r.name === 'backup');
  const done = ui.doAction(ui.rowActionList.find((a) => a.id === 'start'), [row]);
  await settle();
  await p.advance(2000);
  assert.equal(ui.modal.type, 'running');
  assert.equal(ui.modal.text, 'sudo docker start ' + row.id);
  slow.resolve({ stdout: row.id, stderr: '', code: 0, cmd: '', ms: 1, hint: '' });
  await done;
  assert.equal(ui.modal.type, '');
  assert.ok(ui.toasts.some((x) => x.kind === 'ok'));
});

test('WSL connections are offered on Windows only', async () => {
  const p = await page();
  const { ui } = p;
  ui.clientOS = 'darwin';
  ui.modal = { conn: { form: { type: 'ssh' } } };
  assert.deepEqual(plain(ui.connTypes), ['ssh', 'local']);
  ui.modal.conn.form.type = 'wsl'; // an existing WSL entry stays editable
  assert.deepEqual(plain(ui.connTypes), ['ssh', 'local', 'wsl']);
  ui.clientOS = 'windows';
  ui.modal.conn.form.type = 'ssh';
  assert.deepEqual(plain(ui.connTypes), ['ssh', 'local', 'wsl']);
});

test('the page list and the connection list can be dragged wider', async () => {
  const p = await page();
  const { ui } = p;
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../frontend/index.html'), 'utf8');
  assert.match(html, /class="nav-pane"[\s\S]*startDrag\('nav', \$event\)/);
  const wide = ui.cols.length;
  ui.startDrag('nav', { button: 0, clientX: 400, clientY: 300 });
  assert.equal(ui.drag, 'nav');
  p.fire('mousemove', { buttons: 1, clientX: 460, clientY: 300 });
  assert.equal(ui.navWidth, 232);
  p.fire('mousemove', { buttons: 1, clientX: 2000, clientY: 300 });
  assert.equal(ui.navWidth, 320); // the widest it goes
  p.fire('mouseup', {});
  assert.equal(ui.drag, null);
  assert.equal(p.storage['dm-nav-w'], '320');
  assert.equal(p.listening('mousemove'), 0);
  assert.ok(ui.cols.length <= wide); // the list is narrower now
  ui.resetWidth('nav');
  assert.equal(ui.navWidth, 0);
  assert.equal(p.storage['dm-nav-w'], '');
  // A button released outside the window ends the drag at the next move.
  ui.startDrag('side', { button: 0, clientX: 228, clientY: 300 });
  p.fire('mousemove', { buttons: 1, clientX: 100, clientY: 300 });
  assert.equal(ui.sideWidth, 180); // the narrowest it goes
  p.fire('mousemove', { buttons: 0, clientX: 300, clientY: 300 });
  assert.equal(ui.drag, null);
  assert.equal(ui.sideWidth, 180);
  assert.equal(p.listening('mousemove'), 0);
  ui.startDrag('nav', { button: 2, clientX: 0, clientY: 0 }); // only the left button drags
  assert.equal(ui.drag, null);
  // The list keeps 560 px: dragging stops there, and a narrower window takes
  // the page list and then the connection list back to their defaults.
  ui.winW = 1200; ui.sideWidth = 380; ui.navWidth = 0;
  ui.startDrag('nav', { button: 0, clientX: 552, clientY: 300 });
  p.fire('mousemove', { buttons: 1, clientX: 900, clientY: 300 });
  p.fire('mouseup', {});
  assert.equal(ui.navWidth, 1200 - 560 - 380);
  assert.deepEqual(plain(ui.paneWidths), { side: 380, nav: 260 });
  ui.navWidth = 320;
  ui.winW = 1160; // 100 too wide: the page list gives it
  assert.deepEqual(plain(ui.paneWidths), { side: 380, nav: 220 });
  ui.winW = 1100; // 160: the page list down to its default, then the connection list
  assert.deepEqual(plain(ui.paneWidths), { side: 368, nav: 172 });
  ui.winW = 960; // the smallest window: both at their defaults
  assert.deepEqual(plain(ui.paneWidths), { side: 228, nav: 172 });
  ui.sideCollapsed = true; // without the connection list there is room again
  assert.deepEqual(plain(ui.paneWidths), { side: 0, nav: 320 });
  ui.sideCollapsed = false; ui.winW = 1280; ui.navWidth = 0; ui.sideWidth = 0;
  assert.deepEqual(plain(ui.paneWidths), { side: 228, nav: 172 });
});

test('the stop icon is a filled square in a circle, not a bare box', async () => {
  const p = await page();
  const svg = p.run("icon('stop', 15)");
  assert.match(svg, /fill="currentColor"/);
  assert.match(svg, /a9 9 0/); // the circle
});

test('a list head that does not fit drops the auto refresh, then the labels, then wraps', async () => {
  const p = await page();
  const { ui } = p;
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../frontend/index.html'), 'utf8');
  assert.match(html, /class="list-head" x-init="\$nextTick\(\(\) => fitHead\(\$el\)\)"/);
  // A fake head with 16 px padding: its last button ends at 916 px, 300 px
  // less with each step; content running into the padding does not fit.
  const classes = new Set();
  let observed = 0;
  p.context.ResizeObserver = class { constructor(fn) { this.fn = fn; } observe() { observed++; } };
  p.context.MutationObserver = class { constructor(fn) { this.fn = fn; } observe() { observed++; } };
  const child = (right) => ({ getBoundingClientRect: () => ({ right: right() }) });
  const el = {
    clientWidth: 0, css: { paddingRight: '16px' },
    getBoundingClientRect: () => ({ right: el.clientWidth }),
    children: [child(() => 100), child(() => 916 - 300 * classes.size)],
    classList: { add: (c) => classes.add(c), remove: (...cs) => cs.forEach((c) => classes.delete(c)) },
  };
  el.clientWidth = 932; ui.fitHead(el);
  assert.deepEqual([...classes], []);
  assert.equal(observed, 2);
  el.clientWidth = 931; ui.fitHead(el); // 1 px into the padding
  assert.deepEqual([...classes], ['snug']);
  el.clientWidth = 700; ui.fitHead(el);
  assert.deepEqual([...classes], ['snug']);
  el.clientWidth = 400; ui.fitHead(el);
  assert.deepEqual([...classes], ['snug', 'compact']);
  el.clientWidth = 100; ui.fitHead(el);
  assert.deepEqual([...classes], ['snug', 'compact', 'wrap']);
  el.clientWidth = 10; ui.fitHead(el); // nothing more to try
  assert.deepEqual([...classes], ['snug', 'compact', 'wrap']);
});

test('every list keeps room for its main column, also at the narrowest', async () => {
  const p = await page();
  const { ui } = p;
  const VIEWS = p.run('VIEWS');
  // Fixed columns: the check box (34 px) and the row buttons (112 px).
  const px = (w, width) => (!w ? 0 : w.endsWith('%') ? (parseFloat(w) / 100) * width : parseFloat(w));
  for (const [view, def] of Object.entries(VIEWS)) {
    for (const s of def.sub?.length ? def.sub.map((x) => x.k) : ['']) {
      ui.view = view; ui.sub = s;
      for (const width of [560, 620, 680, 700, 760, 800, 820, 860, 900, 960, 1000, 1200]) {
        ui.winW = width + ui.paneWidths.side + ui.paneWidths.nav;
        const cols = ui.cols;
        const flex = cols.filter((c) => !c.w);
        const used = 146 + cols.reduce((n, c) => n + px(c.w, width), 0);
        const left = width - used;
        if (flex.length) assert.ok(left / flex.length >= 120, `${view}/${s} at ${width}px: ${Math.round(left)} px for ${flex.map((c) => c.k)}`);
        else assert.ok(left >= 0, `${view}/${s} at ${width}px: ${Math.round(-left)} px too wide`);
      }
    }
  }
});
