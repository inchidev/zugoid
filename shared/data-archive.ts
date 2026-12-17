type Signed = { payload: string; mac: string }
export type DataArchiveIndex = { start: number; sizes: number[]; ticket: Signed }
export type ArchiveDatabase = {
  archive: string; storeId: string; serverId: string; createdAt: string; tables: string[]; ticket: Signed
  offsets: number[]; bytes: number
}
export type RestoreStatus = { next: number; target: string; live: boolean; done: boolean }

const block = 512
const sizeOnDisk = (size: number) => block + Math.ceil(size / block) * block
const decoder = new TextDecoder('utf-8', { fatal: true })
const invalid = () => new Error('Choose a complete Zugoid TAR with separate Data snapshots.')

function header(bytes: Uint8Array, expected: string) {
  const field = (start: number, length: number) => decoder.decode(bytes.subarray(start, start + length)).split('\0')[0]!
  const size = field(124, 12)
  if (bytes.length !== block || field(0, 100) !== expected || !/^[0-7]+$/u.test(size)) throw invalid()
  return parseInt(size, 8)
}

async function entry(file: Blob, at: number, name: string, max: number) {
  if (!Number.isSafeInteger(at) || at < 0 || at % block) throw invalid()
  const size = header(new Uint8Array(await file.slice(at, at + block).arrayBuffer()), name)
  if (!size || size > max || at + block + size > file.size) throw invalid()
  return JSON.parse(await file.slice(at + block, at + block + size).text())
}

// The last entry has one header, one summary block, and two zero trailer blocks.
// Seek by offset. Never unpack SQL, attachments or another database in the browser.
export async function archiveDatabases(file: Blob): Promise<ArchiveDatabase[]> {
  if (file.size < 4 * block || file.size % block || new Uint8Array(await file.slice(-2 * block).arrayBuffer()).some(Boolean)) throw invalid()
  const { dataIndexOffset } = await entry(file, file.size - 4 * block, 'summary.json', block)
  const index: DataArchiveIndex[] = await entry(file, dataIndexOffset, 'data/index.json', 32 * 1024 * 1024)
  if (!Array.isArray(index)) throw invalid()
  return index.map(({ start, sizes, ticket }) => {
    const { archive, storeId, serverId, createdAt, tables, parts } = JSON.parse(ticket.payload)
    if (!Array.isArray(sizes) || !sizes.length || parts !== sizes.length || !Array.isArray(tables) ||
      !tables.every(name => typeof name === 'string') || ![archive, storeId, serverId, createdAt].every(s => typeof s === 'string') ||
      !Number.isSafeInteger(start) || start < 0 || start % block) throw invalid()
    const offsets = [start]
    for (const size of sizes) {
      if (!Number.isSafeInteger(size) || size <= 0 || size > 8_000_000) throw invalid()
      offsets.push(offsets.at(-1)! + sizeOnDisk(size))
    }
    if (offsets.at(-1)! > dataIndexOffset) throw invalid()
    return { archive, storeId, serverId, createdAt, tables, ticket, offsets, bytes: offsets.at(-1)! - start }
  })
}

export async function archiveBatch(file: Blob, db: ArchiveDatabase, first: number): Promise<Signed[]> {
  const start = db.offsets[first]!
  let end = first + 1
  while (end < db.offsets.length - 1 && end - first < 16 && db.offsets[end + 1]! - start <= 1_500_000) end++
  if (!Number.isSafeInteger(start) || !db.offsets[end]) throw invalid()
  const bytes = new Uint8Array(await file.slice(start, db.offsets[end]).arrayBuffer())
  const parts: Signed[] = []
  for (let i = first; i < end; i++) {
    const at = db.offsets[i]! - start
    const size = header(bytes.subarray(at, at + block), `data/${db.archive}/${String(i).padStart(8, '0')}.json`)
    if (sizeOnDisk(size) !== db.offsets[i + 1]! - db.offsets[i]!) throw invalid()
    const part = JSON.parse(decoder.decode(bytes.subarray(at + block, at + block + size)))
    if (typeof part?.mac !== 'string' || typeof part?.payload !== 'string') throw invalid()
    parts.push({ mac: part.mac, payload: part.payload })
  }
  return parts
}
