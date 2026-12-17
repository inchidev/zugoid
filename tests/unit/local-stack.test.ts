import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isOperatorManaged, serverRuntime } from '../../shared/server-runtime'

const launcher = fileURLToPath(new URL('../../scripts/local-stack.mjs', import.meta.url))
const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function fixture(port = 3000) {
  const state = mkdtempSync(join(tmpdir(), 'zugoid-stack-'))
  directories.push(state)
  const envFile = join(state, '.env')
  const configuration = `ZUGOID_DEV_PORT=${port}\nAUTH_SECRET=private-fixture-value\n`
  writeFileSync(envFile, configuration)
  const lock = join(state, 'dev.pid')
  function launch(...args: string[]) {
    return spawnSync(process.execPath, [launcher, ...args], {
      env: { ...process.env, ZUGOID_DEV_DIR: state }, encoding: 'utf8', timeout: 10000,
    })
  }
  return { envFile, configuration, lock, launch }
}

describe('standalone development', () => {
  it('recognizes workerd as operator-managed and preserves the other deployment modes', () => {
    expect(serverRuntime({ ZUGOID_RUNTIME: 'workerd' })).toBe('workerd')
    expect(isOperatorManaged({ ZUGOID_RUNTIME: 'workerd' })).toBe(true)
    expect(isOperatorManaged({ ZUGOID_RUNTIME: 'celld' })).toBe(true)
    expect(isOperatorManaged({ ZUGOID_RUNTIME: 'workers' })).toBe(false)
  })

  it('refuses a second development process without replacing its configuration or lock', () => {
    const f = fixture()
    writeFileSync(f.lock, String(process.pid))
    const result = f.launch()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already has a running pnpm dev')
    expect(readFileSync(f.envFile, 'utf8')).toBe(f.configuration)
    expect(readFileSync(f.lock, 'utf8')).toBe(String(process.pid))
  })

  it('retains the saved origin and secrets when its port is already in use', async () => {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture port')
      const f = fixture(address.port)
      const result = f.launch()
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('EADDRINUSE')
      expect(() => readFileSync(f.lock)).toThrow()
      expect(readFileSync(f.envFile, 'utf8')).toBe(f.configuration)
    } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
  })
})
