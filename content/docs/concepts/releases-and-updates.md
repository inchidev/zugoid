---
title: Releases and updates
description: How Zugoid versions and releases work, and how each kind of Server (Cloudflare, VPS, Docker, Coolify) receives an update.
order: 5
---

Zugoid ships as numbered releases on [GitHub](https://github.com/inchidev/zugoid/releases). Your Server changes only when its operator chooses an update. Nothing updates it automatically.

## One shared version

One version number covers every part of Zugoid: the installer at zugoid.com, the Server, the portable runtime image and the Docs. Release notes for each version are published with the release.

- **Stable releases** have a plain version, such as `0.0.2`.
- **Prereleases** have an alpha, beta or rc suffix, such as `0.2.0-alpha.7`. You must choose them explicitly.

## Releases are immutable

A published release tag and its files are never replaced. Every release includes a `SHA256SUMS` file. Installers and updaters check the checksums before they install anything, and they accept only published releases: never unreleased or locally built code.

If a release turns out to be wrong, the fix comes in a new version.

## Subscription and updates

Every Server is free for its first 30 days. After that, zugoid.com offers it new releases while it has its own subscription; see [Pricing](https://zugoid.com/pricing). A Server without one keeps working with everything in it. Nobody is locked out and nothing turns off; it is just offered no new release.

**Server settings → Deployment → Updates** says which it is: until when a new Server gets releases, or that it has no subscription, with a link to subscribe on zugoid.com. To know this, the Server sends zugoid.com its UUID and nothing else. If zugoid.com cannot be reached, the Server lists releases as usual.

A Server made by a partner's platform gets its releases from that platform.

## Database changes

Database migrations are only added, never rewritten, and they apply automatically during an update.

Migrations only go forward. There is no automatic downgrade. To go back, restore a backup.

## How updates arrive

| Server | How to update |
| --- | --- |
| Cloudflare | **Server settings → Deployment → Updates** in the Server. |
| VPS installer | **Server settings → Deployment → Updates** in the Server, or `sudo zugoid upgrade` on the VPS. |
| Docker Compose | Set a newer image in `ZUGOID_IMAGE` and restart the stack. |
| Coolify | Redeploy with `latest`, or change `ZUGOID_VERSION`. |

### Cloudflare

The Owner opens **Server settings → Deployment → Updates**, chooses a newer release and selects **Back up and update**. **Include prereleases** adds alpha, beta and rc releases to the list. Only releases newer than the running version can be chosen. No Git, GitHub account or Workers Builds is needed.

There are two ways the update runs:

- **On the Server.** If the Server keeps Cloudflare access (**Keep Cloudflare access on this Server**, on by default when installing), it updates itself. It verifies the release, writes an update checkpoint to the separate backups bucket and reads it back, uploads the release and lets the new version confirm itself. You can close the page. **Retry update** resumes after the verified backup.
- **Through the official installer.** Without kept access, Settings sends you to the installer at zugoid.com, which asks for fresh Cloudflare consent, makes and verifies the checkpoint, then uploads the release.

The update keeps the Server's bindings, secrets, UUID and Durable Objects. See [Update a Cloudflare Server](../cloudflare/updates.md).

![Server settings → Deployment → Updates on a Cloudflare Server with a newer release selected and the Back up and update button](screenshot:concepts-updates-cloudflare "Updating a Cloudflare Server")

### VPS installer

The Owner chooses a release in **Server settings → Deployment → Updates**, as on Cloudflare; the updater on the VPS runs the upgrade within a minute and Settings shows how it goes. `sudo zugoid upgrade` does the same from the terminal. Either way it installs the release only if zugoid.com offers this Server new releases (see [Subscription and updates](#subscription-and-updates)); otherwise it stops before downloading anything and prints a link to subscribe. It saves and verifies the checkpoint online. The Server restarts for the new version, migrations and health checks. If startup fails, the updater rolls back the version and any Server D1 migration. See [VPS](../self-host/vps.md#upgrade).

### Docker Compose and Coolify

Stable releases are published as `ghcr.io/inchidev/zugoid:<version>`, `:<minor>` and `:latest`, for `linux/amd64` and `linux/arm64`. Prereleases are not published as images. On start, the container applies new migrations and refuses an image older than the release that last migrated its data.

In these Servers, **Server settings → Deployment → Updates** says that updates are managed outside Zugoid and shows when a newer stable release exists. See [Docker Compose](../self-host/docker.md#update) and [Coolify](../self-host/coolify.md#updates).

## After an update

When the new Client is ready, Settings offers to load the new interface. Check that Owner and Member login, permissions, files and realtime work, and that the Server UUID is unchanged.
