---
title: Backups on Cloudflare
description: How a Cloudflare Zugoid Server backs up its database and files, where backups are kept, and how to make one yourself.
order: 7
---

A Backup is a recovery copy of your Server, stored separately from its live files. It is not a second running Server. Zugoid never deletes backup buckets together with a Server.

## Automatic backups

When R2 is enabled, the installer creates a separate backups bucket named `zugoid-<uuid>-backups`, next to the files bucket `zugoid-<uuid>-files`. The Server creates an incremental snapshot every week. Before updates it saves a [checkpoint](updates.md#what-gets-saved) in the same incremental repository. A checkpoint may contain only a release record or the Server D1 export. Keep a recent full backup even if you have many checkpoints.

In **Server settings → Deployment → Backups**, select **Create snapshot** to start one now. The first snapshot reads all files. Later runs use a change journal and save only missing content blocks. Changes to live objects made outside Zugoid bypass the journal. Select **Rescan storage** after such changes or after replacing the backup bucket. A rescan reads all live files again.

The Server exports D1 each time and reuses matching SQL blocks. It skips unchanged Data databases by revision. It reads a changed Data database in pages and stores the new blocks. The background job can continue across Worker restarts. A snapshot appears in the list after its signed manifest is saved. These are logical copies taken over time. For a coordinated recovery point across databases and files, pause writes during capture.

Choose a complete snapshot and **Download snapshot** to rebuild a portable TAR. Entries marked **D1 only** or **Release record** can only help roll back the same Server. No earlier snapshot is required. Large exports can exceed Worker request limits. Use the [offline recovery tool](#offline-recovery) for those.

> [!IMPORTANT]
> Keep the entire `servers/<uuid>/incremental/v1/` prefix private and intact. Snapshots share blocks. Deleting an individual block or applying an age-based bucket rule to that prefix can break many recovery points. Old standalone TAR files are independent.

In **Server settings → Deployment → Backups**, this bucket appears as **Separate backup bucket provided by this deployment**.

Basic storage has no weekly R2 backup. Its update and manual snapshots use a dedicated Durable Object with limited capacity. Export a complete snapshot before switching to R2 or removing the Server. If the local store runs out of space, the update stops. Connect R2 for larger backups.

## Restore through Create

With automatic recovery enabled, every complete snapshot can be opened through your Cloudflare account. After updating a Server, create a complete snapshot or wait for the next weekly one. Earlier snapshots with compatible release metadata can also use the new recovery information if the Server secret is unchanged.

**Keep both resources even after removing the Server.** The private R2 backup bucket holds the snapshots and an encrypted copy of the Server secret. A separate KV namespace named `zugoid-<uuid>-recovery` holds the key. Leave the namespace name unchanged. Anyone who can read both resources can recover the Server, including its provider credentials. Restrict access to both.

1. Open [Create](https://zugoid.com/create?tab=cloudflare), connect Cloudflare and select the account that holds both resources. Grant access to R2, KV and the resources needed for deployment.
2. Choose **Restore from backup**. Create looks for Zugoid snapshot folders across the account's accessible R2 buckets. Select the Server and check the bucket. The latest complete snapshot is selected by default. You can choose an earlier one.
3. Select **Restore Server**. Keep the tab open until file recovery starts. The new Worker can then finish in the background. If recovery pauses, resolve the reported problem and use **Resume recovery** in the same installer session.
4. Open the restored Server and sign in with your existing Account. Verify files and Data, reconnect Cloudflare access if needed and review email, custom domains and other integrations before moving traffic. Keep only one active installation writing to this backup repository.

The installer checks coverage and the matching published release. It uses the key in memory to configure the new Worker with the original secret. The installer never stores the key or receives the SQL, files or Data rows. The new Worker imports the catalog into a fresh D1 and reads verified blocks directly from R2. It keeps the Server closed during recovery. The restored Server keeps its UUID, Accounts and Owner on a new workers.dev address. Old sessions, domain requests and saved Cloudflare grants are cleared. The original installation is untouched. Allow space for a second copy of the live data.

This requires a complete R2 snapshot made by a release supporting recovery through Create. Older snapshots without release metadata, basic storage, manual TARs and partial update checkpoints cannot use this path. Worker request limits and D1 import limits apply to the SQL catalog. For recovery with the original Server secret or a catalog too large for a Worker request, see [Offline recovery](#offline-recovery).

### Optional recovery key

To keep a fallback in case the recovery KV namespace is lost, sign in as Owner with a local Account. Within ten minutes, open **Server settings → Deployment → Backups**. Select **Optional recovery key** (or **Server recovery key** on a Server without automatic recovery) and **Create or replace key**. Store the key in a password manager separately from R2. You see it once. This is separate from your Account password recovery key.

In Create, select **Use a saved recovery key instead** if available. For a backup with only manual recovery metadata, enter the saved key directly. Replacing the manual key updates its encrypted copy in R2 and leaves automatic recovery enabled. If neither method is available, use the original Server to make a new compatible snapshot or use the original Server secret offline.

## Offline recovery

Use a trusted machine with a checkout of the corresponding Zugoid release, Node 24 and the repository dependencies. Supply `R2_ENDPOINT` (the HTTPS S3 endpoint), `R2_BACKUP_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `SERVER_ID` and the original `AUTH_SECRET` through the environment. Use read-only backup credentials for recovery. Keep keys out of shell history.

The offline tool needs the original Server secret to verify manifests and sign the Data export. If your installer generated a secret you do not have, keep both Cloudflare recovery resources and a manual export off-site.

```sh
node scripts/snapshots.mjs list
node scripts/snapshots.mjs inspect <snapshot-id>
node scripts/snapshots.mjs check <snapshot-id>
node scripts/snapshots.mjs export <snapshot-id> server.tar
node scripts/snapshots.mjs database <snapshot-id> <store-id> database.tar
node scripts/snapshots.mjs file <snapshot-id> <file-key> recovered.bin
```

Each export checks the signature and the hashes of the blocks it reads. The output path must be new. Use the database TAR with **Restore a database** below.

Snapshots are retained until explicitly pruned. To keep the newest 12 of each kind (complete, D1 only and release record), first test recovery and then run `node scripts/snapshots.mjs prune 12 --yes` with write access to the backup bucket. This deletes older manifests and blocks unreferenced by any retained snapshot. It refuses to run during a backup or when a referenced block is missing. Run `check` separately for a full content check.

## What a backup contains

A manual full export creates a TAR archive containing the following data.

- a logical D1 export of Accounts, Members, Roles, messages and settings
- snapshots of Data tables, including fields, linked rows and versions
- every stored file, from R2 or from basic KV storage.

It does **not** contain:

- Worker environment secrets, including `AUTH_SECRET`;
- live Durable Object state;
- KV connection tickets;
- data held by external Providers, such as RealtimeKit.

> [!IMPORTANT]
> Settings saved on the Server, such as provider keys and kept Cloudflare access, are encrypted with `AUTH_SECRET`, which is not in the archive. The installer generates it as a secret on the Server's Worker, and Cloudflare does not display secret values. Data restored without the original secret cannot decrypt those settings; they must be entered again.

## Download a backup

1. Open **Server settings → Deployment → Backups**.
2. Under **Download to this device**, select **Download backup**.

The Worker reads the database and every stored file while the download runs. This can take a long time. Keep the tab open, and keep the Server idle until the download finishes.

## Save a backup to another bucket

You can also send backups to any S3-compatible service: Cloudflare R2, AWS S3, Backblaze B2, Wasabi, MinIO and others.

1. Open **Server settings → Deployment → Backups**.
2. Under **Save to S3-compatible bucket**, enter the **Endpoint**, **Region** (use `auto` for Cloudflare R2), **Bucket**, optional **Prefix**, **Access Key ID** and **Secret Access Key**.
3. Select **Test connection**, then **Save credentials**.
4. Select **Backup to bucket**. Keep the tab open; large Servers can take several minutes.

![The Backups settings with Download to this device and Save to S3-compatible bucket sections, the Endpoint, Region, Bucket, Prefix and key fields, and the Backup to bucket button](screenshot:cloudflare-backups "Server settings → Deployment → Backups")

> [!WARNING]
> Use a separate private bucket. Do not use the R2 bucket already bound to Zugoid for live files. Otherwise later archives can include earlier backups, and one bucket failure can remove both the files and their backups.

A bucket chosen here is for manual backups. It does not replace the backups bucket used by updates.

## Backups and removal

Backups are never deleted with a Server. When you [remove a Server](remove-a-server.md), keep its backups bucket, recovery KV namespace and any downloaded archives until you are sure you no longer need them.

## Restore from a snapshot

### Restore a single Data database

1. Open **Server settings → Deployment → Backups** as the Owner. In **Incremental snapshots**, select a complete snapshot and choose **Restore from snapshot**.
2. Pause edits to the database, select it by its table names and choose **Restore selected database**. Confirm **Replace database** only if you want to discard newer changes.
3. Check the records after recovery completes. You can close the page while the Server works.

This works with R2 and with snapshots still available in basic storage. The Server reads only that database's blocks and checks their hashes. The new copy needs space for the entire database. The original remains active until the copy is complete. A concurrent edit stops activation. If the table structure or linked pages have changed, restore the matching catalog in isolation.

### Restore the whole Server with the offline tool

Use a fresh, isolated destination. Keep the original backup bucket, Server UUID and `AUTH_SECRET`. A release record or D1-only checkpoint cannot restore a whole Server. For basic storage without R2, use a manual export for off-site recovery.

1. Prepare an empty D1 database, an empty private files bucket and fresh Durable Object namespaces. Keep the destination off public traffic. Do not attach an initialized Server to D1 before importing the catalog.
2. On the trusted machine described in [Offline recovery](#offline-recovery), also set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for the destination. The token must allow D1 reads and writes. Run the following command with the complete snapshot ID and the UUID of the empty destination database.

```sh
node scripts/snapshots.mjs restore <snapshot-id> --empty-d1 <destination-database-uuid>
```

3. The tool verifies the signed manifest, checks the SQL blocks, imports the catalog through [Wrangler](https://developers.cloudflare.com/d1/best-practices/import-export-data/) and checks the Server ID and foreign keys. It uses temporary disk space only for the SQL catalog. The catalog must fit the provider's D1 import limits.
4. Connect an isolated Server running the matching published release with that D1, the empty files bucket, the original backup bucket and the original Server secret. Keep other users and automated writers out. Sign in as the Owner.
5. In **Incremental snapshots**, select the same snapshot, choose **Restore from snapshot**, then **Restore files and databases**. This option is available only for a catalog prepared by the restore command. The Server streams verified blocks into the files bucket and restores Data databases separately. No file payloads pass through the browser. Existing files are never cleared to make room.
6. Wait for **Recovery complete**. Verify Accounts, Roles, messages, databases, encrypted settings and private files before moving traffic. Review the original Server's provider and domain settings. Restore does not switch DNS, provision resources or recover ephemeral sessions in Durable Objects.

Keep the repository intact throughout recovery. Do not prune it. If a block is missing or fails verification, repair the backup first. Choose the same snapshot and repeat recovery. The Server keeps completed files and resumes the database import from stored progress. A failed multipart transfer may restart that one file. After completion the imported catalog no longer allows another whole Server restore.

## Restore a Data database from a manual TAR

The Owner can recover one database from a Zugoid TAR that contains separate Data snapshots. Keep the original `AUTH_SECRET` and use the same Server UUID. If the archive is in a bucket, download it first.

1. Pause edits to the database. Keep enough space for a second copy of that database.
2. Open **Server settings → Deployment → Backups**. Under **Restore a database**, select **Choose TAR**.
3. Choose the database by its table names and check the backup date. Select **Restore database**.
4. If the database is already live, confirm **Replace database** only if you want to discard newer records and edits in those tables. The existing database stays readable until the replacement is ready.
5. Check the records after **Database restored** appears. Repeat for another database as needed.

The browser reads the index locally and sends only the chosen database. The Server checks each signed part and writes it directly to a separate SQLite database. If interrupted, select the same TAR again to continue. Inactive temporary copies are eligible for cleanup after seven days. Changes to the live database during upload require restarting with the current state.

All tables in the selected database switch together. Other databases, Accounts, messages, files, page bodies and permissions stay in place. If the field schema or attached pages have changed since the backup, recover the matching Server catalog in an isolated environment first.

## Restore a whole Server from a manual TAR

Restore the catalog from `database/*.sql` and files from `r2/` into isolated resources as described in the archive's README. Keep the original Server UUID and `AUTH_SECRET`. Sign in as Owner and restore the Data databases from the same TAR in any order. Each becomes available as soon as it finishes. Verify Accounts, Roles, messages and files separately. Updates never roll data back automatically. See [Files and backups](../concepts/files-and-backups.md).
