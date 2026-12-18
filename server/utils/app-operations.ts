import { spaceSql } from '../../shared/spaces'
import { z } from 'zod'
import { authorize, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import type { DatabaseItemDTO } from '../../shared/types'
import { nowIso } from '../../shared/ids'
import { sha256Hex } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { signalDataChanged } from '../../workers/data-events'
import { fail } from './cf'
import { runIsolated } from './app-isolate'
import { readAppPackage } from './app-releases'
import { activeAppSpec } from './gadget-runtime'
import { getGadgetDetail, canUseGadgets, canManageGadgets } from './gadget-catalog'
import { databaseItemMatchesView } from './database-views'
import { detachedTable, openTable } from './data-store'
import { createRecord, readRecords, updateRecord } from './record-service'
import { writeAudit } from './messages'

const handlerOptions = {
  handler: z.string().max(40).optional(),
  input: z.record(z.string(), z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()])).optional(),
}
const target = { appId: z.string().min(1), deployment: z.number().int().positive() }
export const appReadSchema = z.object({
  ...target, ...handlerOptions, source: z.string().optional(), page: z.number().int().positive().max(10000000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
}).strict()
export const appWriteSchema = z.object({
  ...target, ...handlerOptions, source: z.string(), action: z.enum(['create', 'update', 'trash']),
  requestId: z.string().min(1).max(100).optional(), recordId: z.string().min(1).max(200).optional(),
  version: z.number().int().positive().optional(), title: z.string().trim().min(1).max(500).optional(),
  values: z.record(z.string(), z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()])).optional(),
}).strict()
const actorOf = (authorization: AuthorizationContext) => ({
  user: { id: authorization.principal.id }, serverId: authorization.serverId, roleId: authorization.principal.roleId, authorization,
})

export async function listInstalledApps(env: ZugoidEnv, auth: AuthorizationContext) {
  authorize(auth, ServerAction.readRecords)
  const actor = actorOf(auth)
  if (!canUseGadgets(actor)) fail(403, 'forbidden', 'Missing App access')
  const all = canManageGadgets(actor) || (auth.principal.isOwner && !auth.delegation)
  const installed = await env.DB.prepare(`SELECT v.gadget_id AS appId,v.name,v.version AS deployment FROM gadget_versions v
    JOIN gadgets g ON g.id=v.gadget_id AND g.published_version=v.version WHERE json_extract(v.spec_json,'$.release') IS NOT NULL
    AND g.space_id IN (${spaceSql(auth)}) AND (? OR EXISTS (SELECT 1 FROM grants WHERE gadget_version_id=v.id AND role_id=?))`)
    .bind(Number(all), actor.roleId).all<{ appId: string; name: string; deployment: number }>()
  return installed.results
}

export async function appSelection(env: ZugoidEnv, auth: AuthorizationContext, app: string, version: number, preview: boolean) {
  const actor = actorOf(auth)
  const draft = preview ? await getGadgetDetail(env, actor, app) : null
  if (draft && draft.draftRevision !== version) fail(409, 'stale_gadget', 'Reopen Preview')
  const spec = draft?.draftSpec ?? await activeAppSpec(env, actor, app, version)
  return { spec, pkg: await readAppPackage(env, app, spec) }
}

type Call = z.infer<typeof appReadSchema> | z.infer<typeof appWriteSchema>
export async function callApp(env: ZugoidEnv, auth: AuthorizationContext, input: Call, preview = false): Promise<unknown> {
  const { appId, deployment } = input
  const { spec, pkg } = await appSelection(env, auth, appId, deployment, preview)
  if (!preview) authorize(auth, ServerAction.readRecords)
  if (input.handler !== undefined) {
    const handler = pkg.handlers?.find(h => h.name === input.handler)
    if (!handler) fail(404, 'app_handler', 'Unknown handler')
    const writing = 'action' in input
    if (writing ? preview || handler.write?.source !== input.source || handler.write?.action !== input.action : handler.write || input.source)
      fail(403, 'app_denied', 'Handler does not allow this operation')
    if (writing) authorize(auth, ServerAction.writeRecords)
    const data: Record<string, unknown> = Object.create(null)
    let size = 0
    for (const key of handler.reads) {
      const page = await performAppCall(env, auth, { appId, deployment, source: key }, preview, spec, pkg)
      if (!('records' in page) || page.nextPage) fail(413, 'app_input', 'Handler requires a View with at most 100 rows')
      size += JSON.stringify(page.records).length
      if (size > 512000) fail(413, 'app_input', 'Use a smaller View')
      data[key] = page.records
    }
    const output = await runIsolated(handler.code, { input: input.input ?? {}, data })
    if (!writing) return output
    // The guest cannot choose the capability, row version or replay key.
    const patch = appWriteSchema.pick({ title: true, values: true }).safeParse(output)
    if (!patch.success) fail(422, 'app_result', 'Return a title and/or values')
    return callApp(env, auth, { appId, deployment, source: input.source, action: input.action, recordId: input.recordId,
      version: input.version, requestId: input.requestId, ...patch.data }, preview)
  }
  return performAppCall(env, auth, input, preview, spec, pkg)
}

async function performAppCall(env: ZugoidEnv, auth: AuthorizationContext, input: Call, preview: boolean,
  spec: import('../../shared/gadgets').GadgetSpec, pkg: import('../../shared/app-package').AppPackage) {
  const { appId, deployment, source } = input
  if (source === undefined && !('action' in input)) {
    const resources = pkg.resources.map(({ key, fields }) => {
      const b = spec.bindings.find(binding => binding.id === key)!
      return { source: key, fields, operations: [...b.operations, ...(b.trash ? ['trash'] : [])] }
    })
    return pkg.handlers?.length ? { resources, handlers: pkg.handlers.map(({ name, reads, write }) => ({ name, reads, write })) } : resources
  }
  const b = spec.bindings.find(binding => binding.id === source)
  const resource = pkg.resources.find(r => r.key === source)
  if (!b || !resource) fail(403, 'app_denied', 'Unknown App resource')
  const { databaseId, viewId } = b.source
  const columns = resource.fields.map((f, i) => [f.name, b.fieldIds[i]!] as const)
  const project = (row: DatabaseItemDTO) => ({
    id: row.id, title: row.title, version: row.version,
    values: Object.fromEntries(columns.map(([name, id]) => [name, row.values[id] ?? null])),
  })
  if (!('action' in input)) {
    const { page = 1, pageSize = 100 } = input
    if (preview) {
      const rows = resource.examples ?? []
      return { total: rows.length, nextPage: page * pageSize < rows.length ? page + 1 : null,
        records: rows.map((row, i) => ({ ...row, id: 'sample-' + i, version: 1 })).slice((page - 1) * pageSize, page * pageSize) }
    }
    const data = await readRecords(env, auth, databaseId, page, { viewId, pageSize })
    return { records: data.items.map(project), total: data.total, nextPage: data.nextPage }
  }
  const { action, title, recordId, version } = input
  if (preview || !(action === 'trash' ? b.trash : b.operations.includes(action))) fail(403, 'app_denied', 'Action unavailable in this App')
  authorize(auth, ServerAction.writeRecords)
  const map = new Map(columns)
  const values = Object.fromEntries(Object.entries(input.values ?? {}).map(([name, v]) => {
    const id = map.get(name)
    if (!id) fail(403, 'app_denied', 'Unknown App field')
    return [id, v]
  }))
  let result
  if (action === 'create') {
    if (!input.requestId || !title) fail(400, 'bad_request', 'Provide title and a stable requestId')
    const requestId = 'app:' + await sha256Hex(JSON.stringify([appId, source, auth.principal.id, input.requestId]))
    const item = await createRecord(env, auth, databaseId, { title, values, requestId })
    result = { id: item.id }
  } else {
    if (!recordId || !version || await detachedTable(env, recordId) !== databaseId ||
      !await databaseItemMatchesView(env, databaseId, viewId, recordId)) fail(409, 'app_denied', 'Select a current Data row in this View')
    if (action === 'trash') {
      authorize(auth, ServerAction.manageData)
      const db = await openTable(env, databaseId, [])
      if (!await db.transition(databaseId, recordId, version, 'trash', nowIso())) fail(409, 'stale_record', 'Reload the changed record')
      void signalDataChanged(env, 'item', recordId, databaseId)
    } else {
      await updateRecord(env, auth, recordId, { title, values, version })
    }
    result = { id: recordId }
  }
  await writeAudit(env, { serverId: auth.serverId, actorId: auth.principal.id, action: 'app.' + action, targetType: 'gadget', targetId: appId,
    meta: { deployment, source, recordId: result.id }, authorization: auth })
  return result
}
