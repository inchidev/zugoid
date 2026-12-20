import type { SnapshotUpdate } from './server-updates'

export const recoveryRunner = 'backup:restore-v1'
export const recoverySetting = 'backup.restore'
export type RecoveryStatus = {
  id: string; storeId?: string; phase: 'files' | 'databases' | 'complete' | 'failed'
  objects: number; bytes: number; databases: number; parts: number; error?: string
}
export type RecoveryRunner = {
  recover(id: string, storeId?: string, replace?: boolean): Promise<RecoveryStatus>
  recoveryActivated(marker: string): Promise<boolean>
  recoveryStatus(): Promise<RecoveryStatus | null>
}
export function recoveryStub(env: { SERVER_DO: DurableObjectNamespace }) {
  return env.SERVER_DO.getByName(recoveryRunner) as unknown as RecoveryRunner
}

export const snapshotRunner = 'backup:incremental-v1'
export type SnapshotPhase = 'inventory' | 'files' | 'index' | 'databases' | 'catalog' | 'publish' | 'complete' | 'failed'
export type SnapshotStatus = { id: string; phase: SnapshotPhase; added: number; createdAt: string; error?: string }
export type SnapshotProgress =
  | { phase: 'inventory' | 'publish' | 'complete' | 'failed' }
  | { phase: 'files' | 'index'; remaining: number }
  | { phase: 'databases'; completed: number; total: number }
  | { phase: 'catalog'; completed: number; tables: number; rows: number }

export type SnapshotRunner = {
  updateSnapshotProgress(requestId: string, requestedAt: string): Promise<SnapshotProgress | null>
  startSnapshot(reconcile?: boolean): Promise<SnapshotStatus>
  startUpdateSnapshot(update: SnapshotUpdate): Promise<SnapshotStatus | null>
  localSnapshotRead(path: string): Promise<Uint8Array<ArrayBuffer> | null>
  localSnapshotList(prefix: string, cursor?: string): Promise<{ ids: string[]; cursor?: string }>
  snapshotStatus(): Promise<SnapshotStatus | null>
  dirtyFiles(keys: string[], write?: string, finished?: boolean): Promise<void>
}

type JournalEnv = { BACKUPS?: unknown; FILES?: unknown; SERVER_DO?: DurableObjectNamespace }
export function snapshotStub(env: JournalEnv) {
  return env.SERVER_DO!.getByName(snapshotRunner) as unknown as SnapshotRunner
}

// Record intent before touching a live key. A second notification prevents an
// overlapping inventory from consuming the only notification before the write.
export async function trackedFiles<T>(env: JournalEnv, keys: string[], mutate: () => Promise<T>) {
  if (!env.SERVER_DO || (!env.BACKUPS && env.FILES) || !keys.length) return mutate()
  const stub = snapshotStub(env)
  const write = crypto.randomUUID()
  await stub.dirtyFiles(keys, write)
  try { return await mutate() }
  finally { await stub.dirtyFiles(keys, write, true) }
}
