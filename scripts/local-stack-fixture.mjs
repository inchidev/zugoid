import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function localStackFixture(vars = {}) {
  const root = resolve(import.meta.dirname, '..')
  const parent = resolve(root, '.deployment')
  await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(resolve(parent, 'dev-test-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  const origin = `http://127.0.0.1:${port}`
  const setupToken = randomBytes(32).toString('hex')
  const env = { ZUGOID_DEV_PORT: port, AUTH_SECRET: randomBytes(32).toString('hex'), SETUP_TOKEN: setupToken, ...vars }
  await writeFile(resolve(directory, '.env'), Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 })
  const setupFile = resolve(directory, 'setup.url')
  let child, done, logs = ''
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return
    child.kill('SIGTERM')
    await done
  }
  async function start() {
    await rm(setupFile, { force: true })
    child = spawn(process.execPath, ['scripts/local-stack.mjs'], {
      cwd: root, env: { ...process.env, ZUGOID_DEV_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    logs = ''
    for (const output of [child.stdout, child.stderr]) output.on('data', chunk => { logs = (logs + chunk).slice(-12000) })
    done = once(child, 'exit')
    const deadline = Date.now() + 300000
    while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
      if (existsSync(setupFile)) return
      await delay(250)
    }
    throw new Error(`Local fixture failed to start.\n${logs}`)
  }
  return {
    origin, setupToken, start, stop, logs: () => logs,
    async dispose() { await stop(); await rm(directory, { recursive: true, force: true }) },
  }
}
