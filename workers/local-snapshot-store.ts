import { decoder, encoder } from '../shared/snapshot-store'

// Basic storage has no R2 binding. Keep recovery blocks in the dedicated
// backup DO, separate from both the live KV namespace and the Server D1.
// Split large blocks so a single SQL row never approaches the row size limit.
export class LocalSnapshotStore {
  constructor(private storage: DurableObjectStorage) {
    storage.sql.exec('CREATE TABLE IF NOT EXISTS backup_parts (path TEXT, part INTEGER, bytes BLOB NOT NULL, PRIMARY KEY(path,part)) WITHOUT ROWID')
  }

  list(prefix: string, cursor = '') {
    const paths = this.storage.sql.exec<{ path: string }>(
      'SELECT path FROM backup_parts WHERE part=0 AND path>? AND path<? ORDER BY path LIMIT 101',
      cursor || prefix, prefix + '~',
    ).toArray().map(row => row.path)
    return { ids: paths.slice(0, 100).map(path => path.slice(prefix.length, -5)), cursor: paths.length > 100 ? paths[99] : undefined }
  }
  read(path: string) {
    const info = this.head(path)
    if (!info) return null
    const data = new Uint8Array(info.size)
    let offset = 0
    for (const row of this.storage.sql.exec<{ bytes: ArrayBuffer }>('SELECT bytes FROM backup_parts WHERE path=? ORDER BY part', path)) {
      data.set(new Uint8Array(row.bytes), offset)
      offset += row.bytes.byteLength
    }
    return data
  }
  head(path: string) {
    const row = this.storage.sql.exec<{ size: number }>('SELECT sum(length(bytes)) AS size FROM backup_parts WHERE path=? GROUP BY path', path).toArray()[0]
    return row ?? null
  }
  get(path: string) {
    const bytes = this.read(path)
    return bytes && { text: () => decoder.decode(bytes) }
  }
  delete(path: string) { this.storage.sql.exec('DELETE FROM backup_parts WHERE path=?', path) }
  // Same call shape as R2. The caller has already hashed these exact bytes.
  put(path: string, input: string | Uint8Array, _options?: { sha256: string }) {
    const data = typeof input === 'string' ? encoder.encode(input) : input
    const size = 512 * 1024
    this.storage.transactionSync(() => {
      this.delete(path)
      for (let i = 0; i < data.length; i += size)
        this.storage.sql.exec('INSERT INTO backup_parts VALUES (?,?,?)', path, i / size, data.slice(i, i + size))
    })
    return { size: data.length }
  }
}
