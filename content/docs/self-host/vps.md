---
title: Run a Server on a VPS
description: Operator reference for the Zugoid VPS installer and the zugoid command, from install and addresses to backups, upgrades, restore and uninstall.
order: 1
---

The VPS installer runs one standalone Zugoid Server on a Linux machine you control. Docker Compose runs the Server on [workerd](https://workerd.dev/) with Caddy for HTTPS. D1, private files, KV and Durable Objects share a private Docker volume. The Server's Accounts, UUID, files and realtime all stay on that machine.

This page is the operator reference. For a short first install, see [Install on a VPS](../get-started/install-on-a-vps.md).

> [!NOTE]
> The Cloudflare path is verified first. The VPS path is newer: fresh-VM HTTPS and browser acceptance are still being recorded. Test your Server (claim, invite, chat, files) before you invite many people.

## Requirements

- A dedicated **amd64** VPS running Debian 12 or 13, or Ubuntu 22.04 or 24.04. VPS releases support Linux amd64 only.
- At least 2 GiB RAM and 5 GiB free disk.
- A domain whose A/AAAA records point at the VPS. A domain is required; there is no automatic IP-based hostname.
- Inbound TCP 80 and 443 for HTTPS. UDP 443 is optional (HTTP/3). Open TCP 7881 and UDP 7882 in the VPS firewall for calls.
- `bash`, `curl`, CA certificates and the standard core utilities.

The script installs missing `jq`, OpenSSL and iproute2. If Docker is missing, it installs Docker Engine and Compose from Docker's official apt repository. An existing Docker must be Engine 24 or newer with Compose 2.24.4 or newer; it is never replaced. Snap Docker and remote Docker daemons are refused.

Caddy gets and renews certificates itself. Its [HTTPS requirements](https://caddyserver.com/docs/automatic-https) need correct DNS and reachable ports. If the VPS already runs another reverse proxy, use [Docker Compose](docker.md) instead.

## Install

Run as root on the VPS:

```bash
curl -fsSL https://zugoid.com/install.sh | sudo env \
  ZUGOID_DOMAIN=chat.example.com \
  ZUGOID_ADMIN_USERNAME=owner \
  bash
```

The **VPS** tab on the [Create page](https://zugoid.com/create?tab=vps) builds the same command from your domain and Owner username.

The downloaded script pins its exact version, Git commit and the SHA-256 of the runtime images and Compose files. It never builds source on the VPS. A checksum failure stops the script before it installs packages, loads an image or writes any installation files.

When it finishes, the installer waits for the Server to be healthy and checks its public address, version and UUID. If the Server has no Owner yet, it prints a private link ending in `/setup#claim=…`. Open it, choose the Owner password, then invite a member.

> [!WARNING]
> The setup link is printed only to your terminal. It is not written to a log or a file. Do not paste terminal output into shared logs.

### Inspect the script first

To download and check a named release before running it:

```bash
version='<published-version>'
base="https://github.com/inchidev/zugoid/releases/download/v${version}"
curl -fSLO "$base/install.sh"
curl -fSLO "$base/SHA256SUMS"
awk '$2 == "install.sh"' SHA256SUMS | sha256sum --check
less install.sh
sudo env ZUGOID_DOMAIN=chat.example.com ZUGOID_ADMIN_USERNAME=owner bash install.sh
```

For a prerelease (alpha, beta or rc), add `ZUGOID_CHANNEL=prerelease`. Checksums and provenance come from GitHub over HTTPS; releases are not cryptographically signed.

### What the installer creates

- `/opt/zugoid`, mode 0700, with the private `.env` (mode 0600).
- A private copy of the CLI and `/usr/local/bin/zugoid`.
- A generated `SERVER_ID` UUIDv4 in `.env`. It names the Server, its resources and its backups.

Running the same installer again restarts and verifies the Server without changing `.env`, credentials, volumes or UUID. To move to another version, use `zugoid upgrade`. If an install fails, the private configuration is kept so you can fix DNS, firewall or settings and rerun the same script.

### Calls and Compute

A new installation includes LiveKit. Signaling uses `/livekit/` on the Server's HTTPS address. Media reaches LiveKit directly on TCP 7881 or UDP 7882, so open those ports in the VPS firewall. The installer generates LiveKit credentials, saves them in `.env` and takes the media IPv4 address from the Server's A record. Set `ZUGOID_LIVEKIT_IP` explicitly if the domain has several A records or the published media address differs. On restore, the installer resolves the address again. Set `ZUGOID_LIVEKIT=false` on first install if you plan to [connect your own LiveKit](../guides/calls.md).

Selecting Compute on `/create` also installs a node when the host meets its requirements, including 2 GiB of available RAM and 17 GiB of free disk after the Server starts. If the host falls short, the Server still starts. Free capacity and rerun the same install command with Compute selected. See [Compute nodes](compute-nodes.md).

## Everyday commands

```bash
sudo zugoid status
sudo zugoid logs
sudo zugoid stop
sudo zugoid start
sudo zugoid backup
sudo zugoid upgrade
```

`status` shows the containers, version and primary address. `logs` follows the last 100 lines.

## Server addresses

A Server can answer at several addresses. One is the **primary address**; the others are **aliases**. All of them reach the same Server, Accounts and content.

```bash
sudo zugoid domain list
sudo zugoid domain add chat.example.com
sudo zugoid domain primary chat.example.com
sudo zugoid domain remove old.example.com
```

To add an address:

1. Point the new hostname's DNS at the VPS.
2. Run `sudo zugoid domain add <hostname>`.

The command adds the origin to `ZUGOID_ORIGINS`, adds the name to Caddy, restarts the stack, waits for a certificate and checks discovery at every address. If any check fails, it restores the previous `.env` and configuration.

`domain primary` changes the primary address (`PUBLIC_ORIGIN`) and keeps the old one as an alias. You cannot remove the primary address; promote another one first.

## Backups

```bash
sudo zugoid backup
```

The Server keeps accepting requests during both full and incremental backups. Only the manual export command above creates a standalone Server TAR with `.env`, the deployment and CLI files, and the workerd and Caddy volumes. Archives are mode 0600 under `/var/backups/zugoid/<installation-key>`. The latest seven are kept; set `ZUGOID_BACKUP_KEEP` on first install to change this.

The CLI copies SQLite databases online and uses hard links to keep file versions available through the copy, even if someone replaces or deletes a file. Allow space on the workerd volume for database copies, temporary directory entries and old file versions until capture finishes. A full TAR also needs space in the backup directory for both uncompressed and compressed archives. For large file stores, use incremental snapshots.

Each database is consistent individually. If a restore must reflect a single point across all databases and files, pause writes for capture. If the CLI reports a missed file event, retry the backup. It never switches to a stopped backup on failure. [Upgrades](#upgrade) use incremental snapshots in the same repository as scheduled backups.

> [!IMPORTANT]
> The VPS disk and backup archives contain secrets such as `AUTH_SECRET`. Copy backups off the host, encrypted, and test a restore.

### Incremental snapshots

```bash
sudo zugoid backup --incremental
sudo zugoid snapshots
sudo zugoid snapshots enable
```

The first snapshot, including one made automatically during an update, creates an encrypted restic repository under `restic/` in the backup directory. The command above saves the installation files and all three Docker volumes. The first complete snapshot reads all files, even if the repository already contains smaller upgrade checkpoints. Later runs reuse unchanged content, scan file metadata and copy the SQLite databases locally. Schedule them outside busy hours to limit disk contention.

Save a separate encrypted copy of `restic.password` and copy the repository off-host. Without that password you cannot recover any snapshot. To keep the key elsewhere, set `ZUGOID_RESTIC_PASSWORD_FILE` to an existing private password file for every operation and use your own scheduler.

The optional systemd timer runs on Sundays at 03:00 in the host time zone. Use `sudo zugoid snapshots disable` to stop it. The timer does not prune old snapshots. Run `sudo zugoid snapshots check` for a full content check. After testing recovery, `sudo zugoid snapshots prune 12 --yes` keeps the last 12 snapshots of each kind for this installation and removes unused data. A code or database checkpoint cannot displace a complete recovery point. TAR rotation is independent.

For a cold restore, copy the repository and password to a clean host. Use the CLI from a verified release, an unused installation directory and an ID tagged `zugoid` in `zugoid snapshots`. The CLI rejects partial checkpoints tagged `zugoid-code` or `zugoid-core` before creating a Server.

```bash
sudo env ZUGOID_BACKUP_DIR=/mnt/backups ZUGOID_DIR=/opt/zugoid-restored zugoid restore <id>
```

The CLI verifies the small configuration first, loads the published runtime and restores workerd and the two gateway volumes directly from restic. Allow space for the restored Server. You do not need a second copy as a TAR. The original `restore-snapshot <id>` spelling also works.

If a volume transfer stops, repeat exactly the same command with the same directory, repository and snapshot ID. Leave the recovery marker and Docker volumes intact. The CLI checks that those volumes belong to the unfinished restore and that no container is using them. Restic can reuse matching data. Once volume recovery finishes, the CLI removes the marker and starts the Server. If startup fails, use `zugoid status` and `zugoid logs` on the recovered installation. Check the Server and private files before moving traffic.

## Upgrade

The Owner updates the Server from **Server settings → Deployment → Updates**: choose a newer release and select **Back up and update**. A small updater the installer adds to the VPS (a systemd timer, `zugoid-updater-<project>`) asks the Server every half minute whether an update was requested, and runs the same upgrade as the command below. Settings shows progress. The Server keeps serving requests during backup and verification. It goes offline when the new version starts, applies any migrations and passes its health checks. The updater talks only to its own Server, with a token kept in `.env`, and installs only a published release the Owner chose. On a host without systemd, or to update from the terminal:

```bash
sudo zugoid upgrade                                         # latest stable release
sudo env ZUGOID_CHANNEL=prerelease zugoid upgrade <version>   # a named prerelease
```

An upgrade:

1. Asks zugoid.com whether it offers this Server new releases, sending only the Server's UUID. A Server past its first 30 days without a subscription is offered none: the upgrade stops, changes nothing and prints a link to subscribe. If zugoid.com cannot be reached, the upgrade goes ahead.
2. Downloads the selected release's installer and verifies it.
3. Refuses a downgrade.
4. Verifies and loads the new runtime image.
5. Saves and checks the checkpoint while the current Server is still online. A backup failure cancels the update before restart.
6. Restarts into the new version and checks it before reopening access.

Every upgrade uses the same encrypted restic repository. The updater checks the repository and restores the configuration from the new snapshot to a temporary directory before restarting. A failed check cancels the upgrade without switching to a TAR.

| Release change | Snapshot contents | Tag |
| --- | --- | --- |
| Code only | Previous configuration, CLI and workerd version marker | `zugoid-code` |
| Server schema | The above plus an online copy of Server D1 | `zugoid-core` |
| Storage layout change or missing compatibility information | Installation files and all three volumes, reusing existing blocks | `zugoid` |

The first two cases skip file contents and separate Data databases. To request a complete incremental snapshot for a compatible upgrade, run `sudo env ZUGOID_FULL_UPDATE_BACKUP=true zugoid upgrade`. To seed the repository before upgrading a large Server, run `sudo zugoid backup --incremental` in advance. Save the password separately. Keep using the same backup directory and key for all operations.

For schema and storage updates, the updater keeps a SQLite read transaction open from the last write before migration. If startup or discovery fails, it can recover D1 from that point, including changes made during backup. It restores the prior configuration and starts the previous image. Files and separate Data databases stay in place. A failed update can take longer to recover than a successful restart.

If the host loses power or the rollback reader fails, the snapshot may predate the last writes. Preserve the live volumes, repository and password. Check `zugoid logs` before choosing a recovery point.

A Server installed before 0.3.0 has no updater yet: run `sudo zugoid upgrade` once, and every later update can come from Settings. Updates never install on their own; the Owner chooses each one.

## Restore

Restore onto a fresh host that uses the same DNS name, with a published `install.sh`:

```bash
sudo env ZUGOID_DIR=/opt/zugoid bash install.sh restore /private/zugoid-backup-….tar.gz
```

The target directory must not exist and the three volumes must be empty. Restore verifies the archive, downloads and checks the runtime version that made the backup, restores the original secrets and UUID, and checks discovery. Point DNS at the restored host. Check that existing Accounts, sessions and private files work before switching traffic. A celld backup requires its original release’s installer.

> [!WARNING]
> Never run two active copies of the same Server at once.

## Uninstall

```bash
sudo zugoid uninstall           # confirms the project and backs up first
sudo zugoid uninstall --purge   # also removes this Server's live volumes
```

Uninstall creates a complete incremental snapshot by default. With `--purge`, it takes the snapshot after shutdown and verifies repository data before deleting the volumes. This can take time on a large repository. `--yes` confirms without a prompt; `--no-backup` explicitly skips the backup. Uninstall keeps the configuration, CLI, snapshots, password file, exported archives, Docker and shared images. It never prunes Docker. After a plain uninstall, `zugoid start` brings the Server back. After `--purge`, restore from a backup.

## Configuration

Inputs apply on first install. Reruns keep the saved values.

| Input | Default and meaning |
| --- | --- |
| `ZUGOID_DOMAIN` | Required on first install. Domain without scheme or path. |
| `ZUGOID_SITE` | `https://zugoid.ru` for a Server whose subscription is bought on zugoid.ru. Otherwise unset: updates ask zugoid.com. |
| `ZUGOID_ADMIN_USERNAME` | Username of the first Owner. Defaults to `owner`. |
| `ZUGOID_ADMIN_PASSWORD` | Optional, at least 12 characters. Creates the first Owner with this password, so no claim link is printed. It is stored in `.env`; change it after signing in. |
| `PUBLIC_ORIGIN`, `ZUGOID_ORIGINS` | Primary origin and comma-separated aliases. Managed by `zugoid domain`; do not edit by hand. |
| `ZUGOID_DIR` | `/opt/zugoid`. Use the same value with every CLI command if you change it. |
| `ZUGOID_CHANNEL` | `stable`. Set `prerelease` to install or upgrade to an alpha, beta or rc. |
| `ZUGOID_ACME_EMAIL` | Optional. Contact for Caddy's ACME account, for certificate notices. |
| `ZUGOID_HTTP_PORT`, `ZUGOID_HTTPS_PORT` | `80` and `443`. Custom ports need public ACME challenge ports forwarded. |
| `ZUGOID_NO_TLS` | `false`. `true` serves plain HTTP, for isolated tests only. |
| `ZUGOID_SKIP_DOCKER_INSTALL` | `false`. `true` requires an existing local Docker Engine and Compose. |
| `ZUGOID_BACKUP_DIR` | `/var/backups/zugoid/<installation-key>`. Must be outside `ZUGOID_DIR`. |
| `ZUGOID_BACKUP_KEEP` | `7` manual TAR exports. Use `zugoid snapshots prune` for restic retention. |
| `ZUGOID_FACTORY`, `ZUGOID_SHARED_KERNEL_TRUSTED` | Set both (`true`, `1`) to add a [Compute Node](compute-nodes.md) during install. |

The version is chosen by the installer or `zugoid upgrade`, never by editing an environment variable.

### Optional providers

Mail, AI models, page reading and calls are optional. To add them, edit the private `/opt/zugoid/.env` using the keys listed in [`self-host/.env.example`](https://github.com/inchidev/zugoid/blob/main/self-host/.env.example), then run `sudo zugoid start`. See [Providers off Cloudflare](docker.md#optional-providers) for what each key does.

## Related

- [Docker Compose](docker.md) for a manual stack behind your own proxy.
- [Compute Nodes](compute-nodes.md) to let Agents work on repositories on this VPS.
- [Releases and updates](../concepts/releases-and-updates.md).
- [Troubleshooting](../reference/troubleshooting.md).
