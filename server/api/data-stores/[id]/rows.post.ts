import { storeWrite } from '../../../../shared/data-store'
import { openStore, storeResult } from '../../../utils/data-store'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async event => {
  const db = await openStore(event, 'write')
  return storeResult(await db.change(parseBody(storeWrite, await readBody(event))))
})
