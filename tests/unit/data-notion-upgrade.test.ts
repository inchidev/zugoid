import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { INIT_SQL } from '../../server/utils/db'
import { dataEnv } from '../helpers/data-env'
import { hasDocumentContent, sanitizeDocumentHtml } from '../../server/utils/document-content'
import { createItem, getItem, updateItem } from '../../server/utils/item-service'
import { createTable } from '../../server/utils/table-service'
import { createRecord, updateRecord } from '../../server/utils/record-service'
import { loadDatabasePage } from '../../server/utils/database-views'
import { uploadItemAttachment, deleteItemAttachment } from '../../server/utils/item-attachments'
import { listMedia } from '../../server/utils/media'
import { loadCanvas } from '../../server/utils/data-resources'
import { connectCanvasNodes, createCanvasNode, deleteCanvasNode, getCanvas, updateCanvasNode } from '../../server/utils/canvas-service'
import { listDataReferences } from '../../server/utils/data-references'
import { searchData } from '../../server/utils/data-search'
import { applyServerRealtimeEvent } from '../../app/utils/server-realtime'
import { ALL_PERMISSIONS } from '../../shared/permissions'
import type { AuthorizationContext } from '../../shared/authorization'
import type { ServerMembership } from '../../server/utils/channel-access'
import type { ZugoidEnv } from '../../workers/env'

function memoryR2() {
  const store = new Map<string, Uint8Array>()
  return {
    async put(key: string, value: Uint8Array | ArrayBuffer | ReadableStream) {
      const bytes = value instanceof Uint8Array
        ? value
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(await new Response(value).arrayBuffer())
      store.set(key, bytes)
      return { key, size: bytes.byteLength, httpEtag: '"etag"' }
    },
    async get(key: string) {
      const bytes = store.get(key)
      if (!bytes) return null
      return {
        body: new Response(bytes).body,
        size: bytes.byteLength,
        httpEtag: '"etag"',
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }
    },
    async head(key: string) {
      const bytes = store.get(key)
      return bytes ? { size: bytes.byteLength } : null
    },
    async delete(key: string) {
      store.delete(key)
    },
    store,
  }
}

describe('Core Notion Data upgrade', () => {
  let db: DatabaseSync
  let env: ZugoidEnv
  let r2: ReturnType<typeof memoryR2>

  const serverId = '00000000-0000-4000-8000-000000000001'
  const auth: AuthorizationContext = {
    serverId,
    principal: { id: 'owner', kind: 'human', roleId: 'owner', roleName: 'Owner', permissions: ALL_PERMISSIONS, isOwner: true },
    credential: { kind: 'session' },
  }
  const member: ServerMembership = {
    serverId,
    user: { id: 'owner', username: 'owner', displayName: 'Owner', avatarUrl: null, kind: 'human', status: 'active' } as ServerMembership['user'],
    authorization: auth,
  } as ServerMembership

  beforeEach(() => {
    vi.stubGlobal('createError', createError)
    db = new DatabaseSync(':memory:')
    db.exec(INIT_SQL)
    db.exec(`
      INSERT INTO roles(id,key,name,permissions_bitmask) VALUES('owner','owner','Owner',${ALL_PERMISSIONS});
      INSERT INTO users(id,display_name,status,role_id,joined_at) VALUES('owner','Owner','active','owner','2026-11-04');
      INSERT INTO server_identity(singleton,id) VALUES(1,'${serverId}');
      INSERT INTO server(id,name,owner_id) VALUES('${serverId}','Test','owner');
    `)
    r2 = memoryR2()
    env = { ...dataEnv(db), FILES: r2 as unknown as R2Bucket } as ZugoidEnv
  })

  afterEach(() => {
    db.close()
    vi.unstubAllGlobals()
  })

  it('allows safe images and Notion blocks in document HTML while stripping unsafe schemes', () => {
    const clean = sanitizeDocumentHtml(`
      <p>Hello <mark>world</mark></p>
      <img src="/api/item-files/att-1" alt="Screen" />
      <img src="javascript:alert(1)" alt="Bad" />
      <img src="data:image/svg+xml,<svg/>" alt="BadData" />
      <ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked /></label><div>Done</div></li></ul>
      <div data-callout data-callout-color="blue"><p>Note</p></div>
      <details data-toggle open><summary>More</summary><div data-toggle-body><p>Hidden</p></div></details>
      <table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>
    `)
    expect(clean).toContain('<img src="/api/item-files/att-1" alt="Screen"')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('data:image/svg+xml')
    expect(clean).toContain('data-type="taskList"')
    expect(clean).toContain('data-callout-color="blue"')
    expect(clean).toContain('<details data-toggle open>')
    expect(clean).toContain('<table>')
  })

  it('distinguishes empty editor markup from text and embedded content', () => {
    expect(hasDocumentContent('<p>&nbsp;<br></p>')).toBe(false)
    expect(hasDocumentContent('<p><strong>Page title</strong></p>')).toBe(true)
    expect(hasDocumentContent('<section data-zugoid-embed="database"></section>')).toBe(true)
  })

  it('binds uploaded images to an Item, exposes them in Media From Data, and queues R2 cleanup on delete', async () => {
    const page = await createItem(env, auth, { title: 'Design Spec', cover: 'gradient:dusk', fullWidth: true })
    expect(page.cover).toBe('gradient:dusk')
    expect(page.fullWidth).toBe(true)

    // Minimal valid PNG header bytes
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])
    const att = await uploadItemAttachment(env, member, page.id, {
      filename: 'mockup.png',
      contentType: 'image/png',
      bytes: pngBytes,
      width: 800,
      height: 600,
    })
    expect(att.url).toBe(`/api/item-files/${att.id}`)
    expect(att.contentType).toBe('image/png')

    const detail = await getItem(env, auth, page.id)
    expect(detail.attachments).toHaveLength(1)
    expect(detail.attachments[0]?.id).toBe(att.id)

    const dataMedia = await listMedia(env, member, 'data')
    expect(dataMedia.items).toHaveLength(1)
    expect(dataMedia.items[0]?.item).toMatchObject({ id: page.id, title: 'Design Spec', kind: 'page' })

    await deleteItemAttachment(env, member, att.id)
    const queued = db.prepare('SELECT COUNT(*) AS n FROM file_deletions').get() as { n: number }
    expect(queued.n).toBe(1)
  })

  it('supports media database fields, ad-hoc filters/sorts, system sorts, and canvas node search/resolution', async () => {
    const table = await createTable(env, auth, {
      name: 'Assets',
      fields: [
        { name: 'Status', type: 'select', options: ['Draft', 'Ready'] },
        { name: 'Preview', type: 'media' },
      ],
    })
    const statusField = table.fields.find(f => f.name === 'Status')!
    const mediaField = table.fields.find(f => f.name === 'Preview')!

    const rec = await createRecord(env, auth, table.id, { title: 'Hero Banner', values: { [statusField.id]: 'Ready' } })
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4])
    const att = await uploadItemAttachment(env, member, rec.id, { filename: 'hero.png', bytes: pngBytes })
    await updateRecord(env, auth, rec.id, { version: rec.version, values: { [mediaField.id]: [att.id] } })
    await updateItem(env, auth, rec.id, { version: rec.version + 1, content: '<p>Notes inside record</p>', icon: '🎨' })

    const page = await loadDatabasePage(env, table.id, {
      page: 1,
      pageSize: 20,
      authorization: auth,
      adHocFilters: [{ fieldId: statusField.id, operator: 'equals', value: 'Ready' }],
      adHocSorts: [{ fieldId: 'updatedAt', direction: 'desc' }],
    })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.icon).toBe('🎨')
    expect(page.items[0]?.hasContent).toBe(true)
    expect(page.attachments?.[att.id]?.filename).toBe('hero.png')

    // Canvas with a live linked item card + searchable sticky note
    const canvasItem = await createItem(env, auth, { title: 'Architecture Board', kind: 'canvas' })
    db.prepare(`INSERT INTO canvas_nodes(id, canvas_id, kind, content, x, y, width, height, color, meta_json, version, created_by)
      VALUES('n1', ?, 'note', 'UniqueQuantumKeyword', 10, 20, 240, 144, 'orange', '{}', 1, 'owner'),
            ('n2', ?, 'item', '', 300, 20, 280, 120, 'neutral', ?, 1, 'owner')`)
      .run(canvasItem.id, canvasItem.id, JSON.stringify({ targetItemId: rec.id }))

    const loaded = await loadCanvas(env, canvasItem.id, auth)
    expect(loaded.nodes).toHaveLength(2)
    const itemCard = loaded.nodes.find(n => n.id === 'n2')
    expect(itemCard?.meta.resolved?.title).toBe('Hero Banner')

    const hits = await searchData(env, auth, 'UniqueQuantumKeyword')
    expect(hits.some(hit => hit.id === canvasItem.id)).toBe(true)
  })

  it('auto-syncs @mentions in page content to data_references backlinks', async () => {
    const targetPage = await createItem(env, auth, { title: 'Target Wiki' })
    const table = await createTable(env, auth, { name: 'Roadmap', fields: [] })
    const sourcePage = await createItem(env, auth, {
      title: 'Overview',
      content: `<p>See <span data-type="mention" data-id="item:${targetPage.id}">@Target Wiki</span> and <span data-type="mention" data-id="database:${table.id}">@Roadmap</span></p>`,
    })

    const refs = await listDataReferences(env, auth, 'item', targetPage.id)
    expect(refs.incoming.some(hit => hit.type === 'item' && hit.id === sourcePage.id)).toBe(true)

    const dbRefs = await listDataReferences(env, auth, 'database', table.id)
    expect(dbRefs.incoming.some(hit => hit.type === 'item' && hit.id === sourcePage.id)).toBe(true)
  })

  it('supports canvas service CRUD, embedded database nodes, and board grouping by checkbox & person', async () => {
    const table = await createTable(env, auth, {
      name: 'Sprint Board',
      fields: [
        { name: 'Done', type: 'boolean' },
        { name: 'Owner', type: 'person' },
      ],
    })
    const doneField = table.fields.find(f => f.name === 'Done')!
    const ownerField = table.fields.find(f => f.name === 'Owner')!

    await createRecord(env, auth, table.id, { title: 'Shipped item', values: { [doneField.id]: true, [ownerField.id]: ['owner'] } })
    await createRecord(env, auth, table.id, { title: 'Open item', values: { [doneField.id]: false, [ownerField.id]: [] } })

    // Create a board view grouped by Checkbox and another grouped by Person
    db.prepare(`INSERT INTO database_views(id, database_id, name, layout, config_json, position, version, created_by)
      VALUES('v-bool', ?, 'By Done', 'board', ?, 1024, 1, 'owner'),
            ('v-person', ?, 'By Owner', 'board', ?, 2048, 1, 'owner')`)
      .run(
        table.id, JSON.stringify({ groupFieldId: doneField.id }),
        table.id, JSON.stringify({ groupFieldId: ownerField.id }),
      )

    const boolBoard = await loadDatabasePage(env, table.id, { viewId: 'v-bool', page: 1, pageSize: 20, authorization: auth, groupPages: {} })
    expect(boolBoard.view.layout).toBe('board')
    expect(boolBoard.groupCounts).toMatchObject({ true: 1, false: 1 })

    const personBoard = await loadDatabasePage(env, table.id, { viewId: 'v-person', page: 1, pageSize: 20, authorization: auth, groupPages: {} })
    expect(personBoard.view.layout).toBe('board')
    expect(personBoard.groupCounts).toMatchObject({ owner: 1, '': 1 })

    // Canvas service CRUD + embedded database node resolution
    const canvas = await createItem(env, auth, { title: 'Planning Canvas', kind: 'canvas' })
    const note = await createCanvasNode(env, auth, canvas.id, { kind: 'note', content: 'Idea', x: 0, y: 0, color: 'orange' })
    const dbNode = await createCanvasNode(env, auth, canvas.id, { kind: 'database', x: 300, y: 0, meta: { targetDatabaseId: table.id } })
    expect(dbNode.meta.resolved?.title).toBe('Sprint Board')
    expect(dbNode.meta.resolved?.databaseId).toBe(table.id)

    const updated = await updateCanvasNode(env, auth, note.id, { content: 'Updated idea', version: note.version })
    expect(updated.version).toBe(2)
    expect(updated.content).toBe('Updated idea')

    const edge = await connectCanvasNodes(env, auth, canvas.id, { fromNodeId: note.id, toNodeId: dbNode.id, label: 'tracks' })
    expect(edge.label).toBe('tracks')

    const full = await getCanvas(env, auth, canvas.id)
    expect(full.nodes).toHaveLength(2)
    expect(full.edges).toHaveLength(1)

    await deleteCanvasNode(env, auth, note.id)
    const afterDelete = await getCanvas(env, auth, canvas.id)
    expect(afterDelete.nodes).toHaveLength(1)
  })

  it('invalidates relevant TanStack Query caches on data.changed realtime events', () => {
    const invalidated: unknown[][] = []
    const cache = {
      getQueriesData: () => [],
      getQueryData: () => undefined,
      setQueryData: () => undefined,
      setQueriesData: () => undefined,
      removeQueries: () => undefined,
      invalidateQueries: async ({ queryKey }: { queryKey?: unknown[] }) => {
        if (queryKey) invalidated.push(queryKey)
      },
    }
    applyServerRealtimeEvent(cache as never, { t: 'data.changed', kind: 'canvas', id: 'c1' })
    expect(invalidated).toContainEqual(['data-resources'])
    expect(invalidated).toContainEqual(['canvas', 'c1'])
    expect(invalidated).toContainEqual(['item', 'c1'])

    invalidated.length = 0
    applyServerRealtimeEvent(cache as never, { t: 'data.changed', kind: 'item', id: 'r1', databaseId: 'db1' })
    expect(invalidated).toContainEqual(['data-resources'])
    expect(invalidated).toContainEqual(['item', 'r1'])
    expect(invalidated).toContainEqual(['database', 'db1'])
    expect(invalidated).toContainEqual(['embedded-table'])
  })
})
