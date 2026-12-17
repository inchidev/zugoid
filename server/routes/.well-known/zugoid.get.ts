import { SERVER_API_VERSION } from '../../../shared/server'
import { readAppBranding } from '../../../shared/app-branding'

import { cf } from '../../utils/cf'
import { ensureMigrated, serverReady } from '../../utils/db'
import { readServerOrigins } from '../../utils/server-origins'
import { publicServerAppearance } from '../../utils/server-appearance'
import { serverRegistrationOpen } from '../../utils/server-flags'
import { serverVersion } from '../../utils/version'
import { authSecret } from '../../utils/auth-config'
import { readCloudAccountProof } from '../../utils/cloud-account-link'
import { partnerSignInKey } from '../../utils/partner-signin'
import { coverageSite } from '../../utils/update-coverage'

export default defineEventHandler(async event => {
  if (getRequestURL(event).pathname !== '/.well-known/zugoid') return
  const { env } = cf(event)
  await ensureMigrated(env.DB, env)
  const requestOrigin = getRequestURL(event).origin
  // The configured primary row is seeded by server/middleware/01-startup.ts.
  const origins = await readServerOrigins(env, requestOrigin)
  const origin = origins.find(item => item.primary)?.origin || env.PUBLIC_ORIGIN || requestOrigin
  const aliases = origins.filter(item => item.origin !== origin).map(item => item.origin)
  // Public: another Server's Client, or the installer, reads this without credentials.
  setHeader(event, 'Access-Control-Allow-Origin', '*')
  setHeader(event, 'Cache-Control', 'no-store')
  const appearance = await publicServerAppearance(env.DB, requestOrigin, readAppBranding(env).appName)
  const proof = getHeader(event, 'x-zugoid-account-link')
  const linkSite = partnerSignInKey(env) ? null : coverageSite(env)
  const linkedChallenge = proof && linkSite ? await readCloudAccountProof(authSecret(env), proof) : null
  return {
    product: 'zugoid',
    kind: 'server',
    ...appearance,
    apiVersion: SERVER_API_VERSION,
    version: serverVersion(env),
    origin,
    aliases,
    registration: await serverRegistrationOpen(env),
    // Whether an Owner exists, so an installer can see the claim land.
    owner: await serverReady(env.DB),
    ...(linkSite ? { accountLinkSite: linkSite, accountLinkConfirmation: true } : {}),
    ...(linkedChallenge ? { linkedChallenge } : {}),
  }
})
