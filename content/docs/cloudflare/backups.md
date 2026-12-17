---
title: Backups on Cloudflare
description: How a Cloudflare Zugoid Server backs up its database and files, where backups are kept, and how to make one yourself.
order: 7
---

A Backup is a recovery copy of your Server, stored separately from its live files. It is not a second running Server. Zugoid never deletes backup buckets together with a Server.

## Automatic backups

When R2 is enabled, the installer creates a separate backups bucket named `zugoid-<uuid>-backups`, next to the files bucket `zugoid-<uuid>-files`. The Server writes a full backup every week. Before updates it saves a [checkpoint](updates.md#what-gets-saved) under `pre-update/`. A checkpoint may contain only a release record or the Server D1 export. Keep a recent full backup even if you have many checkpoints.

Archives are stored under `servers/<uuid>/` in the bucket, named by the time they were made. Zugoid does not delete old archives. Prune them yourself in the Cloudflare dashboard when you no longer need them, and keep at least one recent one.

In **Server settings → Deployment → Backups**, this bucket appears as **Separate backup bucket provided by this deployment**.

A Server with basic file storage has no backups bucket and makes no automatic backups. Download backups yourself, or connect R2 in **Server settings → Storage**.

## What a backup contains

Each full backup is a TAR archive with:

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

Backups are never deleted with a Server. When you [remove a Server](remove-a-server.md), keep its backups bucket and any downloaded archives until you are sure you no longer need them.

## Restore a Data database

The Owner can recover one database from a Zugoid TAR that contains separate Data snapshots. Keep the original `AUTH_SECRET` and use the same Server UUID. If the archive is in a bucket, download it first.

1. Pause edits to the database. Keep enough space for a second copy of that database.
2. Open **Server settings → Deployment → Backups**. Under **Restore a database**, select **Choose TAR**.
3. Choose the database by its table names and check the backup date. Select **Restore database**.
4. If the database is already live, confirm **Replace database** only if you want to discard newer records and edits in those tables. The existing database stays readable until the replacement is ready.
5. Check the records after **Database restored** appears. Repeat for another database as needed.

The browser reads the index locally and sends only the chosen database. The Server checks each signed part and writes it directly to a separate SQLite database. If interrupted, select the same TAR again to continue. Inactive temporary copies are eligible for cleanup after seven days. Changes to the live database during upload require restarting with the current state.

All tables in the selected database switch together. Other databases, Accounts, messages, files, page bodies and permissions stay in place. If the field schema or attached pages have changed since the backup, recover the matching Server catalog in an isolated environment first.

## Restore a whole Server

Restore the catalog from `database/*.sql` and files from `r2/` into isolated resources as described in the archive's README. Keep the original Server UUID and `AUTH_SECRET`. Sign in as Owner and restore the Data databases from the same TAR in any order. Each becomes available as soon as it finishes. Verify Accounts, Roles, messages and files separately. Updates never roll data back automatically. See [Files and backups](../concepts/files-and-backups.md).
