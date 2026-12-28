# Standalone Data and Apps experiment

Run from the repository root with Node 24 and pnpm. Build again after changing Server code.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:data-pilot
pnpm test:data-pilot --rows 100000 --batch 250
pnpm test:data-pilot --rows 1000000 --batch 5000 --split
pnpm test:data-pilot --rows 1000000 --batch 250 --pause 10 --split
pnpm test:data-pilot --linux --rows 100000 --batch 250
```

The runner creates temporary state under `.deployment/`, binds to loopback and generates credentials for each run. It bundles the fixture into a disposable copy of the local Server build. The normal Server entry point, release configuration, existing databases and backup destinations stay untouched.

- By default one workerd process runs both Chat and the fixture. Each named database has its own SQLite Durable Object.
- `--split` starts a second workerd with independent storage. The first hosts Chat and the restore target. The second hosts the import and Preview. The test client calls each process directly.
- `--linux` uses the workerd image pinned in the VPS Dockerfile. Use a local Docker context with a Unix socket and allow read-only mounts from this checkout. The state lives inside the disposable container across stop/start. This exercises the runtime only. It skips the installer, Caddy and production volumes. Check for architecture emulation before interpreting timings.
- `--rows` accepts 10,000 to 1,000,000 synthetic order lines. `--batch` sets 1 to 5,000 lines per transaction. `--pause` adds 0 to 1,000 ms between batches. The writer generates lines in SQL to isolate storage costs.

## What passes

The runner migrates a fresh Server, sets up an Owner and reads a real Chat message through an authenticated session. It verifies Preview isolation, a manifest digest, three fixture roles, indexed pagination across tied prices, competing edits, retry receipts, stale writes after activation, an additive field migration and rollback. After restarting workerd it reads the message and reactivates the field to check data retention.

The runner pauses writes, exports four tables in bounded pages to a temporary JSONL file, restores them into a fresh object, verifies row counts and page hashes, and retries a confirmed command. Finishing the test removes the snapshot and temporary runtime state.

The Orders manifest selects fields in a fixed schema. Fixture tokens, the installation record and the snapshot format only exist in this test. Production Apps, Server permissions, online backups, Cloudflare deployment and arbitrary user code are outside the experiment.

## Reading results

JSON output reports the number of samples and p50, p95 and p99 in milliseconds. One client reads Chat sequentially before the import and while a second client writes. Page latency includes HTTP and validation. The page test walks up to 100 pages of 50 rows with an index on category, price and ID. It fails if a page scans over 100 rows. The byte count comes from the live object's SQLite storage after import.

Run comparisons sequentially on the same idle machine. Compare the same row and batch counts. Timing results include host scheduling and disk contention. Only correctness and the scan bound are asserted.
