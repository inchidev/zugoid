---
title: Remove a Cloudflare Server
description: Remove a Zugoid Server from your Cloudflare account safely, keeping its backups, and clean up domains, mail and kept access.
order: 8
---

Zugoid does not delete Servers for you. You remove a Cloudflare Server's resources yourself in your Cloudflare account, after saving a backup. Backups are never deleted with a Server; keep them until you are sure you no longer need them.

> [!WARNING]
> Removing a Server permanently deletes its Accounts, conversations, files and settings for everyone. Members lose access. Make and keep a backup first.

## 1. Find the Server's resources

In your Server, open **Server settings → Deployment → Overview**. **Runtime** shows the Worker name, `zugoid-<uuid>`. These are the default names for a new Server. For a restored Server, check the actual Worker bindings in Cloudflare. Live resources can have a different UUID from the backup resources.

| Resource | Name | Remove? |
| --- | --- | --- |
| Worker | `zugoid-<uuid>` | Yes |
| D1 database | `zugoid-<uuid>-db` | Yes |
| KV namespace | `zugoid-<uuid>-tickets` | Yes |
| R2 files bucket | `zugoid-<uuid>-files` | Yes, if it exists |
| Recovery KV namespace | `zugoid-<uuid>-recovery` | **No. Keep it.** |
| R2 backups bucket | `zugoid-<uuid>-backups` | **No. Keep it.** |

A Server created by an older release may use a different Worker name; the Overview tab always shows the real one.

## 2. Make a backup

1. Open **Server settings → Deployment → Remove** and select **Review backups**, or go to **Server settings → Deployment → Backups**.
2. Make a complete snapshot and check that you can find it under **Restore from backup** in Create. Keep the backup bucket and recovery KV namespace.
3. For an additional offline copy, select **Download backup** and keep the archive somewhere safe.

See [Backups](backups.md).

![The Remove server tab with the notice that removal is handled by the deployment operator and the Review backups button](screenshot:cloudflare-remove-server "Server settings → Deployment → Remove")

## 3. Clean up while the Server still runs

If the Server keeps Cloudflare access, do these from its Settings first, so it removes its own Cloudflare configuration. Otherwise, mail domains and aliases are removed through the installer or by you in Cloudflare (step 4).

1. **Mail domains.** In **Server settings → Mail → Domains**, select **Disconnect** for each domain.
2. **Aliases.** In **Server settings → Deployment → Domain**, select **Remove** on each alias. The primary address cannot be removed here; check for it in step 4.
3. **Kept Cloudflare access.** In **Server settings → Deployment → Updates**, select **Disconnect** on the **Cloudflare access** card.

## 4. Delete the resources in Cloudflare

In the Cloudflare dashboard for the Server's account:

1. Delete the Worker `zugoid-<uuid>`.
2. Delete the D1 database `zugoid-<uuid>-db`.
3. Delete the KV namespace `zugoid-<uuid>-tickets`.
4. Delete the R2 bucket `zugoid-<uuid>-files`, if there is one.
5. Check your zone for anything left over for this Worker: Workers custom domains, Email Routing rules that send to it, and Email Sending configuration for its mail domains.

Keep the R2 bucket `zugoid-<uuid>-backups`, the KV namespace `zugoid-<uuid>-recovery` and any downloaded archives.

> [!NOTE]
> Deleting the Worker removes its copy of `AUTH_SECRET`. Before removal, verify that automatic recovery works or that you have the matching Server recovery key or original secret. Without one of these options you can lose access to encrypted settings, including provider keys.

## 5. Revoke Cloudflare access

- If the Server kept the installer's OAuth grant, revoke Zugoid's authorization in your Cloudflare profile.
- If you connected an API token, delete that token in the Cloudflare dashboard.

## 6. Remove it from Server lists

Other Servers you use may still list this one, on each device. Open the Server menu there, select **Add a Server** and select the **×** next to it. In `/create`, select **Remove from this device**.

## Pause instead of removing

An unfinished installation you no longer want is not removed by **Pause and start another** or by disconnecting Cloudflare. Pausing keeps its resources so you can resume. Delete them in Cloudflare the same way, and keep any backups.
