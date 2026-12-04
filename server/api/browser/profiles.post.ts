import { z } from 'zod'
import { browserProfileName, type BrowserProfile } from '../../../shared/browser'
import { newId } from '../../../shared/ids'
import { writeServerSetting } from '../../../shared/server-settings'
import { browserProfilePrefix, requireBrowserAccount } from '../../utils/browser-account'
import { parseBody } from '../../utils/validate'

const input = z.object({ name: browserProfileName }).strict()

export default defineEventHandler(async (event): Promise<{ profile: BrowserProfile }> => {
  const { env, member } = await requireBrowserAccount(event)
  const { name } = parseBody(input, await readBody(event))
  const profile = { id: newId(), name }
  await writeServerSetting(env.DB, browserProfilePrefix(member.user.id) + profile.id, name)
  setResponseStatus(event, 201)
  return { profile }
})
