import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { builtinModules } from 'node:module'
import { build } from 'esbuild'
import { buildWorkerd } from '../build-workerd.mjs'

const root = resolve(import.meta.dirname, '../..')
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

export async function host(linux, run) {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(done => server.close(done))
  const origin = 'http://127.0.0.1:' + port
  const parent = resolve(root, '.deployment')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(resolve(parent, 'pilot-'))
  const secret = () => randomBytes(32).toString('hex')
  const admin = secret(), editor = secret(), reader = secret(), token = secret()
  let child, done, container, logs = ''
  function interrupt() {
    if (container) docker('rm', '-fv', container)
    else child?.kill('SIGTERM')
    rmSync(dir, { recursive: true, force: true })
    process.exitCode = 130
  }
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  function stop() {
    if (container) docker('stop', '-t', '5', container)
    if (child?.exitCode === null) child.kill('SIGTERM')
    return done
  }
  async function start() {
    if (container) docker('start', container)
    else {
      child = spawn(resolve(root, 'node_modules/workerd/bin/workerd'), [
        'serve', '--experimental', 'pilot.json', '--data-dir', 'state', '--socket-addr', 'http=127.0.0.1:' + port,
      ], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      for (const stream of [child.stdout, child.stderr]) stream.on('data', s => { logs = (logs + s).slice(-4000) })
      done = once(child, 'exit')
    }
    for (let i = 0; i < 160; i++) {
      if (process.exitCode === 130) throw new Error('Interrupted')
      if (child && child.exitCode !== null) break
      if (container && i % 10 === 0 && docker('inspect', '--format', '{{.State.Running}}', container) !== 'true') break
      const response = await fetch(origin + '/.zugoid/migrate', { signal: AbortSignal.timeout(1000) }).catch(() => null)
      if (response?.status === 404) return
      await delay(150)
    }
    throw new Error('workerd did not start')
  }

  try {
    const config = JSON.parse(await readFile(resolve(root, 'wrangler.celld.json'), 'utf8'))
    config.name = 'zugoid-pilot'
    config.vars = { ...config.vars, PUBLIC_ORIGIN: origin, ZUGOID_RUNTIME: 'workerd', SERVER_ID: randomUUID(),
      SETUP_TOKEN: token, AUTH_SECRET: secret(), ZUGOID_MIGRATION_TOKEN: token, PILOT_ADMIN: admin, PILOT_EDITOR: editor, PILOT_READER: reader }
    config.durable_objects.bindings.push({ name: 'PILOT', class_name: 'PilotDatabase' })
    const output = resolve(root, '.output')
    const path = resolve(dir, 'pilot.json')
    await buildWorkerd(output, path, config)
    // Add the fixture to a disposable copy, never the normal entry point or deployment config.
    await build({
      stdin: { resolveDir: dir, contents: `
        import server from './worker.mjs'
        export * from './worker.mjs'
        import { withPilot } from ${JSON.stringify(resolve(import.meta.dirname, 'routes.mjs'))}
        export { PilotDatabase } from ${JSON.stringify(resolve(import.meta.dirname, 'database.mjs'))}
        export default withPilot(server)
      ` },
      outfile: resolve(dir, 'pilot.mjs'), bundle: true, format: 'esm', platform: 'neutral',
      logOverride: { 'duplicate-object-key': 'silent' }, external: [...builtinModules, 'node:*', 'cloudflare:*'],
    })
    const settings = JSON.parse(await readFile(path, 'utf8'))
    settings.main = 'pilot.mjs'
    if (linux) {
      const endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
      if (!endpoint.startsWith('unix:') || process.env.DOCKER_HOST) throw new Error('Use a local Docker context')
      const file = await readFile(resolve(root, 'self-host/Dockerfile'), 'utf8')
      const [, image] = file.match(/^FROM docker.io\/(cloudflare\/workerd:\S+) AS workerd$/m)
      settings.assets.directory = 'public'
      await cp(resolve(output, 'public'), resolve(dir, 'public'), { recursive: true })
      container = docker('create', '--workdir', '/tmp', '--user', process.getuid() + ':' + process.getgid(), '--publish', '127.0.0.1:' + port + ':8080',
        '--mount', 'type=bind,src=' + dir + ',dst=/pilot,readonly',
        '--entrypoint', '/usr/local/bin/workerd', image, 'serve', '--experimental', '/pilot/pilot.json',
        '--data-dir', '/tmp/state', '--socket-addr', 'http=*:8080')
    }
    await writeFile(path, JSON.stringify(settings))
    await start()
    const migrated = await fetch(origin + '/.zugoid/migrate', { method: 'POST', headers: { Authorization: 'Bearer ' + token } })
    if (!migrated.ok) throw new Error('Migration failed: ' + await migrated.text())
    await run({ origin, token, admin, editor, reader, dir, restart: async () => { await stop(); await start() } })
  } catch (error) {
    if (process.exitCode !== 130) console.error(container ? docker('logs', '--tail', '15', container) : logs)
    throw error
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    if (container && process.exitCode !== 130) docker('rm', '-fv', container)
    else await stop()
    await rm(dir, { recursive: true, force: true })
  }
}
