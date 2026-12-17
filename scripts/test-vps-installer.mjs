// Transaction tests of the real release script with a simulated local Docker
// boundary. No VM, real daemon, apt install or public ACME proof is implied.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildVpsRelease } from './build-vps-release.mjs'
import { sha256, writeReleaseManifest } from './release-artifacts.mjs'

if (process.platform !== 'linux' || process.getuid() !== 0) throw new Error('Run in an isolated root Linux container; see docs/vps-installer.md')
if (existsSync('/usr/local/bin/zugoid')) throw new Error('Use a disposable container without an installed zugoid CLI')
const root = resolve(import.meta.dirname, '..')
const fixture = mkdtempSync(join(tmpdir(), 'zugoid-installer-test-'))
const bin = join(fixture, 'bin'), releases = join(fixture, 'releases'), state = join(fixture, 'state'), target = join(fixture, 'instance')
for (const path of [bin, releases, state]) mkdirSync(path)
const first = '9.0.0-alpha.1', next = '9.0.0-alpha.2', broken = '9.0.0-alpha.3'
const versions = [first, next, broken]
for (const [index, version] of versions.entries()) {
  const directory = join(releases, version)
  const runtime = join(fixture, `runtime-${version}`)
  writeFileSync(runtime, `runtime fixture ${version}`)
  await buildVpsRelease({ root, directory, runtime, version, commit: String(index + 1).repeat(40) })
  // Supply the existing release contract's other assets; only the VPS payload is executed.
  for (const file of ['zugoid-deployment.json', 'zugoid-cloudflare-manifest.json', 'zugoid-docs.tgz', 'zugoid-worker.mjs', 'zugoid-assets.json', `zugoid-deployment-core-${version}.tgz`]) writeFileSync(join(directory, file), 'fixture')
  const manifest = await writeReleaseManifest(directory, { version, commit: String(index + 1).repeat(40), releasePr: index + 1 })
  if (version === broken) {
    manifest.updateStorage.core = 'f'.repeat(64)
    const bytes = JSON.stringify(manifest)
    writeFileSync(join(directory, 'zugoid-release.json'), bytes)
    const sums = join(directory, 'SHA256SUMS')
    writeFileSync(sums, readFileSync(sums, 'utf8').replace(/^[a-f0-9]{64} {2}zugoid-release[.]json$/m, sha256(bytes) + '  zugoid-release.json'))
  }
}
const mock = String.raw`#!/usr/bin/env node
import { readFileSync as read, writeFileSync as write, mkdirSync as mkdir, existsSync as exists, rmSync as rm, readdirSync as ls, appendFileSync as append } from 'node:fs'
import { join, basename } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
const fixture = 'FIXTURE_PATH', state = join(fixture, 'state');
const args = process.argv.slice(2), tool = basename(process.argv[1]);
const get = (name, fallback = '') => exists(join(state, name)) ? read(join(state, name), 'utf8') : fallback;
const save = (name, value) => write(join(state, name), value);
const envFile = path => Object.fromEntries(read(path, 'utf8').trim().split('\n').map(line => { const at = line.indexOf('='); return [line.slice(0,at), line.slice(at+1).replace(/^'|'$/g, '')] }));
const die = (text) => { process.stderr.write(text + '\n'); process.exit(1); };
if (tool === 'uname') { process.stdout.write(args[0] === '-s' ? 'Linux\n' : (process.env.ZUGOID_TEST_ARCH || 'x86_64') + '\n'); process.exit(); }
if (tool === 'ss') { if (get('media-port-busy') && args.at(-1) === 'sport = :7882') console.log('occupied'); process.exit(); }
if (tool === 'curl') {
  const url = args.find(x => x.startsWith('https://') || x.startsWith('http://'));
  const out = args[args.indexOf('-o') + 1];
  let bytes;
  if (url.includes('/releases/download/')) {
    const [, version, name] = /\/v([^/]+)\/([^/]+)$/.exec(url);
    try { bytes = read(join(fixture, 'releases', version, name)); } catch { die('fixture asset missing'); }
  } else if (url.endsWith('/.well-known/zugoid')) {
    if (get('doctor-curl-code')) process.exit(Number(get('doctor-curl-code')));
    if (!get('running')) die('Server is stopped');
    const env = envFile(get('envpath'));
    const data = JSON.parse(read(join(state, env.ZUGOID_PROJECT + '_workerd-data', 'd1', 'server.json')));
    const aliases = (env.ZUGOID_ORIGINS || '').split(',').map(value => value.trim()).filter(value => value && value !== env.PUBLIC_ORIGIN);
    bytes = Buffer.from(JSON.stringify({ product: 'zugoid', kind: 'server', id: get('doctor-wrong-id') || data.id, origin: env.PUBLIC_ORIGIN, aliases, version: env.ZUGOID_VERSION, ready: data.claimed }));
  } else if (url.endsWith('/livekit/')) {
    if (!get('running') || envFile(get('envpath')).ZUGOID_MANAGED_LIVEKIT !== 'true') die('LiveKit is stopped');
    bytes = Buffer.from(get('livekit-body', 'OK'));
  } else die('Unexpected network request: ' + url);
  if (out === '-') process.stdout.write(bytes);
  else write(out, bytes);
  process.exit();
}
if (tool !== 'docker') die('Unexpected tool');
// Force the production script to select the local system socket, even with a hostile context.
if (args.shift() !== '--host' || args.shift() !== 'unix:///var/run/docker.sock') die('Docker must be local');
append(join(state, 'calls'), JSON.stringify(args) + '\n');
const cmd = args.shift();
if (cmd === 'version') { if (get('doctor-daemon-fail')) die('private Docker error'); console.log('28.0.0'); process.exit(); }
if (cmd === 'load' || cmd === 'pull') { save('mutated', 'yes'); process.exit(); }
if (cmd === 'image') { if (args.includes('--format')) console.log('linux/amd64'); process.exit(); }
if (cmd === 'ps' && args.includes('-aq')) process.exit();
if (cmd === 'volume') {
  const action = args.shift();
  const name = action === 'inspect' ? args[0] : args.at(-1);
  const path = join(state, name);
  if (action === 'inspect') {
    if (!exists(path)) process.exit(1);
    if (args.includes('--format')) console.log(get(name + (args.at(-1).includes('com.zugoid.restore') ? '.restore' : '.owner')));
  } else if (action === 'create') {
    mkdir(path, { recursive: true })
    save(name + '.owner', args[args.indexOf('--label') + 1].split('=')[1])
    save(name + '.restore', args.find(arg => arg.startsWith('com.zugoid.restore='))?.split('=')[1] || '')
    console.log(name)
  }
  else if (action === 'rm') { rm(path, { recursive: true }); rm(path + '.owner'); }
  else die('Unexpected volume operation');
  process.exit();
}
if (cmd === 'compose') {
  if (args[0] === 'version') { console.log('2.40.0'); process.exit(); }
  const project = args[args.indexOf('--project-name') + 1];
  const envpath = args[args.indexOf('--env-file') + 1];
  const env = envFile(envpath), action = args[args.lastIndexOf('-f') + 2];
  if (action === 'up' || action === 'start') {
    for (const key of ['workerd-data','caddy-data','caddy-config']) {
      mkdir(join(state, project + '_' + key), { recursive: true }); save(project + '_' + key + '.owner', project);
    }
    const file = join(state, project + '_workerd-data', 'd1', 'server.json');
    mkdir(join(state, project + '_workerd-data', 'd1'), { recursive: true });
    write(join(state, project + '_workerd-data', '.zugoid-version'), env.ZUGOID_VERSION);
    if (!exists(file)) write(file, JSON.stringify({ id: env.SERVER_ID, claimed: false, messages: [] }));
    if (env.ZUGOID_VERSION === '9.0.0-alpha.3') {
      write(file, JSON.stringify({ id: randomUUID(), claimed: false, messages: ['FAILED MIGRATION'] }));
      die('Forced failure after persistent data mutation');
    }
    save('envpath', envpath); save('running', 'yes');
  } else if (action === 'stop' || action === 'down') {
    if (action === 'stop' && get('late-write')) {
      const file = join(state, project + '_workerd-data', 'd1', 'server.json');
      const db = JSON.parse(read(file));
      db.messages.push(get('late-write')); write(file, JSON.stringify(db));
      write(join(state, project + '_workerd-data', 'file.txt'), get('late-write'));
      save('late-write', '');
    }
    save('running', '');
  }
  else if (action === 'config') { if (get('doctor-config-fail')) die('PRIVATE_CONFIG_SECRET'); }
  else if (action === 'exec') { if (get('doctor-health-fail') || !get('running')) die('PRIVATE_HEALTH_SECRET'); }
  else if (action === 'ps') {
    const services = ['zugoid', 'gateway', ...(env.COMPOSE_PROFILES === 'livekit' ? ['livekit'] : [])];
    if (args.includes('--format')) for (const Service of services) console.log(JSON.stringify({ Service, State: get('running') ? 'running' : 'exited', Health: Service === 'zugoid' ? (get('doctor-health-fail') ? 'unhealthy' : 'healthy') : '' }));
  } else die('Unexpected Compose action ' + action);
  process.exit();
}
if (cmd === 'run') {
  if (args.some(arg => arg.startsWith('restic/restic:'))) {
    const { cpSync } = await import('node:fs');
    const mounted = dst => /src=([^,]+)/.exec(args.find(arg => arg.includes(',dst=/' + dst)))[1];
    const repo = mounted('repository');
    const action = args[args.indexOf('/password') + 1];
    if (action === 'init') write(join(repo, 'config'), 'initialized');
    else if (action === 'backup') {
      if (get('fail-next-backup')) { save('fail-next-backup', ''); die('Forced snapshot failure'); }
      const id = randomUUID().replaceAll('-', '').repeat(2);
      const tag = args[args.indexOf('--tag') + 1];
      save(id, tag);
      cpSync(mounted('config'), join(repo, id), { recursive: true });
      if (tag === 'zugoid') {
        save('full-snapshot', id)
        const project = envFile(join(repo, id, '.env')).ZUGOID_PROJECT
        for (const key of ['workerd-data', 'caddy-data', 'caddy-config'])
          cpSync(join(state, project + '_' + key), join(repo, id + '-' + key), { recursive: true })
      }
      console.log(JSON.stringify({ message_type: 'summary', snapshot_id: id }));
    } else if (action === 'restore') {
      const [id, key] = args[args.indexOf('restore')+1].split(':/')
      if (key === 'config') cpSync(join(repo,id), mounted('target'), { recursive: true })
      else {
        if (!args.includes('--verify')) die('Missing volume verification')
        if (key === 'caddy-data' && get('interrupt-restore')) { save('interrupt-restore', ''); die('Interrupted volume restore') }
        cpSync(join(repo, id + '-' + key), join(state, mounted('target')), { recursive: true })
      }
    } else if (action === 'snapshots') {
      const id = args.at(-1);
      if (args.includes('--json')) console.log(JSON.stringify([{ id, tags: [get(id)] }]));
    } else if (action === 'check') {
      if (get('fail-check')) die('Forced repository check failure');
    } else die('Unexpected restic command');
    process.exit();
  }
  const mount = args[args.indexOf('--mount') + 1];
  const name = /src=([^,]+)/.exec(mount)[1], path = join(state, name);
  if (!exists(path)) die('Missing volume');
  if (args.includes('cat') && args.includes('/live/.zugoid-version')) {
    process.stdout.write(read(join(path, '.zugoid-version'))); process.exit();
  }
  if (args.includes('rm') && args.includes('/live/.zugoid-snapshot')) process.exit();
  if (args.includes('python')) {
    if (args.at(-1) === 'guard') {
      if (!get('running')) die('Rollback guard must be prepared online');
      const file = join(path, 'd1', 'server.json');
      const { createInterface } = await import('node:readline');
      let saved;
      console.log('ready');
      for await (const action of createInterface({ input: process.stdin })) {
        if (action === 'pin' && !get('running')) { saved = read(file); console.log('pinned'); }
        else if (action === 'commit') { console.log('released'); break; }
        else if (action === 'rollback' && !get('running')) { write(file, saved); console.log('restored'); break; }
        else die('Unexpected guard action ' + action);
      }
      process.exit();
    }
    if (!get('running') && !get('purging')) die('Backup must run online');
    if (args.at(-1) === 'core') process.exit();
    const gateway = /src=([^,]+)/.exec(args.find(arg => arg.endsWith(',dst=/gateway')))[1];
    for (const key of ['caddy-data','caddy-config']) mkdir(join(gateway,key));
    process.exit();
  }
  if (args.includes('rollback')) {
    execFileSync('sh', ['-ec', args[args.indexOf('-ec') + 1], 'rollback', path, args.at(-1)], { stdio: 'inherit' });
    process.exit();
  }
  if (args.includes('sh')) { if (ls(path).length) process.exit(1); process.exit(); }
  const extracting = args.includes('-xf');
  if (!extracting && get('fail-next-backup')) { save('fail-next-backup', ''); die('Forced archive failure'); }
  if (extracting) execFileSync('tar', ['-C', path, '-xf', '-'], { stdio: ['inherit', 'inherit', 'inherit'] });
  else execFileSync('tar', ['-C', path, '-cf', '-', ...args.slice(args.indexOf('-cf') + 2)], { stdio: ['ignore', 'inherit', 'inherit'] });
  process.exit();
}
die('Unexpected Docker command: ' + cmd);
`
writeFileSync(join(bin, 'mock.mjs'), mock.replace('FIXTURE_PATH', fixture), { mode: 0o755 })
// Node preserves process.argv[1] for executable scripts invoked through symlinks.
const { symlinkSync } = await import('node:fs')
for (const tool of ['docker', 'curl', 'uname', 'ss']) symlinkSync('mock.mjs', join(bin, tool))
const env = { ...process.env, PATH: bin + ':' + process.env.PATH, ZUGOID_TEST_FIXTURE: fixture, ZUGOID_DIR: target, ZUGOID_BACKUP_DIR: join(fixture, 'backups'), ZUGOID_DOMAIN: 'server.example.com', ZUGOID_LIVEKIT_IP: '192.0.2.10', ZUGOID_ADMIN_USERNAME: 'owner', ZUGOID_CHANNEL: 'prerelease', ZUGOID_SKIP_DOCKER_INSTALL: 'true', DOCKER_CONTEXT: 'must-not-use-remote', DOCKER_HOST: 'ssh://must-not-use-remote' }
function run(script, args = [], overrides = {}, success = true) {
  const result = spawnSync('bash', [script, ...args], { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 30000 })
  if (result.error || (success && result.status !== 0) || (!success && result.status === 0)) throw new Error(`Installer test failed: ${args.join(' ')}\n${result.error || ''}\n${result.stderr}\n${result.stdout.replace(/claim=[^\s]+/g, 'claim=REDACTED')}`)
  return result
}
const script = join(releases, first, 'install.sh')
try {
  run(script, [], { ZUGOID_TEST_ARCH: 'aarch64' }, false)
  assert.equal(existsSync(target), false)
  run(script, [], { ZUGOID_CHANNEL: 'stable' }, false)
  assert.equal(existsSync(target), false)
  const runtime = join(releases, first, 'zugoid-runtime-linux-amd64.tar.gz'), original = readFileSync(runtime)
  writeFileSync(runtime, 'tampered')
  run(script, [], {}, false)
  assert.equal(existsSync(target), false)
  assert.equal(existsSync(join(state, 'mutated')), false, 'tamper must abort before Docker load or installation files')
  writeFileSync(runtime, original)
  const sums = join(releases, first, 'SHA256SUMS'), originalSums = readFileSync(sums)
  writeFileSync(sums, originalSums.toString().replace(/^[a-f0-9]{64}/, '0'.repeat(64)))
  run(script, [], {}, false)
  assert.equal(existsSync(target), false)
  writeFileSync(sums, originalSums)
  // The installer's docker() wrapper must not hide a missing Docker binary.
  rmSync(join(bin, 'docker'))
  try {
    if (spawnSync('bash', ['-c', 'type -P docker'], { env }).status !== 0) {
      assert.match(run(script, [], {}, false).stderr, /Docker is missing/)
      assert.equal(existsSync(target), false)
    }
  } finally { symlinkSync('mock.mjs', join(bin, 'docker')) }
  writeFileSync(join(state, 'media-port-busy'), 'yes')
  assert.match(run(script, [], {}, false).stderr, /LiveKit requires free ports/)
  assert.equal(existsSync(target), false)
  rmSync(join(state, 'media-port-busy'))
  run(script)
  const secrets = readFileSync(join(target, '.env'), 'utf8')
  assert.match(secrets, /^ZUGOID_RUNTIME='workerd'$/m)
  assert.match(secrets, /^COMPOSE_PROFILES='livekit'$/m)
  assert.match(secrets, /^LIVEKIT_API_KEY='API[0-9a-f]{24}'$/m)
  assert.match(secrets, /^LIVEKIT_API_SECRET='[0-9a-f]{64}'$/m)
  writeFileSync(join(target, '.env'), secrets.replace(/^ZUGOID_RUNTIME=.*\n/m, ''))
  assert.match(run(script, [], {}, false).stderr, /original celld VPS installer/)
  writeFileSync(join(target, '.env'), secrets)
  const project = /ZUGOID_PROJECT='([^']+)'/.exec(secrets)[1]
  const live = join(state, project + '_workerd-data', 'd1', 'server.json'), file = join(state, project + '_workerd-data', 'file.txt')
  const server = JSON.parse(readFileSync(live))
  writeFileSync(live, JSON.stringify({ ...server, claimed: true, messages: ['preserved message'] }))
  writeFileSync(file, 'preserved private file')
  const rerun = run(script)
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), secrets)
  assert.ok(!rerun.stdout.includes('claim='), 'claimed Servers never print a setup token')
  const cli = join(target, 'zugoid')
  // Doctor observes the managed installation, never changes it or leaks secrets.
  const callsBeforeDoctor = readFileSync(join(state, 'calls'), 'utf8').length
  const healthyDoctor = run(cli, ['doctor'])
  assert.match(healthyDoctor.stdout, /Doctor passed/)
  assert.match(healthyDoctor.stdout, /database and migrations/)
  assert.match(healthyDoctor.stdout, /LiveKit signaling/)
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), secrets)
  const doctorCalls = readFileSync(join(state, 'calls'), 'utf8').slice(callsBeforeDoctor).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(doctorCalls.every(args => args[0] === 'version' || (args[0] === 'compose' && ['config', 'ps', 'exec'].includes(args[args.lastIndexOf('-f') + 2]))), 'doctor must only inspect or run the readiness probe')
  for (const [flag, value, expected] of [
    ['doctor-config-fail', 'yes', /Compose configuration is invalid/],
    ['doctor-daemon-fail', 'yes', /Local Docker daemon is unavailable/],
    ['doctor-health-fail', 'yes', /Server readiness failed/],
    ['livekit-body', '<html>unexpected app shell</html>', /LiveKit signaling did not answer/],
    ['doctor-wrong-id', '00000000-0000-4000-8000-000000000099', /discovery does not match/],
    ['doctor-curl-code', '6', /DNS lookup failed/],
    ['doctor-curl-code', '60', /TLS verification failed/],
  ]) {
    writeFileSync(join(state, flag), value)
    const result = run(cli, ['doctor'], {}, false)
    assert.match(result.stdout, expected)
    for (const key of ['AUTH_SECRET', 'SETUP_TOKEN', 'ZUGOID_HOST_TOKEN']) {
      const secret = new RegExp(`^${key}='([^']+)'`, 'm').exec(secrets)[1]
      assert.ok(!(result.stdout + result.stderr).includes(secret))
    }
    assert.ok(!(result.stdout + result.stderr).includes('PRIVATE_'))
    rmSync(join(state, flag))
  }
  run(cli, ['doctor', '--repair'], {}, false)
  run(cli, ['doctor'], { ZUGOID_DIR: join(fixture, 'missing') }, false)
  assert.equal(existsSync(join(fixture, 'missing')), false)
  const beforeBackup = readFileSync(join(state, 'calls'), 'utf8').length
  writeFileSync(join(state, 'fail-next-backup'), 'yes')
  run(cli, ['backup'], {}, false)
  assert.equal(readFileSync(join(state, 'running'), 'utf8'), 'yes', 'an interrupted backup must leave the Server running')
  assert.equal(JSON.parse(readFileSync(live)).id, server.id)
  run(cli, ['backup'])
  const backupCalls = readFileSync(join(state, 'calls'), 'utf8').slice(beforeBackup)
  assert.doesNotMatch(backupCalls, /"(stop|start|up|down|pause|restart)"/)
  assert.match(backupCalls, /[.]zugoid-snapshot\/workerd-data/)
  const backup = readdirSync(env.ZUGOID_BACKUP_DIR).find(name => name.endsWith('.tar.gz'))
  const beforeUpdates = readFileSync(join(state, 'calls'), 'utf8').length
  writeFileSync(join(state, 'fail-next-backup'), 'yes')
  assert.match(run(cli, ['upgrade', next], {}, false).stderr, /Incremental backup failed/)
  writeFileSync(join(state, 'fail-check'), 'yes')
  assert.match(run(cli, ['upgrade', next], { ZUGOID_FULL_UPDATE_BACKUP: 'true' }, false).stderr, /Forced repository check failure/)
  rmSync(join(state, 'fail-check'))
  assert.equal(readFileSync(join(state, 'running'), 'utf8'), 'yes')
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), secrets)
  assert.ok(!existsSync(join(env.ZUGOID_BACKUP_DIR, 'checkpoints')))
  assert.doesNotMatch(readFileSync(join(state, 'calls'), 'utf8').slice(beforeBackup), /"stop"/)
  const upgrade = run(cli, ['upgrade', next])
  assert.ok(!existsSync(join(target, '.zugoid-switch', 'hold')))
  const partial = /Snapshot [(]code[)]: ([a-f0-9]{64})/.exec(upgrade.stdout)?.[1]
  assert.ok(partial)
  assert.match(run(cli, ['restore-snapshot', partial], { ZUGOID_DIR: join(fixture, 'partial-restore') }, false).stderr, /requires a complete Zugoid snapshot/)
  assert.match(run(cli, ['restore', partial], { ZUGOID_DIR: join(fixture, 'partial-restore') }, false).stderr, /requires a complete Zugoid snapshot/)
  assert.ok(!existsSync(join(fixture, 'partial-restore')))
  assert.equal(JSON.parse(readFileSync(live)).id, server.id)
  assert.equal(readFileSync(file, 'utf8'), 'preserved private file')
  const upgradedEnv = readFileSync(join(target, '.env'), 'utf8')
  assert.ok(upgradedEnv.includes(next))
  for (const key of ['AUTH_SECRET', 'SETUP_TOKEN', 'ZUGOID_HOST_TOKEN', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) assert.equal(new RegExp(`^${key}=.*$`, 'm').exec(upgradedEnv)[0], new RegExp(`^${key}=.*$`, 'm').exec(secrets)[0])
  // One UUID: .env carries the permanent identity across upgrades.
  const serverId = new RegExp(`^SERVER_ID='([0-9a-f-]{36})'$`, 'm').exec(secrets)[1]
  assert.match(serverId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(new RegExp(`^SERVER_ID=.*$`, 'm').exec(upgradedEnv)[0], new RegExp(`^SERVER_ID=.*$`, 'm').exec(secrets)[0])
  run(cli, ['upgrade', first], {}, false)
  writeFileSync(join(state, 'late-write'), 'during core backup')
  const failure = run(cli, ['upgrade', broken], {}, false)
  assert.equal(JSON.parse(readFileSync(live)).messages.at(-1), 'during core backup')
  assert.equal(readFileSync(file, 'utf8'), 'during core backup')
  assert.ok(!existsSync(join(target, '.zugoid-switch', 'hold')))
  assert.match(failure.stdout, /Snapshot [(]core[)]/)
  assert.match(failure.stderr, /Recovered /)
  assert.equal(readFileSync(join(state, project + '_workerd-data', '.zugoid-version'), 'utf8'), next)
  assert.ok(existsSync(join(env.ZUGOID_BACKUP_DIR, backup)))
  const legacy = join(target, 'zugoid-release.json')
  const previous = JSON.parse(readFileSync(legacy))
  delete previous.updateStorage
  writeFileSync(legacy, JSON.stringify(previous))
  writeFileSync(join(state, 'late-write'), 'during full backup')
  const fallback = run(cli, ['upgrade', broken], {}, false)
  assert.match(fallback.stdout, /Snapshot [(]full[)]/)
  const updateCalls = readFileSync(join(state, 'calls'), 'utf8').slice(beforeUpdates)
  assert.doesNotMatch(updateCalls, /"tar"/)
  assert.equal(updateCalls.match(/"init"/g)?.length, 1, 'all upgrade scopes share one repository')
  assert.deepEqual(readdirSync(env.ZUGOID_BACKUP_DIR).filter(name => name.endsWith('.tar.gz')), [backup])
  assert.match(fallback.stderr, /Recovered /)
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), upgradedEnv, 'rollback must restore exact old env')
  assert.deepEqual(JSON.parse(readFileSync(live)), { ...server, claimed: true, messages: ['preserved message', 'during core backup', 'during full backup'] })
  assert.equal(readFileSync(file, 'utf8'), 'during full backup')
  // Domain changes keep every address on the same Server and preserve the primary.
  run(cli, ['domain', 'add', 'alt.example.com'])
  let domainEnv = readFileSync(join(target, '.env'), 'utf8')
  assert.match(domainEnv, /^ZUGOID_ORIGINS='https:\/\/server\.example\.com,https:\/\/alt\.example\.com'$/m)
  assert.match(domainEnv, /^ZUGOID_SITE_ADDRESS='server\.example\.com,alt\.example\.com'$/m)
  assert.match(domainEnv, /^PUBLIC_ORIGIN='https:\/\/server\.example\.com'$/m)
  run(cli, ['domain', 'primary', 'alt.example.com'])
  domainEnv = readFileSync(join(target, '.env'), 'utf8')
  assert.match(domainEnv, /^PUBLIC_ORIGIN='https:\/\/alt\.example\.com'$/m)
  assert.match(domainEnv, /^ZUGOID_ORIGINS='https:\/\/alt\.example\.com,https:\/\/server\.example\.com'$/m)
  assert.match(domainEnv, /^ZUGOID_SITE_ADDRESS='alt\.example\.com,server\.example\.com'$/m)
  run(cli, ['domain', 'remove', 'server.example.com'])
  domainEnv = readFileSync(join(target, '.env'), 'utf8')
  assert.match(domainEnv, /^ZUGOID_ORIGINS='https:\/\/alt\.example\.com'$/m)
  assert.match(domainEnv, /^ZUGOID_SITE_ADDRESS='alt\.example\.com'$/m)
  run(cli, ['domain', 'remove', 'alt.example.com'], {}, false)
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), domainEnv, 'the primary cannot be removed')
  run(cli, ['uninstall', '--yes', '--no-backup'])
  assert.ok(existsSync(live), 'default uninstall keeps live volumes')
  assert.match(run(cli, ['doctor'], {}, false).stdout, /missing, stopped or unhealthy/)
  // Foreign project protection must fail before purge/backup.
  writeFileSync(join(state, project + '_workerd-data.owner'), 'foreign-project')
  run(cli, ['uninstall', '--yes', '--purge', '--no-backup'], {}, false)
  assert.ok(existsSync(live))
  writeFileSync(join(state, project + '_workerd-data.owner'), project)
  run(cli, ['start'])
  const beforePurge = readFileSync(join(state, 'calls'), 'utf8').length
  writeFileSync(join(state, 'purging'), 'yes')
  run(cli, ['uninstall', '--yes', '--purge'])
  const purgeCalls = readFileSync(join(state, 'calls'), 'utf8').slice(beforePurge)
  assert.match(purgeCalls, /"stop".*"backup".*"check".*"--read-data".*"down"/s)
  assert.doesNotMatch(purgeCalls, /"tar"/)
  assert.doesNotMatch(purgeCalls, /"(start|up)"/)
  assert.equal(existsSync(live), false)
  assert.ok(existsSync(join(env.ZUGOID_BACKUP_DIR, backup)), 'purge must preserve backups')
  const complete = readFileSync(join(state, 'full-snapshot'), 'utf8')
  const dest = { ZUGOID_DIR: join(fixture, 'direct-recovery'), ZUGOID_LIVEKIT_IP: '192.0.2.11' }
  const offset = readFileSync(join(state, 'calls'), 'utf8').length
  writeFileSync(join(state, 'interrupt-restore'), 'yes')
  assert.match(run(cli, ['restore', complete], dest, false).stderr, /Interrupted volume restore/)
  assert.ok(!existsSync(join(dest.ZUGOID_DIR, '.env')))
  assert.match(run(cli, ['start'], dest, false).stderr, /incomplete/)
  assert.match(run(cli, ['restore', complete], dest).stdout, /Resuming/)
  assert.doesNotMatch(readFileSync(join(state, 'calls'), 'utf8').slice(offset), /"tar"/)
  assert.equal(JSON.parse(readFileSync(live)).id, server.id)
  assert.ok(!existsSync(join(dest.ZUGOID_DIR, '.zugoid-restore')))
  run(cli, ['restore', complete], dest, false)
  run(cli, ['uninstall', '--yes', '--purge', '--no-backup'], dest)
  // Restore into another directory on this simulated fresh host, same identity.
  const restored = join(fixture, 'restored')
  run(cli, ['restore', join(env.ZUGOID_BACKUP_DIR, backup)], { ZUGOID_DIR: restored, ZUGOID_LIVEKIT_IP: '192.0.2.11' })
  assert.match(readFileSync(join(restored, '.env'), 'utf8'), /^ZUGOID_LIVEKIT_IP='192\.0\.2\.11'$/m)
  assert.deepEqual(JSON.parse(readFileSync(live)), { ...server, claimed: true, messages: ['preserved message'] })
  assert.equal(readFileSync(file, 'utf8'), 'preserved private file')
  run(join(restored, 'zugoid'), ['restore', join(env.ZUGOID_BACKUP_DIR, backup)], { ZUGOID_DIR: restored }, false)
  // Parser regression: truncated downloads define functions but execute nothing.
  const truncated = join(fixture, 'truncated.sh')
  writeFileSync(truncated, readFileSync(script, 'utf8').replace(/main "\$@"\n$/, ''))
  run(truncated, [], { ZUGOID_DIR: join(fixture, 'must-not-exist') })
  assert.equal(existsSync(join(fixture, 'must-not-exist')), false)
  console.log('PASS: pinned downloads/tamper, channels/architecture, rerun/secrets, backup/restore/UUID/files, upgrade/downgrade/data rollback, precise uninstall, truncated script, local Docker boundary')
} finally {
  rmSync(fixture, { recursive: true, force: true })
  rmSync('/usr/local/bin/zugoid', { force: true })
}
