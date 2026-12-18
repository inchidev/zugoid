import { archiveKey, signPart, verifyPart } from './data-archive-signature'
import type { DataArchiveIndex } from './data-archive'
import { createTarStream, textEntry, type TarEntry } from '../server/utils/backup-format'

export type Blocks = { pages: string[]; tail: string[] }
export const blocks = (): Blocks => ({ pages: [], tail: [] })
export type FileRecord = {
  key: string; size: number; etag: string; uploadedAt: string
  httpMetadata?: unknown; customMetadata?: unknown; storageClass?: string; content: Blocks
}
export type DatabaseRecord = {
  archive: string; storeId: string; catalog: string; tables: string[]; content: Blocks
}
export type Snapshot = {
  update?: import('./server-updates').SnapshotUpdate
  format: 1; serverId: string; version: string; id: string; createdAt: string
  core: Blocks; tables: number; rows: number; databases: DatabaseRecord[]
  files: string[]; objects: number; bytes: number; added: number
}
export const snapshotPrefix = (serverId: string) => 'servers/' + serverId + '/incremental/v1/'
export const encoder = new TextEncoder()
export const decoder = new TextDecoder('utf-8', { fatal: true })
export async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export type ReadObject = (path: string) => Promise<Uint8Array<ArrayBuffer>>

// Only a signed root can authorize reads. Each subsequent edge names the
// SHA-256 of its child, including the metadata pages and the SQL fragments.
export async function readSnapshot(read: ReadObject, serverId: string, id: string, secret: string) {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('Invalid snapshot ID')
  const key = await archiveKey(secret)
  const root = JSON.parse(decoder.decode(await read('snapshots/' + id + '.json')))
  if (!await verifyPart(key, 'snapshot:' + serverId + ':' + id, -2, root)) throw new Error('Invalid snapshot signature')
  const snapshot: Snapshot = JSON.parse(root.payload)
  if (snapshot.format !== 1 || snapshot.serverId !== serverId || snapshot.id !== id) throw new Error('Wrong snapshot')
  async function block(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid block ID')
    const bytes = await read('blocks/' + hash)
    if (await digest(bytes) !== hash) throw new Error('Corrupt snapshot block ' + hash)
    return bytes
  }
  async function* hashes(list: Blocks): AsyncGenerator<string> {
    for (const page of list.pages) yield* JSON.parse(decoder.decode(await block(page)))
    yield* list.tail
  }
  // Backup lists consist of full 256-hash pages and a tail. Data seals
  // its final short page too. Seek without reading every preceding block.
  let cachedPage: { hash: string; items: string[] } | undefined
  async function at(list: Blocks, index: number): Promise<string | undefined> {
    const page = list.pages[Math.floor(index / 256)]
    if (page) {
      if (cachedPage?.hash !== page) cachedPage = { hash: page, items: JSON.parse(decoder.decode(await block(page))) }
      if (index % 256 >= cachedPage.items.length && page !== list.pages.at(-1)) throw new Error('Short snapshot index')
      return cachedPage.items[index % 256]
    }
    return list.tail[index - list.pages.length * 256]
  }
  async function* catalog() {
    for await (const hash of hashes(snapshot.core)) yield await block(hash)
  }
  async function* files(): AsyncGenerator<FileRecord> {
    for (const shard of snapshot.files) {
      const pages: Blocks = JSON.parse(decoder.decode(await block(shard)))
      for await (const page of hashes(pages)) yield* JSON.parse(decoder.decode(await block(page)))
    }
  }
  function body(file: FileRecord) {
    const iterator = hashes(file.content)
    let length = 0
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iterator.next()
        if (next.done) {
          if (length !== file.size) throw new Error('Incomplete snapshot file')
          controller.close()
          return
        }
        const bytes = await block(next.value)
        length += bytes.byteLength
        controller.enqueue(bytes)
      },
    })
  }
  async function* entries(onlyStore?: string): AsyncGenerator<TarEntry> {
    const date = new Date(snapshot.createdAt)
    let offset = 0
    function append(entry: TarEntry) {
      offset += 512 + Math.ceil(entry.size / 512) * 512
      return entry
    }
    const update = snapshot.update
    if (update && update.scope !== 'full') {
      yield textEntry('README.txt', 'Same-Server update checkpoint. Keep the original files, bindings and Data databases. Restore SQL fragments in order for a core rollback.', date)
      yield textEntry('manifest.json', JSON.stringify({ schemaVersion: 2, product: 'zugoid', createdAt: snapshot.createdAt, update,
        database: update.scope === 'core' ? { format: 'ordered-sql-fragments-v1', path: 'database/' } : undefined }), date)
      let n = 0
      for await (const hash of hashes(snapshot.core)) {
        const sql = await block(hash)
        yield { path: 'database/' + String(++n).padStart(6, '0') + '-000001.sql', size: sql.length, modifiedAt: date, body: sql }
      }
      yield textEntry('summary.json', JSON.stringify({ scope: update.scope, completedAt: snapshot.createdAt, tables: snapshot.tables, databaseRows: snapshot.rows, r2Objects: 0, r2Bytes: 0 }), date)
      return
    }
    const index: DataArchiveIndex[] = []
    yield append(textEntry('README.txt', onlyStore ? 'Signed Data database export' : 'Restore database/*.sql in order, then signed Data snapshots and r2/*.bin by their adjacent JSON keys.', date))
    yield append(textEntry('manifest.json', JSON.stringify({
      schemaVersion: 1, product: 'zugoid', createdAt: snapshot.createdAt, zugoidVersion: snapshot.version,
      database: onlyStore ? undefined : { format: 'ordered-sql-fragments-v1', path: 'database/' },
      data: { format: 'signed-sqlite-parts-v1', path: 'data/' },
      r2: onlyStore ? undefined : { format: 'numbered-object-pairs-v1', path: 'r2/' },
    }), date))
    if (!onlyStore) {
      let number = 0
      for await (const hash of hashes(snapshot.core)) {
        const sql = await block(hash)
        yield append({ path: 'database/' + String(++number).padStart(6, '0') + '-000001.sql', size: sql.length, modifiedAt: date, body: sql })
      }
    }
    for (const db of snapshot.databases) {
      if (onlyStore && onlyStore !== db.storeId) continue
      const { archive, storeId, catalog, tables } = db
      const start = offset, sizes: number[] = []
      for await (const hash of hashes(db.content)) {
        const signed = await signPart(key, archive, sizes.length, decoder.decode(await block(hash)))
        const entry = textEntry('data/' + archive + '/' + String(sizes.length).padStart(8, '0') + '.json', JSON.stringify(signed), date)
        sizes.push(entry.size)
        yield append(entry)
      }
      const ticket = await signPart(key, archive, -1, JSON.stringify({ archive, storeId, catalog, tables, serverId, createdAt: snapshot.createdAt, parts: sizes.length }))
      index.push({ start, sizes, ticket })
      yield append(textEntry('data/' + archive + '/manifest.json', JSON.stringify(ticket), date))
    }
    if (onlyStore && !index.length) throw new Error('Database missing from snapshot')
    let r2Objects = 0, r2Bytes = 0
    if (!onlyStore) {
      for await (const file of files()) {
        const path = 'r2/' + String(++r2Objects).padStart(8, '0')
        r2Bytes += file.size
        yield append(textEntry(path + '.json', JSON.stringify({ ...file, content: undefined }), date))
        yield append({ path: path + '.bin', modifiedAt: date, size: file.size, body: body(file) })
      }
      if (snapshot.objects !== r2Objects || snapshot.bytes !== r2Bytes) throw new Error('Incomplete snapshot inventory')
    }
    const dataIndexOffset = offset
    yield textEntry('data/index.json', JSON.stringify(index), date)
    yield textEntry('summary.json', JSON.stringify({ dataIndexOffset, completedAt: snapshot.createdAt, tables: onlyStore ? 0 : snapshot.tables, databaseRows: onlyStore ? 0 : snapshot.rows, r2Objects, r2Bytes }), date)
  }
  // Traversal for offline mark-and-sweep. Metadata pages are always fetched
  // through block(), so a corrupt page cannot hide a live child.
  async function* payloads() {
    yield* hashes(snapshot.core)
    for (const db of snapshot.databases) yield* hashes(db.content)
    for await (const file of files()) yield* hashes(file.content)
  }
  return { snapshot, files, body, payloads, block, at, catalog, archive: (storeId?: string) => createTarStream(entries(storeId)) }
}
