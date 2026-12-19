import { afterEach, expect, it, vi } from 'vitest'
import { workersAiUsage } from '../../workers/workers-ai-rest-model'
import { modelForAgent } from '../../workers/ai-runtime'
import type { ZugoidEnv } from '../../workers/env'

afterEach(() => { vi.unstubAllGlobals() })
it('keeps confirmed totals, cache reads and reasoning distinct', () => {
  expect(workersAiUsage({ usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8,
    prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 1 } } }))
    .toMatchObject({ inputTokens: { total: 5, noCache: 1, cacheRead: 4 }, outputTokens: { total: 3, text: 2, reasoning: 1 } })
  for (const usage of [null, {}, { prompt_tokens: 5, completion_tokens: -1 }, { prompt_tokens: 5, completion_tokens: 3, total_tokens: 6 }])
    expect(workersAiUsage({ usage }).inputTokens.total).toBeUndefined()
})

it('reuses an operation key across retries only for endpoints with explicit support', async () => {
  const keys: Array<string | null> = []
  vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
    keys.push(new Headers(init.headers).get('Idempotency-Key'))
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }] })
  })
  for (const [optIn, id] of [['1', 'step'], ['1', undefined], [undefined, 'step']] as const) {
    const model = modelForAgent({ AI_BASE_URL: 'https://example.com', AI_API_KEY: 'test', AI_MODEL: 'example', AI_IDEMPOTENCY: optIn } as ZugoidEnv, null, id)
    if (typeof model === 'string') throw Error()
    for (let i = 0; i < 2; i++) await model.doGenerate({ prompt: [] })
  }
  expect(keys).toEqual(['step', 'step', null, null, null, null])
})
