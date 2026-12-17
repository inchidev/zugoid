// Real Docker/Compose installation and cold restore of the prebuilt Server.
// Run only on an ephemeral amd64 Linux host. Pass a saved runtime archive to test Docker installation.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'
import { buildVpsRelease } from './build-vps-release.mjs'
import { writeReleaseManifest } from './release-artifacts.mjs'

if ((process.env.GITHUB_ACTIONS !== 'true' && process.env.ZUGOID_VPS_TEST_EPHEMERAL !== 'true') || process.platform !== 'linux' || process.arch !== 'x64' || process.getuid() !== 0) throw new Error('This fixture requires an ephemeral root amd64 Linux host')
if (existsSync('/usr/local/bin/zugoid')) throw new Error('Do not replace an existing installer CLI')
const root = resolve(import.meta.dirname, '..'), fixture = mkdtempSync(join(tmpdir(), 'zugoid-vps-live-'))
const directory = join(fixture, 'release'), bin = join(fixture, 'bin'), target = join(fixture, 'instance'), restored = join(fixture, 'restored')
const version = JSON.parse(readFileSync(resolve(root, 'package.json'))).version
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
mkdirSync(bin); mkdirSync(directory)
const runtime = join(fixture, 'runtime.tar')
const prebuiltRuntime = process.env.ZUGOID_VPS_TEST_RUNTIME
const origin = 'http://127.0.0.1:38090'
const env = { ...process.env, PATH: bin + ':' + process.env.PATH, ZUGOID_DIR: target, ZUGOID_BACKUP_DIR: join(fixture, 'backups'), ZUGOID_DOMAIN: '127.0.0.1', ZUGOID_ADMIN_USERNAME: 'owner', ZUGOID_CHANNEL: 'prerelease', ZUGOID_NO_TLS: 'true', ZUGOID_HTTP_PORT: '38090', ZUGOID_HTTPS_PORT: '38443', ZUGOID_SKIP_DOCKER_INSTALL: prebuiltRuntime ? 'false' : 'true' }
const docker = args => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
async function run(script, args = [], overrides = {}) {
  // Keep the event loop running during Server restarts so Undici observes closed
  // keepalive connections instead of reusing a stale socket after cold restore.
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, ...args], { env: { ...env, ...overrides }, timeout: 900000, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code !== 0) reject(new Error(`Installer failed (${code ?? signal}):\n${stderr}\n${stdout.replace(/claim=[^\s]+/g, 'claim=REDACTED')}`))
      else resolve(stdout)
    })
  })
}
let cookie = '', socket
async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(origin + path, { method, headers: { Origin: origin, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  for (const value of response.headers.getSetCookie()) if (value.includes('session_token=')) cookie = value.split(';')[0]
  assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`)
  return response
}
function dotenv(path) { return Object.fromEntries(readFileSync(path, 'utf8').trim().split('\n').map(line => { const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1).replace(/^'|'$/g, '')] })) }
function cleanup(path) {
  if (!existsSync(join(path, '.env'))) return
  const config = dotenv(join(path, '.env'))
  // Delete only this randomly generated fixture's project. Never shared backups.
  if (!/^zugoid-vps-[a-f0-9]{12}$/.test(config.ZUGOID_PROJECT)) throw new Error('Invalid fixture project')
  docker(['compose', '--project-name', config.ZUGOID_PROJECT, '--env-file', join(path, '.env'), '-f', join(path, 'zugoid-compose.yml'), '-f', join(path, 'compose.vps.yml'), 'down', '--volumes'])
}
try {
  if (!prebuiltRuntime) {
    docker(['tag', 'zugoid-vps:test', `zugoid-vps:${version}`])
    const livekitImage = readFileSync(join(root, 'self-host/livekit-image.txt'), 'utf8').trim()
    docker(['pull', '--platform', 'linux/amd64', livekitImage])
    docker(['tag', livekitImage, `zugoid-vps-livekit:${version}`])
    docker(['save', '-o', runtime, `zugoid-vps:${version}`, `zugoid-vps-livekit:${version}`])
    execFileSync('gzip', ['-1', runtime])
  }
  await buildVpsRelease({ root, directory, runtime: prebuiltRuntime ?? runtime + '.gz', version, commit })
  for (const file of ['zugoid-deployment.json', 'zugoid-cloudflare-manifest.json', 'zugoid-docs.tgz', 'zugoid-worker.mjs', 'zugoid-assets.json', `zugoid-deployment-core-${version}.tgz`]) writeFileSync(join(directory, file), 'fixture')
  await writeReleaseManifest(directory, { version, commit, releasePr: 1 })
  const realCurl = execFileSync('which', ['curl'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env node
import { copyFileSync } from 'node:fs'; import { spawnSync } from 'node:child_process';
const args=process.argv.slice(2), url=args.find(a=>a.startsWith('https://github.com/inchidev/zugoid/releases/download/'));
if(args.some(a=>a.startsWith('https://zugoid.com/api/servers/') && a.endsWith('/coverage'))){console.log('{"covered":true}');}
else if(url){copyFileSync(${JSON.stringify(directory)}+'/'+url.split('/').at(-1),args[args.indexOf('-o')+1]);}
else{const r=spawnSync(${JSON.stringify(realCurl)},args,{stdio:'inherit'});process.exit(r.status??1);}
`, { mode: 0o755 })
  const installer = join(directory, 'install.sh')
  await run(installer)
  assert.match(await run(join(target, 'zugoid'), ['doctor']), /Doctor passed/)
  const firstEnv = readFileSync(join(target, '.env'), 'utf8'), config = dotenv(join(target, '.env'))
  assert.equal(config.ZUGOID_RUNTIME, 'workerd')
  const container = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${config.ZUGOID_PROJECT}`, '--filter', 'label=com.docker.compose.service=zugoid']).trim()
  assert.match(docker(['exec', container, 'workerd', '--version']), /workerd \d{4}-\d{2}-\d{2}/i)
  assert.equal((await fetch(origin + '/.zugoid/migrate', { method: 'POST' })).status, 404)
  const unauthenticatedHost = await fetch(origin + '/api/host/update', { method: 'POST' })
  assert.equal(unauthenticatedHost.status, 403)
  const hostPoll = await fetch(origin + '/api/host/update', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.ZUGOID_HOST_TOKEN}` },
    body: JSON.stringify({ action: 'poll' }),
  })
  assert.equal(hostPoll.status, 200)
  assert.equal((await hostPoll.json()).job, null)
  const discovery = await (await api('/.well-known/zugoid')).json()
  const setupPage = await api('/setup')
  assert.match(setupPage.headers.get('content-type'), /text\/html/)
  const clientAsset = (await setupPage.text()).match(/["'](\/_nuxt\/[^"']+\.js)["']/)?.[1]
  assert.ok(clientAsset, 'Setup HTML must load the built Client')
  await api(clientAsset)
  console.log('PASS: clean install, workerd, D1 migrations, Caddy and setup page')
  const password = randomBytes(24).toString('hex')
  await api('/api/setup/owner', { method: 'POST', body: { token: config.SETUP_TOKEN, username: 'owner', name: 'VPS acceptance owner', password } })
  const server = await (await api('/api/server')).json()
  const media = await (await api(`/api/servers/${server.server.id}/livekit`)).json()
  assert.equal(media.livekit.url, `${origin.replace('http:', 'ws:')}/livekit`)
  assert.equal(media.livekit.source, 'deployment')
  assert.ok(!JSON.stringify(media).includes(config.LIVEKIT_API_SECRET))
  // The bundled SFU accepts the keys and exposes its API through the same origin as the Client.
  const jwt = [
    { alg: 'HS256', typ: 'JWT' },
    { iss: config.LIVEKIT_API_KEY, exp: Math.floor(Date.now() / 1000) + 60, video: { roomList: true } },
  ].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  const signature = createHmac('sha256', config.LIVEKIT_API_SECRET).update(jwt).digest('base64url')
  const rooms = await fetch(origin + '/livekit/twirp/livekit.RoomService/ListRooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}.${signature}`, 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(rooms.status, 200)
  console.log('PASS: bundled LiveKit, managed credentials and authenticated RoomService through Caddy')
  const channels = await (await api(`/api/servers/${server.server.id}/channels`)).json()
  const general = channels.channels.find(channel => channel.name === 'general')
  const ticket = await (await api('/api/auth/ws-token', { method: 'POST', body: {} })).json()
  socket = new WebSocket(origin.replace('http:', 'ws:') + `/ws/channel/${general.id}`)
  const events = []
  socket.addEventListener('message', event => events.push(JSON.parse(event.data)))
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.send(JSON.stringify({ t: 'auth', token: ticket.token }))
  async function until(check) { for (let attempt = 0; attempt < 100; attempt++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 100)) } throw new Error('WebSocket acceptance timed out') }
  await until(() => events.some(event => event.t === 'hello'))
  const message = await (await api(`/api/channels/${general.id}/messages`, { method: 'POST', body: { content: 'VPS cold restore acceptance' } })).json()
  await until(() => events.some(event => event.t === 'message'))
  socket.close(); socket = undefined
  const form = new FormData(); form.append('file', new File(['private VPS backup file'], 'backup.txt', { type: 'text/plain' }))
  const upload = await fetch(origin + `/api/channels/${general.id}/attachments`, { method: 'POST', headers: { Origin: origin, Cookie: cookie }, body: form })
  assert.equal(upload.status, 200, await upload.clone().text())
  const attachment = (await upload.json()).attachment
  assert.ok(!(await run(installer)).includes('claim='))
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), firstEnv)
  // Confirm cold startup also repairs ownership after manual volume restoration.
  await run(join(target, 'zugoid'), ['stop'])
  assert.match(config.ZUGOID_PROJECT, /^zugoid-vps-[a-f0-9]{12}$/)
  docker(['run', '--rm', '--network', 'none', '--mount', `type=volume,src=${config.ZUGOID_PROJECT}_workerd-data,dst=/data`, 'alpine:3.24', 'chown', '-R', '0:0', '/data'])
  await run(join(target, 'zugoid'), ['start'])
  assert.match(await run(join(target, 'zugoid'), ['doctor']), /Doctor passed/)
  await run(join(target, 'zugoid'), ['backup'])
  console.log('PASS: Owner claim, WebSocket, private file, reinstall, restart and backup')
  const backup = readdirSync(env.ZUGOID_BACKUP_DIR).find(name => name.endsWith('.tar.gz'))
  await run(join(target, 'zugoid'), ['uninstall', '--yes', '--purge', '--no-backup'])
  assert.ok(existsSync(join(env.ZUGOID_BACKUP_DIR, backup)))
  await run(join(target, 'zugoid'), ['restore', join(env.ZUGOID_BACKUP_DIR, backup)], { ZUGOID_DIR: restored })
  assert.match(await run(join(restored, 'zugoid'), ['doctor'], { ZUGOID_DIR: restored }), /Doctor passed/)
  assert.equal((await (await api('/.well-known/zugoid')).json()).id, discovery.id)
  assert.ok((await (await api(`/api/channels/${general.id}/messages`)).json()).messages.some(item => item.id === message.message.id))
  assert.equal(await (await api('/api/files/' + attachment.id)).text(), 'private VPS backup file')
  assert.equal((await api('/api/me')).status, 200)
  cookie = ''
  await api('/api/auth/login', { method: 'POST', body: { login: 'owner', password } })
  await api('/api/me')
  console.log('PASS: purge preserves backup, cold restore preserves UUID and session, owner can log in again, message and private file recovered')
} finally {
  socket?.close()
  try { cleanup(existsSync(join(restored, '.env')) ? restored : target) } finally {
    rmSync(fixture, { recursive: true, force: true })
    rmSync('/usr/local/bin/zugoid', { force: true })
  }
}
