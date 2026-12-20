/// <reference types="@cloudflare/workers-types" />
import { drizzle } from 'drizzle-orm/d1'
import baselineSql from '../../drizzle/server-migrations/0000_baseline.sql?raw'
import customersTelegramSql from '../../drizzle/server-migrations/0001_customers_telegram.sql?raw'
import mediaSql from '../../drizzle/server-migrations/0002_media.sql?raw'
import scheduledConversationsSql from '../../drizzle/server-migrations/0003_scheduled_conversations.sql?raw'
import factoryBuildsSql from '../../drizzle/server-migrations/0004_factory_builds.sql?raw'
import browserBookmarksSql from '../../drizzle/server-migrations/0005_browser_bookmarks.sql?raw'
import personalResourcesSql from '../../drizzle/server-migrations/0006_personal_resources.sql?raw'
import dataNotionSql from '../../drizzle/server-migrations/0007_data_notion.sql?raw'
import dataStoresSql from '../../drizzle/server-migrations/0008_data_stores.sql?raw'
import attachmentOrderSql from '../../drizzle/server-migrations/0009_attachment_order.sql?raw'
import kitsSql from '../../drizzle/server-migrations/0010_kits.sql?raw'
import { schema } from '../../drizzle/schema'
import { isUuidV4 } from '../../shared/server-settings'
import { isOperatorManaged } from '../../shared/server-runtime'

export function getDb(d1: D1Database) {
  return drizzle(d1, { schema })
}

/** Convert Drizzle's migration markers into the format accepted by D1 exec. */
export function d1ExecSql(sql: string): string {
  return sql
    .split('--> statement-breakpoint')
    .map(statement => statement
      .split('\n')
      .filter(line => !line.trimStart().startsWith('--'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim())
    .filter(Boolean)
    .map(statement => statement.endsWith(';') ? statement : `${statement};`)
    .join('\n')
}

export const INIT_SQL = d1ExecSql([
  baselineSql,
  customersTelegramSql,
  mediaSql,
  scheduledConversationsSql,
  factoryBuildsSql,
  browserBookmarksSql,
  personalResourcesSql,
  dataNotionSql,
  dataStoresSql,
  attachmentOrderSql,
  kitsSql,
].join('\n--> statement-breakpoint\n'))

/** Bootstrap is only for an empty database. Deployed changes use D1 migrations. */
// An isolate serves one Server, so a schema that was present once stays
// present for the isolate's lifetime. Skipping the probes saves three D1 round
// trips on every public request.
const migratedDatabases = new WeakSet<D1Database>()

export async function ensureMigrated(db: D1Database, env?: { ZUGOID_RUNTIME?: string, SERVER_ID?: string }): Promise<boolean> {
  if (migratedDatabases.has(db)) return true
  const marker = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='server_schema'").first()
  if (!marker) {
    const existing = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations' LIMIT 1").first()
    // The standalone launcher applies migrations before serving requests.
    if (existing || isOperatorManaged(env)) throw new Error('This Server requires a fresh server-v2 database')
    await db.exec(INIT_SQL)
  }
  const schemaVersion = await db.prepare('SELECT version FROM server_schema WHERE id = 1').first<{ version: string }>()
  if (schemaVersion?.version !== 'server-v2') throw new Error('Unsupported Server schema')
  if (isUuidV4(env?.SERVER_ID)) {
    await db.prepare('INSERT INTO server_identity(singleton,id) VALUES (1,?) ON CONFLICT(singleton) DO NOTHING')
      .bind(env!.SERVER_ID!.toLowerCase()).run()
  }
  await Promise.all([
    db.prepare('SELECT kind FROM users LIMIT 1').first(),
    db.prepare('SELECT user_id FROM agents LIMIT 1').first(),
  ])
  migratedDatabases.add(db)
  return true
}

/** Read-only: the database carries the supported `server-v2` schema marker. */
export async function schemaCurrent(db: D1Database): Promise<boolean> {
  if (migratedDatabases.has(db)) return true
  try {
    const row = await db.prepare('SELECT version FROM server_schema WHERE id = 1').first<{ version: string }>()
    return row?.version === 'server-v2'
  }
  catch {
    return false
  }
}

export async function userCount(db: D1Database): Promise<number> {
  try {
    const row = await db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'active'").first<{ c: number }>()
    return row?.c ?? 0
  }
  catch {
    return 0
  }
}

export async function serverReady(db: D1Database): Promise<boolean> {
  try {
    return Boolean(await db.prepare("SELECT id FROM server LIMIT 1").first())
  }
  catch {
    return false
  }
}
