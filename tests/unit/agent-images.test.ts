import { DatabaseSync } from 'node:sqlite'
import { jsonSchema, streamText, tool } from 'ai'
import { createWorkersAI } from 'workers-ai-provider'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { INIT_SQL } from '../../server/utils/db'
import { d1 } from '../helpers/sqlite-d1'
import { agentImageResolver, modelAcceptsImages } from '../../server/utils/agent-images'
import type { ZugoidEnv } from '../../workers/env'

const owner = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333'
let sqlite: DatabaseSync, env: ZugoidEnv
const bytes = new Uint8Array([137, 80, 78, 71])
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:'); sqlite.exec(INIT_SQL); sqlite.exec('PRAGMA foreign_keys=OFF')
  sqlite.exec(`INSERT INTO attachments(id,message_id,channel_id,uploader_id,r2_key,filename,content_type,size_bytes,created_at) VALUES
    ('image-own-1','m','parent','${owner}','own','a.png','image/png',4,'2026-01-01'),
    ('image-other','m','parent','${other}','other','b.png','image/png',4,'2026-01-01'),
    ('image-far-1','x','elsewhere','${owner}','far','c.png','image/png',4,'2026-01-01')`)
  sqlite.exec("INSERT INTO channels(id,type,name,parent_id,parent_message_id,created_at) VALUES('parent','text','general',NULL,NULL,'2026-01-01'),('thread','thread','t','parent','m','2026-01-01')")
  const files = { get: vi.fn(async () => ({ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer })) }
  env = { DB: d1(sqlite), FILES: files, AI: {} } as unknown as ZugoidEnv
})
afterEach(() => sqlite.close())

it('loads only the initiator’s images from this conversation', async () => {
  const images = agentImageResolver(env, { channelId: 'thread', initiatedBy: owner }, async () => true)
  const parts = await images.parts('Look [zugoid-image:image-own-1] [zugoid-image:image-other] [zugoid-image:image-far-1]')
  expect(parts).toEqual([
    { type: 'text', text: 'Look ' }, { type: 'image', image: bytes, mediaType: 'image/png' }, { type: 'text', text: ' ' },
    { type: 'text', text: '[An attached image is no longer available.]' }, { type: 'text', text: ' ' },
    { type: 'text', text: '[An attached image is no longer available.]' },
  ])
  expect(await images.parts('no images')).toBe('no images')
})

it('loads an image attached to the run’s own Task, and no other Task’s', async () => {
  sqlite.exec(`INSERT INTO task_attachments(id,task_id,uploader_id,r2_key,filename,content_type,size_bytes,role,created_at) VALUES
    ('task-shot-1','task-a','${owner}','shot','s.png','image/png',4,'file','2026-01-01'),('task-shot-2','task-b','${owner}','b','b.png','image/png',4,'file','2026-01-01')`)
  const images = agentImageResolver(env, { channelId: 'thread', initiatedBy: other, taskId: 'task-a' }, async () => true)
  expect(await images.parts('[zugoid-image:task-shot-1][zugoid-image:task-shot-2]')).toEqual([
    { type: 'image', image: bytes, mediaType: 'image/png' }, { type: 'text', text: '[An attached image is no longer available.]' }])
})

it('tells a text-only model about the image instead of sending it', async () => {
  const parts = await agentImageResolver(env, { channelId: 'thread', initiatedBy: owner }, async () => false).parts('[zugoid-image:image-own-1]')
  expect(parts).toEqual([{ type: 'text', text: expect.stringContaining('cannot view images') }])
})

it('passes a chat attachment to Workers AI Llama 4 Scout as an image', async () => {
  const model = '@cf/meta/llama-4-scout-17b-16e-instruct'
  const images = agentImageResolver(env, { channelId: 'thread', initiatedBy: owner }, () => modelAcceptsImages(env, model))
  expect(await images.parts('[zugoid-image:image-own-1]')).toEqual([{ type: 'image', image: bytes, mediaType: 'image/png' }])
})

it('reads OpenRouter modalities for models saved without them', async () => {
  sqlite.exec(`INSERT INTO server_settings(key,value,updated_at) VALUES('agents.provider.openrouter','{"kind":"openrouter","name":"OpenRouter","enabled":true,"models":[{"id":"deepseek/flash","api":"chat"},{"id":"vision/known","api":"chat","inputs":["text","image"]}]}','2026-01-01')`)
  const transport = vi.fn(async () => Response.json({ data: { architecture: { input_modalities: ['text'] } } }))
  expect(await modelAcceptsImages(env, 'zugoid:openrouter:deepseek/flash', transport)).toBe(false)
  expect(await modelAcceptsImages(env, 'zugoid:openrouter:vision/known', transport)).toBe(true)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await modelAcceptsImages(env, '@cf/meta/llama', transport)).toBe(false)
})

it('reads each Workers AI delta once when both response formats carry it', async () => {
  const delta = (content: string, response: string | number = content) => ({ response, choices: [{ delta: { content } }] })
  const frames = [delta('75', 75), delta(','), delta('000'), { response: ' VND' }, { choices: [{ delta: { content: '.' }, finish_reason: 'stop' }] }]
  const sse = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
  const ai = createWorkersAI({ binding: { run: async () => new Response(sse).body! } as never })
  const result = streamText({ model: ai('@cf/meta/llama-4-scout-17b-16e-instruct'), prompt: 'Read the receipt.' })
  expect(await result.text).toBe('75,000 VND.')
})

it('reads each mirrored Workers AI tool argument once', async () => {
  const delta = (args: string, name?: string) => ({
    tool_calls: [{ arguments: args, ...(name ? { name } : {}) }],
    choices: [{ delta: { tool_calls: [{ index: 0, ...(name ? { id: 'call_receipt', type: 'function' } : {}), function: { arguments: args, ...(name ? { name } : {}) } }] } }],
  })
  const frames = [delta('{"amount":', 'preview_receipt'), delta('75000}'), { choices: [{ finish_reason: 'tool_calls' }] }]
  const sse = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
  const ai = createWorkersAI({ binding: { run: async () => new Response(sse).body! } as never })
  const result = streamText({
    model: ai('@cf/meta/llama-4-scout-17b-16e-instruct'),
    prompt: 'Preview the receipt.',
    tools: { preview_receipt: tool({ inputSchema: jsonSchema({ type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] }) }) },
  })
  expect(await result.toolCalls).toEqual([expect.objectContaining({ toolName: 'preview_receipt', input: { amount: 75000 } })])
})
