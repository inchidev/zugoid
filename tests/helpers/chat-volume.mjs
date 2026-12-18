// Independent SQLite connection to the same Server while the catalog imports.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
const db = new DatabaseSync(workerData.core)
db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL')
const write = db.prepare("INSERT INTO messages(id,channel_id,author_id,content,created_at) VALUES(?,'general',?,?,?)")
const read = db.prepare("SELECT id,content FROM messages WHERE channel_id='general' AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 50")
const times = []
function sample() {
  const start = performance.now()
  const id = randomUUID()
  write.run(id, workerData.actor, 'Load test ' + times.length, new Date().toISOString())
  if (!read.all().some(row => row.id === id)) throw Error('Chat insert is missing from the latest page')
  times.push(performance.now() - start)
}
sample()
parentPort.postMessage('ready')
const timer = setInterval(sample, 200)
parentPort.once('message', () => {
  clearInterval(timer)
  db.close()
  times.sort((a, b) => a - b)
  const percentile = p => Number(times[Math.floor((times.length - 1) * p)].toFixed(2))
  parentPort.postMessage({ messages: times.length, p50ms: percentile(.5), p95ms: percentile(.95), p99ms: percentile(.99), maxMs: percentile(1) })
})
