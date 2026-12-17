import { timingSafeEqual, createHash } from 'node:crypto'
import { readSnapshot, snapshotPrefix, encoder } from '../shared/snapshot-store'
import { recoverySetting, recoveryStub } from '../shared/snapshots'
import { readServerSetting } from '../shared/server-settings'
import { serverVersion } from '../server/utils/version'
import { snapshotBytes } from '../server/utils/update-snapshot'
import type { ZugoidEnv } from './env'

type Install = { serverId: string; id: string; nonce: string; token: string; worker: string; bucket: string }
const active = new WeakSet<D1Database>()
const unavailable = () => new Response('Recovery in progress', { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '30' } })
const reply = (value: object) => Response.json(value, { headers: { 'Cache-Control': 'no-store' } })

// Only a durable commit on this new Worker can open the gate. A missing
// catalog, a partial import or a forged row in a backup never opens it.
export async function recoveryLocked(env: ZugoidEnv) {
  if (!env.ZUGOID_RECOVERY || active.has(env.DB)) return false
  const { id, nonce } = JSON.parse(env.ZUGOID_RECOVERY) as Install
  if (!await recoveryStub(env).recoveryActivated(id + ':' + nonce)) return true
  active.add(env.DB)
  return false
}

async function* catalog(env: ZugoidEnv, install: Install) {
  const { serverId, id, nonce } = install
  const view = await readSnapshot(path => snapshotBytes(env, snapshotPrefix(serverId) + path), serverId, id, env.AUTH_SECRET!)
  const root = view.snapshot
  if (!root.tables || root.version !== serverVersion(env) || (root.update && root.update.scope !== 'full') ||
      !/^\d{17}-[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error('Wrong snapshot')
  yield* view.catalog()
  yield encoder.encode("\nINSERT INTO server_settings(key,value,updated_at) VALUES('backup.restore','" + id + ':' + nonce + "',datetime('now'));\n")
}

// D1 import uses the MD5 of the complete upload as its transport ETag.
// Each pass independently checks the signed root and all SHA-256 block IDs.
async function pump(env: ZugoidEnv, install: Install, stream: WritableStream<ArrayBuffer | ArrayBufferView>) {
  const writer = stream.getWriter()
  try {
    for await (const bytes of catalog(env, install)) await writer.write(bytes)
    await writer.close()
  } catch (cause) {
    await writer.abort().catch(() => {})
    throw cause
  }
}

async function transfer(env: ZugoidEnv, install: Install, body: { url?: string; size?: number }) {
  if (!body.url) {
    const hash = createHash('md5')
    let size = 0
    for await (const bytes of catalog(env, install)) {
      hash.update(bytes)
      size += bytes.length
    }
    return reply({ etag: hash.digest('hex'), size })
  }
  const url = new URL(body.url)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.r2.cloudflarestorage.com') || url.username || url.password ||
      url.port || !Number.isSafeInteger(body.size) || body.size! <= 0) throw new Error('Invalid import upload')
  const stream = new FixedLengthStream(body.size!)
  const [result] = await Promise.all([
    fetch(url, { method: 'PUT', redirect: 'manual', body: stream.readable }),
    pump(env, install, stream.writable),
  ])
  if (!result.ok) throw new Error('Upload failed')
  return reply({ etag: result.headers.get('etag')?.replaceAll('"', '') })
}

async function begin(env: ZugoidEnv, install: Install) {
  const { serverId, id, nonce, worker, bucket } = install
  const db = env.DB.withSession('first-primary')
  const identity = await db.prepare('SELECT s.id FROM server s JOIN server_identity i ON s.id=i.id JOIN auth_users a ON a.id=s.owner_id').first<{ id: string }>()
  if (identity?.id !== serverId || await readServerSetting(env.DB, recoverySetting) !== id + ':' + nonce ||
      await db.prepare('PRAGMA foreign_key_check').first()) throw new Error('Invalid catalog')
  // This is a new origin. Never revive the previous grant, sessions,
  // setup token or a request to move a domain on the original installation.
  await db.batch([
    db.prepare('DELETE FROM auth_sessions'),
    db.prepare('DELETE FROM server_setup'),
    db.prepare('DELETE FROM server_domain_requests'),
    db.prepare('DELETE FROM server_domains'),
    db.prepare("DELETE FROM server_settings WHERE key IN ('cloudflare.access','cloudflare.access.handoff','cloudflare.access.health')"),
    db.prepare("INSERT OR REPLACE INTO server_settings(key,value,updated_at) VALUES ('worker_name',?,datetime('now')),('backup_bucket',?,datetime('now'))").bind(worker, bucket),
  ])
  await recoveryStub(env).recover(id)
}

export async function installerRecovery(request: Request, env: ZugoidEnv): Promise<Response | null> {
  if (!env.ZUGOID_RECOVERY) return null
  const url = new URL(request.url)
  if (url.pathname !== '/.zugoid/restore') return await recoveryLocked(env) ? unavailable() : null
  const install = JSON.parse(env.ZUGOID_RECOVERY) as Install
  const expected = encoder.encode('Bearer ' + install.token)
  const actual = encoder.encode(request.headers.get('Authorization') ?? '')
  if (request.method !== 'POST' || !install.token || expected.length !== actual.length || !timingSafeEqual(expected, actual)) return unavailable()
  if (!await recoveryLocked(env)) return reply({ phase: 'complete' })
  try {
    const body = await request.json<{ action: string; url?: string; size?: number }>()
    const job = await recoveryStub(env).recoveryStatus()
    if (job && (job.storeId || job.id !== install.id)) throw new Error('Unexpected recovery')
    if (job && (body.action !== 'retry' || job.phase !== 'failed'))
      return reply({ phase: job.phase, objects: job.objects, bytes: job.bytes, databases: job.databases })
    const exists = await env.DB.withSession('first-primary').prepare("SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1").first()
    if (!exists) {
      if (body.action !== 'prepare' && body.action !== 'upload') return reply({ phase: 'empty' })
      if (!env.FILES || !env.BACKUPS || (await env.FILES.list({ limit: 1 })).objects.length) throw new Error('Need empty storage')
      return await transfer(env, install, body.action === 'prepare' ? {} : body)
    }
    if (!['begin', 'retry', 'prepare'].includes(body.action)) throw new Error('Catalog already exists')
    await begin(env, install)
    return reply({ phase: 'files' })
  } catch {
    // Do not return D1 errors, object keys or signed upload URLs to the installer.
    return reply({ phase: 'rejected' })
  }
}
