import { z } from 'zod'

export const browserControlInput = z.object({
  action: z.enum(['observe', 'click', 'fill', 'scroll', 'reload', 'screenshot']),
  element: z.string().regex(/^e\d{1,12}$/u).optional().describe('Playwright element ref from the latest page result, such as e23. Required for click and fill.'),
  text: z.string().max(3000).refine(text => !text.includes('\0'), 'Text cannot contain a null character').optional()
    .describe('Text to put into the field, replacing its current contents. Required for fill.'),
  direction: z.enum(['up', 'down', 'left', 'right']).optional().describe('Required for scroll.'),
  steps: z.number().int().min(1).max(12).optional().describe('Number of scroll steps. Defaults to three.'),
}).strict().superRefine((input, ctx) => {
  const required = { click: ['element'], fill: ['element', 'text'], scroll: ['direction'] } as const
  const fields = required[input.action as keyof typeof required] ?? []
  for (const field of fields) {
    if (input[field] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: 'Required for ' + input.action })
  }
})

export type BrowserControl = z.infer<typeof browserControlInput>
