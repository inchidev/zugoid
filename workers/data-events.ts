import { getServerId } from '../shared/server-id'
import type { ServerDataChangedEvent } from '../shared/server-realtime'
import type { ZugoidEnv } from './env'
import { asRpc } from './env'

export async function signalDataChanged(
  env: ZugoidEnv,
  kind: ServerDataChangedEvent['kind'],
  id: string,
  databaseId: string | null = null,
): Promise<void> {
  if (!env.SERVER_DO) return
  try {
    const event: ServerDataChangedEvent = { t: 'data.changed', kind, id, ...(databaseId ? { databaseId } : {}) }
    await asRpc<{
      notifyDataChanged: (event: ServerDataChangedEvent) => Promise<void>
    }>(env.SERVER_DO.getByName(`server:${(await getServerId(env.DB))}`)).notifyDataChanged(event)
  }
  catch {
    // Realtime notification is best-effort; D1 remains source of truth.
  }
}

export function scheduleDataChanged(
  env: ZugoidEnv,
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
  kind: ServerDataChangedEvent['kind'],
  id: string,
  databaseId: string | null = null,
): void {
  const promise = signalDataChanged(env, kind, id, databaseId)
  if (typeof waitUntil === 'function') waitUntil(promise)
  else void promise
}
