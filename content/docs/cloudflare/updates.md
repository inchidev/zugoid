---
title: Update a Cloudflare Server
description: Update your Cloudflare Zugoid Server to a newer published release from its Settings, with a verified checkpoint first, with or without the installer.
order: 6
---

A Cloudflare Server updates only when its Owner chooses to. Every update installs a published, checksum-verified release and saves and verifies an update checkpoint first. You never need Git, GitHub or Workers Builds.

There are two ways an update runs:

- **On the Server itself**, when the Server keeps Cloudflare access. You can close the page while it runs.
- **Through the official installer** on zugoid.com, with a fresh Cloudflare authorization for that one update.

## What gets saved

The Server compares storage information in both published releases. Settings shows what was saved and how much new data was written. Updates reuse the blocks from earlier snapshots. Only a manual export creates a TAR. Servers running an older release may still use their original backup method during the first upgrade.

| Update | Saved before upload |
| --- | --- |
| Compatible code change | A release record with the Server ID, update request, versions and manifest checksums |
| Server database migration only | The release record and a SQL export of the Server D1, including the existing Data and file references |
| Changed storage format or unavailable compatibility information | A complete incremental snapshot with files and Data databases. The first one copies all data |

The first two options leave the separate Data databases and file payloads in place. Recovery requires the same Server resources, secrets and bindings. Keep a recent [full backup](backups.md) for recovery on another installation.

## Start an update

1. In your Server, open **Server settings → Deployment → Updates**. The Deployment entry shows a badge when newer releases exist. If the Server has no subscription after its first 30 days, the page says so instead and links to subscribing on zugoid.com ([Releases and updates](../concepts/releases-and-updates.md#subscription-and-updates)).
2. Check **Installed version**.
3. Choose a **Release**. Only published releases newer than the installed version can be selected. Check **Include prereleases** to also list alpha, beta and rc releases.
4. Read the release notes shown below the selector.
5. Select **Back up and update**.

![The Updates settings with the Cloudflare access card, the Installed version, the Release selector with release notes, and the Back up and update button](screenshot:cloudflare-updates "Server settings → Deployment → Updates")

What happens next depends on whether the Server keeps Cloudflare access.

## When the Server keeps Cloudflare access

The request is saved on the Server. Select **Start update**. The Server then:

1. verifies the release against its published checksums;
2. saves an incremental snapshot in the separate backups bucket and verifies the signed manifest,
3. uploads the release;
4. lets the new version confirm its own version and migrations.

You can close the page. Each stage is recorded before it starts. A failure before the upload stops with nothing changed. A failure after it asks for attention; select **Retry update** to resume after the verified backup.

This path needs the separate backups bucket. A Server with basic file storage uses the installer path with a downloaded manifest.

## Through the official installer

The request is saved on the Server. Select **Continue on zugoid.com**. The installer opens a page titled **Update a Server**.

1. Connect Cloudflare and approve the permissions. The grant stays in your browser's installer session.
2. Optional: leave **Keep Cloudflare access on this Server** checked so later updates run from Settings.
3. Select **Back up and update**.

The installer shows each phase: **Verify the published release**, **Back up and verify Server data**, **Upload the new release**, **Wait for Cloudflare verification** and **Update complete**. Each phase is saved, so reloading or closing the page loses nothing. Reopen the update from Settings to continue.

The installer checks the stored manifest in R2 against the request, release versions, scope, byte count and SHA-256. A failed check stops the upload. This check does not read every previously saved block. Use [offline recovery](backups.md#offline-recovery) to check all blocks.

When it finishes, select **Open your Server**.

### Without a backups bucket

On basic storage, select **Save snapshot and download manifest**. The Server saves incremental blocks in a dedicated Durable Object. The browser checks the signed JSON manifest against the Server's receipt. The manifest needs the original blocks. Download a complete snapshot manually before removing the Server or switching to R2.

## After the update

If your browser still shows the old interface, Settings offers a button to load the new one. The Server's UUID, Accounts, bindings, secrets and storage are kept.

## If something goes wrong

- **Cancel request** removes a queued update before it starts.
- If the snapshot failed, start a new request after fixing the cause.
- If the browser session was lost, reopen the update from Settings. A different browser can take over an active update only after its last step is more than 20 minutes old and no backup is still being written.
- A failure after deployment began shows **Deployment needs verification**. Reopening the update rechecks the Server and reruns the upload only if the new version is not installed yet.

There is no automatic downgrade or data rollback. Keep the verified checkpoint and the original resources available for recovery. See [Backups](backups.md).
