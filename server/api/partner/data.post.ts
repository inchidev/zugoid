import { cf } from '../../utils/cf'
import { partnerData, requireDataKey } from '../../utils/partner-data'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  requireDataKey(env, getHeader(event, 'authorization'))
  return partnerData(env, await readBody(event))
})
