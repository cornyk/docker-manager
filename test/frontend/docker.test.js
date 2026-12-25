// Pure helpers of frontend/docker.js, with outputs of real docker versions.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../../frontend/docker.js');

test('splitCommand and quoteArg round-trip like a shell', () => {
  assert.deepEqual(d.splitCommand(`run -e 'A=b c' "x\\"y" a\\ b  -- sh -c 'echo $HOME'`), ['run', '-e', 'A=b c', 'x"y', 'a b', '--', 'sh', '-c', 'echo $HOME']);
  assert.deepEqual(d.splitCommand('  '), []);
  assert.deepEqual(d.splitCommand("''"), ['']);
  assert.throws(() => d.splitCommand("echo 'open"));
  assert.throws(() => d.splitCommand('echo "open'));
  for (const w of ['plain', 'with space', "it's", '', '$HOME', '中文', 'a\nb', '*']) {
    assert.deepEqual(d.splitCommand(d.quoteArg(w)), [w], w);
  }
  assert.equal(d.quoteArg('alpine:3.24.4'), 'alpine:3.24.4');
  assert.equal(d.quoteArg("it's"), `'it'\\''s'`);
});

test('maskArgs hides passwords and secret environment values', () => {
  assert.deepEqual(d.maskArgs(['login', '-u', 'me', '-p', 'hunter2', 'reg']), ['login', '-u', 'me', '-p', d.MASKED || '••••••', 'reg']);
  assert.deepEqual(d.maskArgs(['login', '--password=hunter2']), ['login', '--password=••••••']);
  // -p is a port of run and the project of compose.
  assert.deepEqual(d.maskArgs(['run', '-p', '8080:80', 'img']), ['run', '-p', '8080:80', 'img']);
  assert.deepEqual(d.maskArgs(['compose', '-p', 'shop', 'ps']), ['compose', '-p', 'shop', 'ps']);
  assert.deepEqual(d.maskArgs(['run', '-e', 'DB_PASSWORD=x', '-e', 'TZ=UTC', '--env=API_TOKEN=y', '--build-arg', 'NPM_AUTH=z', 'img']),
    ['run', '-e', 'DB_PASSWORD=••••••', '-e', 'TZ=UTC', '--env=API_TOKEN=••••••', '--build-arg', 'NPM_AUTH=••••••', 'img']);
  // After "--" the arguments belong to the container's command.
  assert.deepEqual(d.maskArgs(['run', 'img', '--', 'app', '-p', '80']), ['run', 'img', '--', 'app', '-p', '80']);
});

test('commandLine shows sudo and a standalone docker-compose', () => {
  assert.equal(d.commandLine(['ps', '-a'], { sudo: true }), 'sudo docker ps -a');
  assert.equal(d.commandLine(['compose', '-p', 'shop', 'up', '-d'], { compose: 'docker-compose' }), 'docker-compose -p shop up -d');
  assert.equal(d.commandLine(['run', '--name', 'a b', 'img']), "docker run --name 'a b' img");
});

test('parseJSON reads object lines, arrays (old compose) and skips warnings', () => {
  const out = 'WARNING: something\n{"a":1}\n\n{"a":2}\n[{"a":3},{"a":4}]\nnot json {\n';
  assert.deepEqual(d.parseJSON(out).map((r) => r.a), [1, 2, 3, 4]);
  assert.deepEqual(d.parseJSON(''), []);
  assert.deepEqual(d.parseInspect('[{"Id":"x"}]\n'), [{ Id: 'x' }]);
  assert.deepEqual(d.parseInspect('garbage'), []);
});

test('parseLabels keeps commas inside values (compose config_files)', () => {
  const l = d.parseLabels('com.docker.compose.project=shop,com.docker.compose.project.config_files=/srv/a.yml,/srv/b.yml,com.docker.compose.service=api,traefik.rule=Host(`a`,`b`)');
  assert.equal(l['com.docker.compose.project.config_files'], '/srv/a.yml,/srv/b.yml');
  assert.equal(l['com.docker.compose.service'], 'api');
  assert.equal(l['traefik.rule'], 'Host(`a`,`b`)');
  assert.deepEqual(d.parseLabels(''), {});
});

test('sizes and percentages', () => {
  assert.equal(d.parseSize('8.43MB'), 8.43e6);
  assert.equal(d.parseSize('556KiB'), 556 * 1024);
  assert.equal(d.parseSize('0B'), 0);
  assert.ok(Number.isNaN(d.parseSize('N/A')));
  assert.equal(d.fmtBytes(270e9), '270 GB');
  assert.equal(d.fmtBytes(999), '999 B');
  assert.equal(d.fmtBytes(1234567), '1.23 MB');
  assert.equal(d.fmtBytes(NaN), '—');
  assert.equal(d.parsePercent('12.5%'), 12.5);
});

test('statsFrames splits the screen-clearing stream of docker stats', () => {
  const a = '\x1b[2J\x1b[H{"ID":"aaa","CPUPerc":"1%"}\n{"ID":"bbb","CPUPerc":"2%"}\n\x1b[2J\x1b[H{"ID":"aaa","CPU';
  const { rows, rest } = d.statsFrames(a);
  assert.deepEqual(rows.map((r) => r.ID), ['aaa', 'bbb']);
  const next = d.statsFrames(rest + 'Perc":"3%"}\n');
  assert.equal(next.rows[0].CPUPerc, '3%');
});

test('parseColumns reads docker top', () => {
  const out = 'UID                 PID                 PPID                C                   STIME               TTY                 TIME                CMD\nroot                2015                1990                0                   04:05               ?                   00:00:00            sleep 300 --flag\n';
  const { header, rows } = d.parseColumns(out);
  assert.deepEqual(header, ['UID', 'PID', 'PPID', 'C', 'STIME', 'TTY', 'TIME', 'CMD']);
  assert.deepEqual(rows[0], ['root', '2015', '1990', '0', '04:05', '?', '00:00:00', 'sleep 300 --flag']);
});

test('parsePorts drops the IPv6 duplicates', () => {
  assert.deepEqual(d.parsePorts('0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, :::8443->443/tcp, 9000/tcp'), ['8080->80/tcp', '8443->443/tcp', '9000/tcp']);
  assert.deepEqual(d.parsePorts(''), []);
});

test('parseLs reads BusyBox and GNU ls -lAn', () => {
  const busybox = 'total 8\ndrwxr-xr-x    2 0        0             4096 Nov  5 09:19 bin\nlrwxrwxrwx    1 0        0               12 Nov  5 09:19 sbin -> /usr/sbin\n-rw-r--r--    1 1000     1000           123 Dec 25 06:06 my file.txt\ncrw-rw-rw-    1 0        0           1,   3 Dec 25 06:06 null\n';
  const e = d.parseLs(busybox);
  assert.deepEqual(e.map((x) => [x.name, x.type]), [['bin', 'dir'], ['my file.txt', 'file'], ['null', 'other'], ['sbin', 'link']]);
  assert.equal(e.find((x) => x.name === 'sbin').target, '/usr/sbin');
  assert.equal(e.find((x) => x.name === 'my file.txt').size, 123);
  const gnu = 'total 4\n-rw-r--r-- 1 0 0 5 Dec 25  2025 old.log\ndrwxr-xr-x. 2 0 0 6 Jan  1 10:00 conf.d\n';
  assert.deepEqual(d.parseLs(gnu).map((x) => x.name), ['conf.d', 'old.log']);
  assert.equal(d.joinPath('/', 'etc'), '/etc');
  assert.equal(d.joinPath('/etc/nginx', '..'), '/etc');
  assert.equal(d.joinPath('/etc', '..'), '/');
});

test('container states and exit codes', () => {
  assert.equal(d.containerState({ State: 'running' }), 'running');
  assert.equal(d.containerState({ Status: 'Up 3 hours (Paused)' }), 'paused');
  assert.equal(d.containerState({ Status: 'Exited (1) 2 minutes ago' }), 'exited');
  assert.equal(d.containerState({ Status: 'Created' }), 'created');
  assert.equal(d.exitCode('Exited (137) 5 hours ago'), 137);
  assert.equal(d.exitCode('Up 2 days'), null);
});

test('composeInfo and composeBase rebuild how a project was started', () => {
  const ci = d.composeInfo(d.parseLabels('com.docker.compose.project=shop,com.docker.compose.project.config_files=/srv/shop/compose.yaml,/srv/shop/prod.yaml,com.docker.compose.project.working_dir=/srv/shop,com.docker.compose.project.environment_file=/srv/shop/.env,com.docker.compose.service=api,com.docker.compose.oneoff=False'));
  assert.deepEqual(d.composeBase(ci), ['compose', '-p', 'shop', '--project-directory', '/srv/shop', '-f', '/srv/shop/compose.yaml', '-f', '/srv/shop/prod.yaml', '--env-file', '/srv/shop/.env']);
  const stdin = d.composeInfo({ 'com.docker.compose.project': 'p', 'com.docker.compose.project.config_files': '-' });
  assert.equal(stdin.stdin, true);
  assert.deepEqual(stdin.files, []);
  assert.equal(d.composeInfo({}), null);
});

test('normalizeComposePs reads both formats', () => {
  // Compose 2.17 (Docker 20.10): one array.
  const old = '[{"ID":"29c1","Name":"proj-web-1","Image":"alpine:3.24.4","Command":"sleep 300","Project":"proj","Service":"web","Created":1798171562,"State":"running","Status":"Up 1 second","Health":"","ExitCode":0,"Publishers":[{"URL":"0.0.0.0","TargetPort":80,"PublishedPort":8081,"Protocol":"tcp"},{"URL":"::","TargetPort":80,"PublishedPort":8081,"Protocol":"tcp"},{"URL":"","TargetPort":443,"PublishedPort":0,"Protocol":"tcp"}]}]';
  // Compose 2.21+: one object per line.
  const neu = '{"ID":"adcf","Name":"proj-web-1","Image":"alpine:3.24.4","Service":"web","State":"running","Status":"Up 5 seconds","Ports":"0.0.0.0:8081->80/tcp, [::]:8081->80/tcp"}\n';
  for (const out of [old, neu]) {
    const [r] = d.normalizeComposePs(out);
    assert.equal(r.name, 'proj-web-1');
    assert.equal(r.service, 'web');
    assert.equal(r.state, 'running');
    assert.deepEqual(r.ports, ['8081->80/tcp']);
  }
});

test('versions, replicas, stacks', () => {
  assert.ok(d.versionAtLeast('24.0.9', '24'));
  assert.ok(d.versionAtLeast('v2.40.3', '2.24'));
  assert.ok(!d.versionAtLeast('2.17.3', '2.22'));
  assert.ok(d.versionAtLeast('5.8.1', '2.34'));
  assert.ok(!d.versionAtLeast('', '1'));
  assert.deepEqual(d.replicas('2/3 (max 1 per node)'), { running: 2, desired: 3 });
  assert.equal(d.replicas(''), null);
  assert.equal(d.stackOf({ 'com.docker.stack.namespace': 'portal' }), 'portal');
});

test('logs: timestamps, levels, matches', () => {
  assert.deepEqual(d.splitLogTime('2026-12-25T09:41:02.123456789Z GET / 200'), { time: '2026-12-25T09:41:02.123456789Z', text: 'GET / 200' });
  assert.deepEqual(d.splitLogTime('no time'), { time: '', text: 'no time' });
  // docker compose logs --timestamps puts the service first.
  assert.deepEqual(d.splitLogTime('echo-1  | 2026-12-25T08:49:15.752610988Z ERROR boom'), { time: '2026-12-25T08:49:15.752610988Z', text: 'echo-1  | ERROR boom' });
  // docker service logs --timestamps puts the time first.
  assert.deepEqual(d.splitLogTime('2026-12-25T08:49:06.700949460Z lg.1.qyaqk4r985h9@c2a5c6dc57fb    | svc-hi'), { time: '2026-12-25T08:49:06.700949460Z', text: 'lg.1.qyaqk4r985h9@c2a5c6dc57fb    | svc-hi' });
  assert.equal(d.logLevel('2026 ERROR upstream'), 'error');
  assert.equal(d.logLevel('level=warn msg=x'), 'warn');
  assert.equal(d.logLevel('{"level":"info"}'), 'info');
  assert.equal(d.logLevel('plain'), '');
  assert.equal(d.markMatches('a<b>timeout TIMEOUT', 'timeout'), 'a&lt;b&gt;<mark>timeout</mark> <mark>TIMEOUT</mark>');
  assert.equal(d.markMatches('<x>', ''), '&lt;x&gt;');
  assert.equal(d.stripAnsi('\x1b[31mred\x1b[0m'), 'red');
  assert.ok(Number.isFinite(d.parseDockerTime('2026-12-25 04:05:41 +0000 UTC')));
});
