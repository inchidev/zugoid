import { storeSchemaChange } from '../../../../shared/data-store'
import { openStore, storeResult } from '../../../utils/data-store'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async event => {
  const db = await openStore(event, 'schema')
  return storeResult(await db.change(parseBody(storeSchemaChange, await readBody(event))))
})
