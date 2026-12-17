import { getServerId } from '../../../shared/server-id'
import { authSecret } from '../../utils/auth-config'
import { cf, fail } from '../../utils/cf'
import { accountLinkInput, issueCloudAccountProof, requireAccountLinkSite } from '../../utils/cloud-account-link'
import { requireHumanMember } from '../../utils/guards'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  if (!member.isOwner) fail(403, 'forbidden', 'Only the Owner can link this Server to a Zugoid account')
  const { challenge, site } = parseBody(accountLinkInput, await readBody(event))
  requireAccountLinkSite(env, site)

  const url = new URL('/create?tab=vps', site)
  url.searchParams.set('domain', getRequestURL(event).hostname)
  const proof = await issueCloudAccountProof(authSecret(env), challenge)
  url.hash = new URLSearchParams({ challenge, proof }).toString()
  setHeader(event, 'Cache-Control', 'no-store')
  if (getHeader(event, 'content-type')?.split(';')[0] === 'application/x-www-form-urlencoded') {
    return sendRedirect(event, url.href, 303)
  }
  return { url: url.href }
})
