import { describe, expect, it, vi } from 'vitest'
import { issueCloudAccountProof, readCloudAccountProof } from '../../server/utils/cloud-account-link'

describe('cloud account link proof', () => {
  it('returns the approved challenge only for the issuing Server and before expiry', async () => {
    const secret = 'a'.repeat(32)
    const challenge = `${'v'.repeat(16)}.${'w'.repeat(60)}`
    vi.useFakeTimers()
    try {
      const proof = await issueCloudAccountProof(secret, challenge)
      expect(await readCloudAccountProof(secret, proof)).toBe(challenge)
      expect(await readCloudAccountProof('b'.repeat(32), proof)).toBeNull()
      expect(await readCloudAccountProof(secret, 'corrupted.' + proof)).toBeNull()
      vi.advanceTimersByTime(5 * 60_000)
      expect(await readCloudAccountProof(secret, proof)).toBeNull()
    }
    finally { vi.useRealTimers() }
  })
})
