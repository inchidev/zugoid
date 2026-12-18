import { fieldColumn } from '../../shared/data-store'
import type { DatabaseFieldDTO } from '../../shared/types'
import type { ZugoidEnv } from '../../workers/env'
import { databaseFieldConfig } from './database-data'
export async function insertDatabaseField(env: ZugoidEnv, field: DatabaseFieldDTO, actorId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO database_fields
     (id, database_id, name, type, slot, config_json, position, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(field.id, field.databaseId, field.name, field.type, fieldColumn(field.id), databaseFieldConfig(field), field.position, actorId, field.createdAt, field.updatedAt).run()
}
