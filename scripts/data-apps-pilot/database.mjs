// Test-only database. No caller-supplied SQL, code, or physical table names.
import { DurableObject } from 'cloudflare:workers'

const columns = {
  orders: ['id', 'customer', 'revision', 'delivery'],
  lines: ['id', 'order_id', 'price', 'category'],
  receipts: ['id', 'request', 'result'],
  installation: ['id', 'epoch', 'manifest'],
}

export class PilotDatabase extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    ctx.storage.transactionSync(() => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, customer TEXT NOT NULL, revision INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS lines(
          id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
          price INTEGER NOT NULL CHECK(price >= 0), category INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS by_order ON lines(order_id);
        CREATE INDEX IF NOT EXISTS by_price ON lines(category, price, id);
        CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS installation(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER, manifest TEXT);
      `)
    })
  }

  current() {
    const [row] = this.sql.exec('SELECT epoch, manifest FROM installation').toArray()
    return row ? { epoch: row.epoch, app: JSON.parse(row.manifest) } : { epoch: 0 }
  }

  upgrade() {
    if (!this.sql.exec('PRAGMA table_info(orders)').toArray().some(field => field.name === 'delivery')) {
      this.sql.exec('ALTER TABLE orders ADD COLUMN delivery TEXT')
    }
  }

  activate(epoch, app) {
    return this.ctx.storage.transactionSync(() => {
      if (epoch !== this.current().epoch) return { error: 'stale_release' }
      if (app.fields.includes('delivery')) this.upgrade()
      this.sql.exec('INSERT OR REPLACE INTO installation VALUES (1, ?, ?)', epoch + 1, JSON.stringify(app))
      return this.current()
    })
  }

  edit({ epoch, key, revision, price, delivery }) {
    return this.ctx.storage.transactionSync(() => {
      const active = this.current()
      if (!active.app || active.epoch !== epoch) return { error: 'stale_release' }
      if (delivery !== undefined && !active.app.fields.includes('delivery')) return { error: 'field_denied' }
      const request = JSON.stringify([epoch, revision, price, delivery])
      const [prior] = this.sql.exec('SELECT request, result FROM receipts WHERE id=?', key).toArray()
      if (prior) return prior.request === request ? JSON.parse(prior.result) : { error: 'key_reused' }
      const updated = this.sql.exec('UPDATE orders SET revision=revision+1 WHERE id=1 AND revision=? RETURNING revision', revision).toArray()
      if (!updated.length) return { error: 'conflict' }
      if (delivery !== undefined) this.sql.exec('UPDATE orders SET delivery=? WHERE id=1', delivery)
      this.sql.exec('INSERT INTO lines(order_id,price,category) VALUES(1,?,0)', price)
      const result = { revision: updated[0].revision }
      this.sql.exec('INSERT INTO receipts VALUES(?,?,?)', key, request, JSON.stringify(result))
      return result
    })
  }

  // Insert a deterministic batch in SQLite. This isolates index/storage costs from HTTP parsing.
  seed({ start, count }) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT OR IGNORE INTO orders(id,customer,revision) VALUES(1,?,0)', 'Sample')
      this.sql.exec(`WITH RECURSIVE batch(i) AS (
          SELECT ? UNION ALL SELECT i+1 FROM batch WHERE i < ?
        ) INSERT INTO lines(id,order_id,price,category)
          SELECT i,1,(i*7919)%10000,i%20 FROM batch`, start, start + count - 1)
    })
    return { bytes: this.sql.databaseSize }
  }

  read() {
    const { app, epoch } = this.current()
    if (!app) return { error: 'no_installation' }
    const field = app.fields.includes('delivery') ? ',delivery' : ''
    return { app, epoch, rows: this.sql.exec('SELECT id,customer,revision' + field + ' FROM orders ORDER BY id LIMIT 50').toArray() }
  }

  page({ price, id }) {
    // A tuple comparison can revisit every tie at the previous price. Seek twice instead.
    const ties = this.sql.exec('SELECT price,id FROM lines WHERE category=? AND price=? AND id>? ORDER BY id LIMIT 50', 3, price, id)
    const rows = ties.toArray()
    let read = ties.rowsRead
    if (rows.length < 50) {
      const rest = this.sql.exec('SELECT price,id FROM lines WHERE category=? AND price>? ORDER BY price,id LIMIT ?', 3, price, 50 - rows.length)
      rows.push(...rest.toArray())
      read += rest.rowsRead
    }
    return { rows, read, bytes: this.sql.databaseSize }
  }

  // The runner exports quiescent fixtures only. A write barrier would be needed on a live Server.
  dump({ table, after }) {
    if (!Object.hasOwn(columns, table)) throw new Error('unknown table')
    // v1 installations need a nullable delivery column in the archive without changing the source.
    const fields = table === 'orders' && !this.sql.exec('PRAGMA table_info(orders)').toArray().some(f => f.name === 'delivery')
      ? 'id,customer,revision,NULL' : columns[table].join(',')
    return [...this.sql.exec('SELECT ' + fields + ' FROM ' + table + ' WHERE id > ? ORDER BY id LIMIT 4000', after).raw()]
  }

  restore({ table, rows }) {
    if (!Object.hasOwn(columns, table)) throw new Error('unknown table')
    this.ctx.storage.transactionSync(() => {
      if (table === 'orders') this.upgrade()
      const names = columns[table]
      const sql = 'INSERT INTO ' + table + '(' + names.join(',') + ') VALUES (' + names.map(() => '?').join(',') + ')'
      for (const row of rows) this.sql.exec(sql, ...row)
    })
    return { restored: rows.length }
  }
}
