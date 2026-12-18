# Local standalone development

Use Node 24 and pnpm 10. Install the checkout's dependencies once and start Zugoid:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The command starts the Client with Vite hot reload and a standalone Server on workerd. The local gateway serves both under one origin, including the API and WebSockets. Docker and a Cloudflare account are unnecessary for the local Server.

Open the private setup link in the file named in the terminal. Choose the Owner's username and password there. The default address is `http://127.0.0.1:3000`. On first run, `pnpm dev --port 3100` selects another port. If the default port is busy and no port was requested, the launcher selects an available port.

## Source and state

Each checkout or worktree has its own private `.deployment/dev/` directory. It holds the config, setup link and workerd state for the database, files, KV and Durable Objects. Ctrl+C stops the processes and retains this directory. Rerunning `pnpm dev` reuses the Owner, sessions, UUID, data and origin.

On first use after the switch from celld, workerd uses a fresh local database. The old celld volumes and configuration are still separate. Edit `.deployment/dev/.env` for optional local integrations and restart. Keep `AUTH_SECRET` to preserve sessions and encrypted credentials. If the saved port is occupied, free it or edit `ZUGOID_DEV_PORT` in the same file. Keep the private setup link and configuration out of Git and shared logs.

Client edits use Vite HMR. Backend edits are compiled in the background. The launcher reloads workerd after a successful build and keeps serving the last successful build when compilation fails. It applies pending D1 migrations before routing requests to the new build. Restart after changing Nuxt configuration or local environment variables.

For a local Client connected to an existing Server, use [remote development](remote-development.md).

## Acceptance checks

From an isolated checkout, `pnpm test:stack` starts a disposable Server through the same launcher and verifies the Client, Owner setup, invitations, chat, private attachments, WebSockets, backend reload, recovery from a failed build and persistence after restart. Run it in a checkout where nobody is editing `server/api`, as it adds and removes a test route while the watcher runs.

`node scripts/test-mail-stack.mjs` tests a disposable VPS Compose stack with a local mail capture gateway and signed inbound fixtures. This check requires local Docker. The local workerd configuration permits outbound requests to public addresses, so a loopback mail gateway is tested in the VPS stack.

## Large Data catalogs

Run the disk-backed catalog test with a small sample or opt in to the ten-million-row case. The larger run needs several gigabytes of free temporary space.

```sh
pnpm exec vitest run tests/unit/data-catalog-volume.test.ts --reporter=verbose
ZUGOID_CATALOG_ROWS=10000000 pnpm exec vitest run tests/unit/data-catalog-volume.test.ts --reporter=verbose
```

The test calls the import service with batches of 1,000 synthetic model cards. Each card has a title, triangle count, format and file key. It checks the row count, retries, unfiltered first page, and change counter and page count of the Server database. It runs the SQL implementation against separate Node SQLite files and simulates Durable Object metadata in memory. It excludes file payloads, HTTP, authentication, network latency and provider limits. The Server integration suite exercises the HTTP and MCP paths on workerd with smaller batches.

To measure Chat storage latency during an import, run
`ZUGOID_CHAT_LOAD=1 ZUGOID_CATALOG_ROWS=10000000 pnpm exec vitest run tests/unit/data-catalog-volume.test.ts --reporter=verbose`.
An independent connection writes one message and reads the newest 50 messages every 200 ms in the same Server database. The report includes the median, p95, p99 and maximum elapsed time for each write and read together. HTTP, permissions, WebSocket delivery and network latency are outside this measurement.
