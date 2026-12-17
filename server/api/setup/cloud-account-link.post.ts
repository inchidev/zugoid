import { z } from 'zod'
import { getServerId } from '../../../shared/server-id'
import { authSecret } from '../../utils/auth-config'
import { cf, fail } from '../../utils/cf'
import { accountLinkToken, issueCloudAccountProof } from '../../utils/cloud-account-link'
import { requireHumanMember } from '../../utils/guards'
import { partnerSignInKey } from '../../utils/partner-signin'
import { coverageSite } from '../../utils/update-coverage'
import { parseBody } from '../../utils/validate'

const input = z.object({ challenge: z.string().regex(accountLinkToken), site: z.enum(['https://zugoid.com', 'https://zugoid.ru']) })

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  if (!member.isOwner) fail(403, 'forbidden', 'Only the Owner can link this Server to a Zugoid account')
  const { challenge, site } = parseBody(input, await readBody(event))
  if (partnerSignInKey(env) || site !== coverageSite(env)) fail(409, 'account_site_mismatch', 'This Server uses another site for releases')

  const url = new URL('/create?tab=vps', site)
  url.searchParams.set('domain', getRequestURL(event).hostname)
  const proof = await issueCloudAccountProof(authSecret(env), challenge)
  url.hash = new URLSearchParams({ challenge, proof }).toString()
  setHeader(event, 'Cache-Control', 'no-store')
  return { url: url.href }
})
