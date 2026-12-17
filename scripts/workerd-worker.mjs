// The standalone launchers apply D1 migrations through a private loopback
// socket before exposing the Server.
export function standaloneWorker(worker, migrations) {
  return {
    ...worker,
    async fetch(request, env, ctx) {
      if (new URL(request.url).pathname !== '/.zugoid/migrate') return worker.fetch(request, env, ctx)
      if (!env.ZUGOID_MIGRATION_TOKEN || request.method !== 'POST' || request.headers.get('Authorization') !== `Bearer ${env.ZUGOID_MIGRATION_TOKEN}`) {
        return new Response(null, { status: 404 })
      }
      const db = env.DB
      try {
        await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY)').run()
        const { results } = await db.prepare('SELECT name FROM d1_migrations').all()
        const applied = new Set(results.map(row => row.name))
        for (const { name, statements } of migrations) {
          if (applied.has(name)) continue
          await db.batch([
            ...statements.map(statement => db.prepare(statement)),
            db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
          ])
        }
        return new Response(null, { status: 204 })
      } catch (error) {
        console.error('D1 migrations failed', error)
        return new Response('D1 migrations failed. See the terminal for details.', { status: 500 })
      }
    },
  }
}
