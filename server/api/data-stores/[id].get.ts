import { storeQuery } from '../../../shared/data-store'
import { openStore, storeResult } from '../../utils/data-store'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async event => {
  const db = await openStore(event, 'read')
  return storeResult(await db.read(parseBody(storeQuery, getQuery(event))))
})
