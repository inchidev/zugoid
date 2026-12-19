import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs, parseEnv } from 'node:util'
import { createProxyServer } from 'httpxy'
import { buildWorkerd } from './build-workerd.mjs'

const root = realpathSync(resolve(import.meta.dirname, '..'))
const directory = resolve(root, process.env.ZUGOID_DEV_DIR || '.deployment/dev')
const { values } = parseArgs({ args: process.argv.slice(2).filter(arg => arg !== '--'), options: {
  port: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} })
if (values.help) {
  console.log('Usage: pnpm dev [--port PORT]\nStarts the Client and a standalone workerd Server. Local state: .deployment/dev/')
  process.exit(0)
}
const host = '127.0.0.1'
const localOrigin = port => `http://${host}:${port}`
const envFile = resolve(directory, '.env')
const lockFile = resolve(directory, 'dev.lock.sqlite')
const marker = resolve(directory, 'backend/.build.json')
const migrationToken = randomBytes(32).toString('hex')
const children = new Set()
const sockets = new Set()
const abort = new AbortController()
let closing, runtime, gateway, runtimeBuilds, lock, backendReady = false

function readJson(path) { return JSON.parse(readFileSync(path, 'utf8')) }
function listen(server, port) {
  server.listen(port, host)
  return once(server, 'listening').then(() => server.address().port)
}
async function freePort() {
  const probe = createServer()
  const port = await listen(probe, 0)
  await new Promise(resolve => probe.close(resolve))
  return port
}
function claimLock() {
  // Keep the lock on an open connection so process exit also releases it.
  lock = new DatabaseSync(lockFile)
  try { lock.exec('BEGIN IMMEDIATE') }
  catch (error) {
    if (error.errcode !== 5) throw error
    throw new Error('This worktree already has a running pnpm dev.', { cause: error })
  }
}
function spawnChild(executable, args, env, required = false) {
  const child = spawn(executable, args, { cwd: root, env, stdio: 'inherit', detached: true })
  const job = { child, done: new Promise(resolve => {
    child.once('error', resolve)
    child.once('exit', (code, signal) => resolve(new Error(`${executable} exited (${code ?? signal}).`)))
  }) }
  children.add(job)
  void job.done.then(error => {
    children.delete(job)
    if (required && !abort.signal.aborted) { console.error(error.message); void shutdown(1) }
  })
  return job
}
async function stopChild(job) {
  if (!job || !children.has(job)) return
  const { child, done } = job
  if (child.pid) {
    try { process.kill(-child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
    const force = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch { /* The child exited. */ }
    }, 10000)
    await done
    clearTimeout(force)
  } else await done
}
function shutdown(code = 0) {
  if (closing) return closing
  process.exitCode = code
  abort.abort()
  gateway?.close()
  for (const socket of sockets) socket.destroy()
  closing = Promise.all([...children].map(stopChild)).finally(() => {
    if (runtimeBuilds) rmSync(runtimeBuilds, { recursive: true, force: true })
    lock?.close()
  })
  return closing
}
async function waitFor(check, label, timeout = 240000, job) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (job && !children.has(job)) throw await job.done
    if (await check()) return
    await delay(200, undefined, { signal: abort.signal })
  }
  throw new Error(`Timed out waiting for ${label}.`)
}
async function probe(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok } catch { return false }
}
function createGateway(frontend, backend) {
  const proxy = createProxyServer()
  proxy.on('error', (_error, _request, destination) => {
    if (destination?.writeHead) {
      if (!destination.headersSent) destination.writeHead(502)
      destination.end()
    } else destination?.destroy()
  })
  const backendPath = /^\/(?:api(?:\/|$)|ws\/|portal\/|\.well-known\/|\.zugoid\/|mcp(?:\/|$)|widget\/|telegram\/)/u
  const pathname = request => request.url.split('?')[0]
  const target = request => backendPath.test(pathname(request)) ? (backendReady ? backend : null) : frontend
  // Each Nuxt frame subscribes to the same dev overlay. Leave HTTP/1
  // connections available for the Desktop's windows, saves and reloads.
  let overlays = 0
  const server = createServer((request, response) => {
    if (pathname(request) === '/__nuxt_dev__/error/events') {
      if (overlays >= 2) { response.writeHead(204).end(); return }
      overlays++
      response.once('close', () => { overlays-- })
    }
    if (pathname(request) === '/.zugoid/migrate') { response.writeHead(404).end(); return }
    const origin = target(request)
    if (!origin) { response.writeHead(503).end('Local Server is starting.'); return }
    delete request.headers['cf-connecting-ip']
    delete request.headers['x-forwarded-for']
    if (origin === frontend) response.setHeader('Content-Security-Policy', "frame-ancestors 'self'")
    void proxy.web(request, response, { target: origin }).catch(() => {
      if (!response.headersSent) response.writeHead(502)
      response.end()
    })
  })
  server.on('upgrade', (request, socket, head) => {
    const origin = target(request)
    if (!origin) { socket.destroy(); return }
    void proxy.ws(request, socket, { target: origin }, head).catch(() => socket.destroy())
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return server
}
const serve = async (configPath, backend) => {
  abort.signal.throwIfAborted()
  runtime = spawnChild(resolve(root, 'node_modules/workerd/bin', process.platform === 'win32' ? 'workerd.exe' : 'workerd'), [
    'serve', '--experimental', configPath, '--data-dir', resolve(directory, 'state'), '--socket-addr', `http=${new URL(backend).host}`,
  ], process.env)
  try {
    await waitFor(async () => {
      try { return (await fetch(`${backend}/.zugoid/migrate`, { signal: AbortSignal.timeout(1500) })).status === 404 } catch { return false }
    }, 'workerd to listen', 15000, runtime)
    const migrated = await fetch(`${backend}/.zugoid/migrate`, {
      method: 'POST', headers: { Authorization: `Bearer ${migrationToken}` }, signal: AbortSignal.timeout(30000),
    })
    if (!migrated.ok) throw new Error(`Local D1 migration returned HTTP ${migrated.status}.`)
    await waitFor(() => probe(`${backend}/api/setup/health`), 'local Server health', 15000, runtime)
    backendReady = true
  } catch (error) { await stopChild(runtime); throw error }
}
async function compile(snapshot, config) {
  const output = resolve(directory, 'backend', snapshot)
  const buildDirectory = resolve(runtimeBuilds, snapshot)
  mkdirSync(buildDirectory)
  const configPath = resolve(buildDirectory, 'wrangler.json')
  await buildWorkerd(output, configPath, config)
  return configPath
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void shutdown() })
try {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  claimLock()
  runtimeBuilds = mkdtempSync(resolve(directory, 'runtime-'))
  let saved = true
  let settings
  try { settings = parseEnv(readFileSync(envFile, 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    saved = false
    settings = {
      ZUGOID_DEV_PORT: values.port ?? '3000', AUTH_SECRET: randomBytes(32).toString('hex'),
      SETUP_TOKEN: randomBytes(32).toString('hex'), ADMIN_USERNAME: 'owner', APP_NAME: 'Zugoid Local',
    }
  }
  const port = Number(values.port ?? settings.ZUGOID_DEV_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a port between 1024 and 65535.')
  if (saved && values.port && port !== Number(settings.ZUGOID_DEV_PORT)) throw new Error(`Change ZUGOID_DEV_PORT in ${envFile} to retain this Server on a new port.`)
  const vars = { ...settings }
  delete vars.ZUGOID_DEV_PORT
  const frontend = localOrigin(await freePort())
  const backend = localOrigin(await freePort())
  gateway = createGateway(frontend, backend)
  let publicPort = port
  try { await listen(gateway, port) }
  catch (error) {
    if (saved || values.port || error.code !== 'EADDRINUSE') throw error
    publicPort = await listen(gateway, 0)
    settings.ZUGOID_DEV_PORT = String(publicPort)
  }
  if (!saved) writeFileSync(envFile, Object.entries(settings).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' })
  const origin = localOrigin(publicPort)
  const config = readJson(resolve(root, 'wrangler.celld.json'))
  config.name = 'zugoid-local'
  config.vars = { ...config.vars, ...vars, PUBLIC_ORIGIN: origin, ZUGOID_RUNTIME: 'workerd', ZUGOID_MIGRATION_TOKEN: migrationToken }
  rmSync(marker, { force: true })
  const env = { ...process.env, ZUGOID_DEV_DIR: directory, ZUGOID_CLIENT_MODE: 'web', ZUGOID_STATIC_CLIENT: 'false' }
  const frontendEnv = { ...env, NODE_ENV: 'development', ZUGOID_DEV_STACK: 'true', ZUGOID_DEV_PROXY_ORIGIN: origin }
  const frontendEnvFile = resolve(directory, 'frontend.env')
  writeFileSync(frontendEnvFile, '', { mode: 0o600 })
  spawnChild(process.execPath, [resolve(root, 'node_modules/nuxt/bin/nuxt.mjs'), 'dev', '--host', host, '--port', new URL(frontend).port, '--dotenv', frontendEnvFile], frontendEnv, true)
  spawnChild(process.execPath, ['scripts/dev-backend.mjs'], { ...env, NODE_ENV: 'production', ZUGOID_DEV_PROXY_ORIGIN: '' }, true)
  console.log('Building the local Zugoid Server…')
  await waitFor(() => existsSync(marker), 'the first backend build')
  let snapshot = readJson(marker).directory
  let active = await compile(snapshot, config)
  await serve(active, backend)
  await waitFor(() => probe(origin), 'the Client')
  const discovery = await (await fetch(`${origin}/.well-known/zugoid`)).json()
  const setupFile = resolve(directory, 'setup.url')
  writeFileSync(setupFile, discovery.ready ? origin + '\n' : `${origin}/setup#claim=${encodeURIComponent(config.vars.SETUP_TOKEN)}\n`, { mode: 0o600 })
  console.log(`\nZugoid: ${origin}\nPrivate setup link: ${setupFile}\nCtrl+C stops the Server and retains its data.\n`)
  while (!abort.signal.aborted) {
    await delay(350, undefined, { signal: abort.signal })
    if (!children.has(runtime)) throw await runtime.done
    const next = readJson(marker).directory
    if (snapshot === next) continue
    snapshot = next
    try {
      const candidate = await compile(next, config)
      backendReady = false
      await stopChild(runtime)
      await serve(candidate, backend)
      rmSync(dirname(active), { recursive: true, force: true })
      active = candidate
      console.log('Zugoid backend reloaded')
    } catch (error) {
      if (abort.signal.aborted) break
      console.error(`Backend reload failed: ${error.message}`)
      rmSync(resolve(runtimeBuilds, next), { recursive: true, force: true })
      if (!backendReady) await serve(active, backend)
    }
  }
} catch (error) {
  if (!abort.signal.aborted) { console.error(error.message); await shutdown(1) }
} finally { await shutdown() }
