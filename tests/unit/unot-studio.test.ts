import { expect, it } from 'vitest'
import { studioGameOrigin } from '../../shared/outbound-mcp'
import { partnerDestination } from '../../shared/partner-destination'
import { releaseSchema } from '../../shared/app-package'

it('binds a studio to one environment and opens only the Apps root', () => {
  const host = 'https://00000000-0000-4000-8000-000000000001-studio'
  expect(studioGameOrigin(host + '.unot.app')).toBe('https://unot.app')
  expect(studioGameOrigin(host + '-dev.unot.app')).toBe('https://dev.unot.app')
  for (const suffix of ['.unot.app.example', '.unot.app:8443', '.unot.app/', '-test.unot.app'])
    expect(studioGameOrigin(host + suffix)).toBeNull()
  expect(partnerDestination('/apps')).toBe('/apps')
  const edit = '/apps?app=' + crypto.randomUUID() + '&edit=1'
  expect(partnerDestination(edit)).toBe(edit)
  expect(partnerDestination(edit + '&url=https://example.org')).toBe('/')
  expect(partnerDestination('/apps?next=//example.org')).toBe('/')
  const path = '/join#maaaaaaaaaaaaaa.1.' + 'a'.repeat(24)
  expect(releaseSchema.shape.playUrl.safeParse('https://unot.app' + path).success).toBe(true)
  expect(releaseSchema.shape.playUrl.safeParse('https://x.unot.app' + path).success).toBe(false)
})
