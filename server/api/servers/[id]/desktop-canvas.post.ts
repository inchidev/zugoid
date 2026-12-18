import { z } from 'zod'
import { canvasLayout } from '../../../../shared/desktop'
import { cf } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { createItem } from '../../../utils/item-service'
import { parseBody } from '../../../utils/validate'

const schema = z.object({ title: z.string().trim().min(1).max(120), frames: canvasLayout }).strict()

export default defineEventHandler(async event => {
  const actor = await requireHumanMember(event, getRouterParam(event, 'id')!)
  const { title, frames } = parseBody(schema, await readBody(event))
  const item = await createItem(cf(event).env, actor.authorization, { kind: 'canvas', title }, frames)
  return { id: item.id }
})
