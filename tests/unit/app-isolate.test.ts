import { describe, expect, it } from 'vitest'
import { runIsolated } from '../../server/utils/app-isolate'

describe('App handlers', () => {
  const run = (code: string) => runIsolated(code, { input: { a: 2 }, data: [3] })
  it('validates without running, interprets JSON and discards globals', async () => {
    await runIsolated('throw new Error()')
    await expect(runIsolated('const invalid =')).rejects.toThrow()
    expect(await run('globalThis.x = 5; return data.map(n => n + input.a)')).toEqual([5])
    expect(await run('return [typeof x, typeof fetch, typeof env, typeof process, typeof WebAssembly]')).toEqual(Array(5).fill('undefined'))
  })
  it('bounds CPU, memory and responses and recovers after failure', async () => {
    await expect(run('while (true) {}')).rejects.toThrow()
    await expect(run('return "a".repeat(9000000)')).rejects.toThrow()
    await expect(run('return "a".repeat(70000)')).rejects.toThrow()
    expect(await run('return 42')).toBe(42)
  })
})
