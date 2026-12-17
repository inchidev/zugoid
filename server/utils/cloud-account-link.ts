import { decryptSecret, encryptSecret } from '../../shared/encrypted-secret'
import { z } from 'zod'
import { fail } from './cf'
import { partnerSignInKey } from './partner-signin'
import { coverageSite } from './update-coverage'
import type { ZugoidEnv } from '../../workers/env'

export const accountLinkToken = /^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,2048}$/u
export const accountLinkConfirmationPath = '/api/setup/cloud-account-link'
export const accountLinkInput = z.object({ challenge: z.string().regex(accountLinkToken), site: z.enum(['https://zugoid.com', 'https://zugoid.ru']) })
const scope = 'cloud-account-link'

export function requireAccountLinkSite(env: ZugoidEnv, site: string) {
  if (partnerSignInKey(env) || site !== coverageSite(env)) fail(409, 'account_site_mismatch', 'This Server uses another site for releases')
}

export async function issueCloudAccountProof(secret: string, challenge: string) {
  const { iv, ciphertext } = await encryptSecret(secret, scope, JSON.stringify({
    challenge,
    expiresAt: Date.now() + 5 * 60_000,
  }))
  return `${iv}.${ciphertext}`
}

export async function readCloudAccountProof(secret: string, proof: string) {
  if (!accountLinkToken.test(proof)) return null
  const [iv, ciphertext] = proof.split('.') as [string, string]
  try {
    const value: { challenge: string, expiresAt: number } = JSON.parse(
      await decryptSecret(secret, scope, { iv, ciphertext, version: 1 }),
    )
    return value.expiresAt > Date.now() && accountLinkToken.test(value.challenge) ? value.challenge : null
  }
  catch {
    return null
  }
}
