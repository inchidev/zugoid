import type { AuthorizationContext } from '../../shared/authorization'
import type { GadgetBinding } from '../../shared/gadgets'
import type { ZugoidEnv } from '../../workers/env'
import { readLimitedStream } from '../../workers/inbound-email-signature'
import { fail } from './cf'
import { loadDatabasePage } from './database-views'
import { previewWebAppArtifact, readPublishedWebArtifact } from './factory-builds'
import { requirePublishedWebApp } from './gadget-runtime'
import type { Membership } from './guards'

export type WebAppSelection = { version: number; preview?: { project: string; build: string } }

export async function resolveWebApp(env: ZugoidEnv, actor: Membership, app: string, selection: WebAppSelection) {
  if (selection.preview) {
    return previewWebAppArtifact(env, actor, app, selection.preview.project, selection.preview.build, selection.version)
  }
  const version = await requirePublishedWebApp(env, actor, app, selection.version)
  return { ...version, payload: await readPublishedWebArtifact(env, app, version) }
}

async function readSource(env: ZugoidEnv, binding: GadgetBinding, authorization?: AuthorizationContext) {
  const pageSize = 100
  const options = { viewId: binding.source.viewId, pageSize, authorization }
  const first = await loadDatabasePage(env, binding.source.databaseId, { ...options, page: 1 })
  if (first.total > 1000) fail(422, 'app_source_too_large', 'Use a Data View with at most 1,000 records.')
  const pages = [first]
  for (let page = 2; (page - 1) * pageSize < first.total; page++) {
    pages.push(await loadDatabasePage(env, binding.source.databaseId, { ...options, page }))
  }
  const fields = first.database.fields.filter(field => binding.fieldIds.includes(field.id))
  const records = pages.flatMap(page => page.items.map(item => ({
    title: item.title,
    values: Object.fromEntries(fields.map(field => [field.id, item.values[field.id] ?? null])),
  })))
  if (records.length !== first.total || pages.some(page => page.total !== first.total)) {
    fail(409, 'app_source_changed', 'The Data View changed during the calculation. Try again.')
  }
  return { id: binding.id, label: binding.label, database: first.database.name, fields: fields.map(({ id, name }) => ({ id, name })), records }
}

export async function runWebApp(env: ZugoidEnv, actor: Membership, app: string, selection: WebAppSelection, input: unknown) {
  const resolved = await resolveWebApp(env, actor, app, selection)
  if (!env.APP_WORKER_LOADER) fail(409, 'app_loader_missing', 'Connect a Worker Loader to run this App.')
  const sources = await Promise.all(resolved.spec.bindings.map(binding => readSource(env, binding, resolved.authorization)))
  const body = JSON.stringify({ input, sources })
  if (new TextEncoder().encode(body).byteLength > 1_000_000) fail(422, 'app_source_too_large', 'Reduce the records or fields in the App’s Data Views.')

  // A fresh isolate keeps one Member’s records out of another Member’s invocation.
  try {
    const worker = env.APP_WORKER_LOADER.load({
      compatibilityDate: '2026-09-28',
      mainModule: 'app.js',
      modules: { 'app.js': resolved.payload.worker },
      globalOutbound: null,
      limits: { cpuMs: 100, subRequests: 0 },
    })
    const result = await worker.getEntrypoint().fetch(new Request('https://app.zugoid.invalid/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    }))
    const bytes = await readLimitedStream(result.body, 256_000)
    if (!result.ok || !bytes.ok) fail(502, 'app_execution_failed', 'The App could not complete this request.')
    return { result: JSON.parse(new TextDecoder().decode(bytes.bytes)) as unknown }
  } catch {
    fail(502, 'app_execution_failed', 'The App could not complete this request.')
  }
}
