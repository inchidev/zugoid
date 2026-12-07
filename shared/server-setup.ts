import { z } from 'zod'

export const defaultModelProposalSchema = z.object({
  id: z.uuid(),
  previous: z.string().nullable(),
  previousLabel: z.string(),
  model: z.string().min(1).max(200),
  label: z.string(),
}).strict()

export type DefaultModelProposal = z.infer<typeof defaultModelProposalSchema> & { applied: boolean }
