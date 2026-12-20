import { afterEach, expect, it, vi } from 'vitest'
import { factorySearch, inspectReference, referenceLinks, referencePrompt } from '../../server/utils/factory-media'
import type { ZugoidEnv } from '../../workers/env'

const env = { PUBLIC_ORIGIN: 'https://studio.example', FACTORY_MEDIA_URL: 'https://provider.example/media',
  AI_BASE_URL: 'https://provider.example/model', AI_API_KEY: 'chat', FACTORY_MEDIA_KEY: 'test', ZUGOID_RUNTIME: 'workers' } as ZugoidEnv

afterEach(() => vi.unstubAllGlobals())

it('deduplicates public links and keeps private destinations inert', () => {
  const text = 'My example\ninstagram.com/reel/one https://vm.tiktok.com/two youtu.be/jNQXAC9IVRw youtu.be/jNQXAC9IVRw'
  const { caption, links } = referenceLinks(env, text)
  expect(caption).toBe('My example')
  expect(links.map(link => [link.host, link.youtube])).toEqual([['instagram.com', false], ['vm.tiktok.com', false], ['youtu.be', true]])
  const privateText = 'http://localhost/x https://127.0.0.1/x https://user:pass@example.com/x https://studio.example/x'
  expect(referenceLinks(env, privateText)).toEqual({ caption: privateText, links: [] })
})

it('counts a social card as a preview and only analyzes the public video when available', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
  const card = (video: string) => new Response('<meta property="og:title" content="Test"><meta property="og:video" content="' + video + '">', { headers: { 'content-type': 'text/html' } })
  const network = vi.fn().mockResolvedValueOnce(card('https://127.0.0.1/hidden'))
    .mockResolvedValueOnce(card('https://video.example/file'))
    .mockResolvedValueOnce(new Response(new Uint8Array([0,0,0,12,102,116,121,112,0,0,0,0]), { headers: { 'content-type': 'video/mp4' } }))
    .mockResolvedValueOnce(Response.json({ kind: 'video', text: 'Three shapes', sources: [] }))
  vi.stubGlobal('fetch', network)
  const url = 'https://instagram.com/reel/example'
  expect(await inspectReference(env, 'one', url)).toMatchObject({ kind: 'preview', watched: false })
  expect(network).toHaveBeenCalledTimes(1)
  expect(await inspectReference(env, 'two', url)).toMatchObject({ kind: 'video', watched: true, text: 'Three shapes' })
  for (const [, init] of network.mock.calls.slice(0, 3)) expect(new Headers(init.headers).has('authorization')).toBe(false)
  const [target, init] = network.mock.calls[3]!
  expect(target).toBe(env.FACTORY_MEDIA_URL)
  expect(JSON.parse(init.body).source).toMatch(/^data:video\/mp4;base64,/)
  expect(init.body).not.toContain('instagram')
})

it('restricts the provider origin, canonicalizes YouTube and refuses a search with no usable sources', async () => {
  const network = vi.fn().mockResolvedValueOnce(Response.json({ kind: 'video', text: 'Scene', sources: [] }))
    .mockResolvedValueOnce(Response.json({ kind: 'search', text: 'No evidence', sources: [{ url: 'https://localhost/test' }] }))
  vi.stubGlobal('fetch', network)
  await expect(factorySearch({ ...env, FACTORY_MEDIA_URL: 'https://other.example' }, 'id', 'test')).rejects.toMatchObject({ statusCode: 503 })
  await expect(inspectReference(env, 'bad', 'data:image/jpeg;base64,SGVsbG8=')).rejects.toMatchObject({ statusCode: 415 })
  expect(network).not.toHaveBeenCalled()
  expect(await inspectReference(env, 'one', 'https://youtu.be/jNQXAC9IVRw?t=42')).toMatchObject({ kind: 'video', watched: true })
  expect(JSON.parse(network.mock.calls[0]![1].body).source).toBe('https://www.youtube.com/watch?v=jNQXAC9IVRw')
  await expect(factorySearch(env, 'two', 'test')).rejects.toMatchObject({ statusCode: 502 })
})

it('never substitutes an image analysis or a chat credential for video', async () => {
  const video = 'https://youtu.be/jNQXAC9IVRw'
  const network = vi.fn().mockResolvedValueOnce(new Response(null, { status: 402 }))
    .mockResolvedValueOnce(Response.json({ kind: 'vision', text: 'thumbnail', sources: [] }))
  vi.stubGlobal('fetch', network)
  await expect(inspectReference({ ...env, FACTORY_MEDIA_KEY: '' }, 'none', video)).rejects.toMatchObject({ statusCode: 503 })
  expect(network).not.toHaveBeenCalled()
  await expect(inspectReference(env, 'one', video)).rejects.toMatchObject({ statusCode: 402 })
  expect(network).toHaveBeenCalledTimes(1)
  expect(network.mock.calls[0]![1].headers.authorization).toBe('Bearer test')
  await expect(inspectReference(env, 'two', video)).rejects.toMatchObject({ statusCode: 502 })
  expect(network).toHaveBeenCalledTimes(2)
})

it('tells the agent when a private thread could not analyze a video', async () => {
  const network = vi.fn().mockResolvedValueOnce(new Response(null, { status: 402 }))
  vi.stubGlobal('fetch', network)
  const DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } as unknown as ZugoidEnv['DB']
  const input = await referencePrompt({ ...env, DB }, 'author', 'dm', 'msg', 'https://youtu.be/jNQXAC9IVRw', 'Watch this')
  expect(input).toContain('link 1 unavailable because the studio provider needs credit')
  expect(input).toContain('Never infer video content from a preview')
  expect(input).toContain('Do not ask for another upload or retry')
  expect(network).toHaveBeenCalledTimes(1)
})
