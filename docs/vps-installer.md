# VPS installer

The installer uses [Docker Compose](../self-host/docker-compose.workerd.yml) to run one standalone Server on workerd behind Caddy. One private Docker volume stores D1, R2, KV and Durable Objects on the VPS. Caddy publishes HTTP and HTTPS. LiveKit uses the same HTTPS address for signaling and publishes separate media ports. Mail, AI and other optional providers are configured in the private `.env`. Outbound connections from the Worker require publicly routable provider endpoints.

Feature Previews intentionally return 404 for `/install.sh`; merging this feature does not publish it or change production. The VPS installer remains experimental until fresh-VM HTTPS and browser acceptance have been recorded.

## Requirements

Use a dedicated amd64 VPS with Debian 12/13 or Ubuntu 22.04/24.04, at least 2 GiB RAM and 5 GiB free disk. Point a domain's A/AAAA records at it and open inbound TCP 80/443 (UDP 443 is optional HTTP/3). For calls, also open TCP 7881 and UDP 7882 at the provider firewall. `bash`, `curl`, CA certificates and the distribution's standard core utilities must be present. The script installs missing jq/OpenSSL/iproute2, then Docker Engine and Compose from Docker's official apt repository if Docker is absent. Existing Docker requires Engine >=24 and Compose >=2.24.4; it is never replaced automatically. Snap Docker and remote daemons are refused.

A domain is required. There is no automatic public-IP lookup, shared DNS zone or sslip.io fallback. Caddy provisions and renews public certificates; no Docker socket is mounted in Caddy or the Server. [Caddy's HTTPS requirements](https://caddyserver.com/docs/automatic-https) include correct DNS and reachable ports. A VPS with another proxy should use the [raw Compose](../self-host/README.md#reverse-proxy-and-tls) instead.

## Install after publication

For a prerelease, select that channel explicitly:

```sh
curl -fsSL https://zugoid.com/install.sh | sudo env \
  ZUGOID_DOMAIN=chat.example.com \
  ZUGOID_ADMIN_USERNAME=owner \
  ZUGOID_CHANNEL=prerelease bash
```

Once stable releases exist, omit `ZUGOID_CHANNEL`. The downloaded script pins its exact version, Git commit, runtime SHA-256 and Compose hashes. It never builds source on the VPS. A checksum failure aborts before installing packages, loading an image or creating installation files/data. Temporary download files and a runtime lock are removed/closed on exit. SHA256SUMS and provenance are fetched over GitHub HTTPS; this is not a signed release system.

To inspect and verify a named release before running it:

```sh
version='<published-version>'
base="https://github.com/inchidev/zugoid/releases/download/v${version}"
curl -fSLO "$base/install.sh"
curl -fSLO "$base/SHA256SUMS"
awk '$2 == "install.sh"' SHA256SUMS | sha256sum --check
less install.sh
sudo env ZUGOID_DOMAIN=chat.example.com ZUGOID_ADMIN_USERNAME=owner \
  ZUGOID_CHANNEL=prerelease bash install.sh
```

The script runs only after its final `main` call is downloaded. `/install.sh` in the official web release is byte-for-byte the release asset, served as `text/plain`. Missing script/installer/JSON paths return 404 instead of the landing page.

Installation creates `/opt/zugoid` (0700), `.env` (0600), a private CLI copy and `/usr/local/bin/zugoid`. It waits for Compose health and verifies the public origin, version and UUID. Only an unclaimed Server prints `/setup#claim=…`; the claim is printed to the caller, with no installer log or claim file. Avoid capturing terminal output in shared logs. Claim the owner, invite a member, and verify files and realtime before inviting more people.

Rerunning the same installer restarts/verifies its managed Server without changing `.env`, credentials, volumes or UUID. Another version requires `zugoid upgrade`; an unrelated nonempty directory is refused. Installation failures retain private configuration for diagnosis. Fix DNS/firewall/configuration and rerun the same pinned script.

## Operations

```sh
sudo zugoid status
sudo zugoid doctor
sudo zugoid logs
sudo zugoid stop
sudo zugoid start
sudo zugoid backup --incremental          # complete restic snapshot
sudo zugoid backup                        # manual TAR export
sudo zugoid upgrade                       # latest stable only
sudo env ZUGOID_CHANNEL=prerelease zugoid upgrade <published-version>
sudo zugoid domain list
sudo zugoid domain add chat.example.com
sudo zugoid domain primary chat.example.com
sudo zugoid domain remove old.example.com
```

The Owner normally updates from Settings: the installer adds `zugoid-updater-<project>.timer`, which runs `zugoid host-update` every 30 s. It asks `POST /api/host/update` with `ZUGOID_HOST_TOKEN` (generated into `.env`, sent from a header file, never on a command line) whether an update was requested, then runs `zugoid upgrade <version>` under the same lock and reports its stages. A held lock means another operation runs; the timer tries again. `zugoid uninstall` removes the timer. Without systemd there is no updater, and `zugoid upgrade` is the way. See [Server updates](server-updates.md).

`zugoid doctor` checks the saved configuration without printing secret values, the local Docker daemon, Server and gateway status, database and migration readiness, and discovery at every configured address. Discovery must match the saved UUID and installed version. HTTPS requests verify the certificate; DNS, connection, timeout and TLS failures have separate messages. An unclaimed Server is healthy when its database is usable. Exit status is 0 when all checks pass and 1 on a failed check. Commands and network requests have timeouts. Doctor never repairs configuration, starts containers, installs packages or takes a backup; only its temporary diagnostic files are created and removed. Run it with sudo, and use the same `ZUGOID_DIR` as installation. A successful request from the VPS does not prove access from another network or backup recoverability.

The Server container runs as UID/GID 10001 with a read-only root filesystem, all Linux capabilities dropped and privilege escalation disabled. Its workerd volume and a bounded 256 MiB `/tmp` are writable. A short-lived permissions service sets volume ownership before startup. The entrypoint applies D1 migrations on loopback before starting workerd on the Compose network. The installer still needs root to manage Docker and private installation files.

`zugoid domain` manages every public address of the Server. Point the new hostname's DNS at the VPS first, then `domain add`: the command appends the origin to `ZUGOID_ORIGINS`, adds the name to the Caddy site address, restarts Compose, waits for a certificate and verifies discovery at every listed address. A failed change restores the previous `.env` and restarts the old configuration. `domain primary` changes `PUBLIC_ORIGIN` without removing the old address. The primary cannot be removed; promote another address first. Alias changes are not written to D1, because the installer-managed VPS uses `PUBLIC_ORIGIN` and `ZUGOID_ORIGINS` as its authority.

An upgrade checks SemVer, verifies the published installer and runtime, prepares the images and checks the backup before stopping any service. All update scopes use the same restic repository as scheduled backups. A code checkpoint (`zugoid-code`) contains Compose, `.env`, the CLI and the workerd version marker. A schema checkpoint (`zugoid-core`) adds an online SQLite copy of D1. Unknown or changed storage contracts and `ZUGOID_FULL_UPDATE_BACKUP=true` select a complete incremental snapshot (`zugoid`), which includes all three volumes. Only that tag is eligible for cold restore. The first complete snapshot reads every file. Earlier partial checkpoints do not cover file contents.

The CLI checks repository metadata and verifies the restored configuration against the installation using the returned snapshot ID. An inaccessible key, failed snapshot or failed check aborts the update before shutdown. There is no automatic TAR fallback. Use the same `ZUGOID_BACKUP_DIR` and password for every operation. Newly installed systemd updater units allow long backups. If an older unit still has a three-hour limit, use the terminal for a longer first upgrade.

For a schema or full upgrade, the CLI starts an isolated SQLite reader and checks WAL support while the Server is online. At restart it drains the old stack and pins read transactions before migrations. The new release starts without a recursive ownership scan. Caddy checks `.zugoid-switch/hold` and withholds client traffic until the updater verifies discovery and LiveKit. A successful start releases the readers. Allow room for WAL growth during migrations.

If startup fails, the updater stops the candidate, restores the previous configuration, materializes and checks D1 from the pinned pre-migration state when needed, then starts the previous image. It keeps the live file, KV, Data and gateway volumes. Replaying the earlier snapshot could discard writes made during backup. The automatic rollback covers Server D1 migrations. A release that migrates another store during boot must add its own recovery procedure.

The reader lives only for this upgrade. If the host crashes or rollback itself fails, preserve the volumes, repository and key, inspect `zugoid logs` and verify the running image, D1 migration state and discovery before clearing any leftover `.zugoid-switch/hold` file. A complete snapshot provides a separate recovery point as of capture.

Manual Server TAR exports and complete incremental backups keep the stack running and include `.env`, deployment/CLI files, the workerd volume and Caddy certificate/config volumes. A failed capture leaves the stack in its original state. TAR archives are mode 0600 under `/var/backups/zugoid/<installation-key>`; the latest seven are retained. Copy encrypted backups off-host and test restoration. Protect the VPS disk and backup archives as secrets because they contain the Server’s credentials.

Restore on a fresh host with the same DNS/origin, using a published installer script:

```sh
sudo env ZUGOID_DIR=/opt/zugoid bash install.sh restore /private/zugoid-backup-….tar.gz
```

The directory must not exist and all three target volumes must be empty. Restore verifies the archive, downloads/checks the backup's pinned runtime, restores the original secrets/UUID, and verifies discovery. Existing accounts, sessions and private files must work before switching traffic. The archive's origin is preserved; DNS should point at the restored host. Two simultaneous active copies of the same Server are unsupported. A celld installation or backup still requires its original release’s installer.

```sh
sudo zugoid uninstall                    # confirms the exact project; backs up first
sudo zugoid uninstall --purge            # additionally removes this Server's live volumes
```

Uninstall uses a complete incremental snapshot. With `--purge`, it captures the last write after shutdown and runs `restic check --read-data` before removing volumes. `--yes` is for unattended confirmation; `--no-backup` explicitly skips backup. Uninstall retains configuration, CLI, repository, password file, exported archives, Docker and shared images. It never prunes. It checks Compose ownership labels before touching live volumes. `zugoid start` restarts a retained installation; after `--purge`, restore a backup instead.

## Configuration

| Input | Default / meaning |
| --- | --- |
| `ZUGOID_DOMAIN` | Required on first install. Domain without scheme/path. |
| `ZUGOID_SITE` | `https://zugoid.ru` for a Server bought on zugoid.ru, kept in `.env`; anything else means zugoid.com. Which site the update check asks about coverage. |
| `ZUGOID_ADMIN_USERNAME` | First Owner's username. Defaults to `owner`. |
| `ZUGOID_ADMIN_PASSWORD` | Optional (>= 12 characters). Written to `.env` as `ADMIN_PASSWORD`; the first start creates the owner and no claim is printed. |
| `PUBLIC_ORIGIN`, `ZUGOID_ORIGINS` | Primary origin and comma-separated aliases. Managed by `zugoid domain`; do not edit by hand. |
| `ZUGOID_DIR` | `/opt/zugoid`; canonical dedicated directory. Use the same value with each CLI command for a custom directory. |
| `ZUGOID_CHANNEL` | `stable`; prerelease install/upgrade needs explicit `prerelease`. Until a stable release exists, `zugoid upgrade` without a version cannot select one. |
| `ZUGOID_ACME_EMAIL` | Optional contact for Caddy's ACME account. |
| `ZUGOID_HTTP_PORT`, `ZUGOID_HTTPS_PORT` | `80`, `443`; custom public TLS ports require forwarding public ACME challenge ports. |
| `ZUGOID_NO_TLS` | `false`; `true` enables HTTP for isolated tests/private development only. |
| `SERVER_ID` | Generated UUIDv4 saved to `.env`; it names the Server, its resources and its backups. |
| `ZUGOID_SKIP_DOCKER_INSTALL` | `false`; `true` requires an existing local Engine/Compose. |
| `ZUGOID_LIVEKIT` | `true` on first install. Set `false` to use a separate media server. Existing installations keep their media configuration when upgraded. |
| `ZUGOID_LIVEKIT_IP` | Advertised IPv4 for the bundled LiveKit. Defaults to the domain's sole IPv4 address and is looked up again on restore. Set this explicitly on install or restore to override it. |
| `ZUGOID_BACKUP_DIR` | Separate `/var/backups/zugoid/<installation-key>`; never inside `ZUGOID_DIR`. |
| `ZUGOID_BACKUP_KEEP` | `7` manual TAR exports by default, saved to `.env` on first install. Snapshots are pruned separately. |

Inputs are used on first install; reruns preserve saved values. To add providers, edit private `.env` using [the supported integration keys](../self-host/.env.example), then `zugoid start`. Version selection happens through the installer/release command, not by editing a version environment variable. Use [incremental snapshots](../content/docs/self-host/vps.md#incremental-snapshots) for an optional weekly systemd timer. Automatic updates, ARM64 release artifacts and sslip.io fallback are deferred; non-default `ZUGOID_AUTOUPDATE`/`ZUGOID_BACKUP_SCHEDULE` inputs fail explicitly. Local ARM64 development is supported independently.

LiveKit ships in the checksum-verified runtime archive. `zugoid doctor` checks that it answers through Caddy. Verify actual media with clients on separate networks. An optional Compute installation checks the RAM and disk available after the Server and LiveKit start. Free capacity and rerun the same installer with Compute selected if the first attempt skipped the node.

## Incremental recovery

Both backup formats use the online capture helper embedded in the verified installer. Its pinned Python container runs without network access, copies Caddy state separately, then runs as the workerd user. It takes SQLite online backups with a read transaction per database and runs `quick_check` on each copy. It pins the current workerd R2 records and blobs with hard links, replays directory changes via Linux inotify around the D1 read transaction, checks object and multipart references and pins large KV values referenced by the copied index. Event overflow, missing content or unreadable databases fail the backup. Keep this helper and its integration test aligned with the pinned workerd storage layout.

The temporary `.zugoid-snapshot` tree lives on the local workerd volume. It needs space for database copies and files deleted or replaced during capture. The CLI releases it after use and discards leftovers on the next backup. This gives a consistent copy per database, with no global transaction across independent Durable Objects, KV, files and gateway state.

Both `restore <snapshot-id>` and `restore-snapshot <snapshot-id>` resolve a full snapshot and restore directly into the three Docker volumes. The only staged payloads are the configuration and published runtime. The CLI keeps a private `.zugoid-restore` file in the new directory until volume recovery and configuration installation finish. A retry checks the full snapshot ID, a random token on the three volumes, Compose ownership and the absence of attached containers. Live installations and mismatches are refused. Restic restores with verification. Only `restore <archive-file>` invokes the legacy TAR reader.

The pinned restic container has no network access. It reads the staged view and installation files through read-only mounts. The repository and password file are separate mounts. Explicit pruning retains the requested count per Server and tag group. Old TAR checkpoints are independent of restic retention. Backups and recovery use the installation lock. Uninstall removes the timer and retains the repository. Run `bash scripts/test-vps-snapshots.sh` on a local Docker host to exercise live workerd writes, TAR and restic recovery, deduplication, missing blobs and pruning on disposable volumes.

## Verification

`tests/unit/vps-release.test.ts` checks exact Compose/runtime/commit pins, Bash truncation and SemVer. `scripts/test-vps-installer.mjs` exercises the actual installer against a simulated Docker/network boundary in a disposable Linux container: tar/checksum tamper before host changes, rerun secret preservation, upgrade/downgrade, failure after persistent mutation and data rollback, backup/cold restore, foreign-resource refusal and precise purge.

```sh
docker run --rm -v "$PWD:/repo:ro" -w /repo node:24.21.0-bookworm-slim bash -c '
  apt-get update -qq &&
  apt-get install -y -qq curl jq openssl util-linux iproute2 >/dev/null &&
  node scripts/test-vps-installer.mjs'
```

The `self-host` CI job also runs `scripts/test-vps-live.mjs` on a real amd64 Docker daemon using the built workerd image, VPS Compose and HTTP through Caddy. It claims an owner, verifies messages/files/WebSockets, reruns install without rotating secrets, backs up, purges live data and restores the same UUID/session/message/file into a new installation. GitHub release downloads are redirected to generated checksum fixtures; this does not prove publication, apt installation on a fresh VM or public ACME.

Before advertising production one-command setup, record fresh Debian 12 and Ubuntu 24.04 VM runs with real DNS/HTTPS, browser owner/invite/chat/files/realtime, rerun identity, real N→N+1 upgrade/rollback, off-host cold restore and the published script digest/content type. Those checks require a new immutable release and disposable VPS targets; feature CI/Preview does not replace them.

## Optional Software Factory

A fresh install can opt in with `ZUGOID_FACTORY=true ZUGOID_SHARED_KERNEL_TRUSTED=1`. On an existing Server run `sudo zugoid factory enable --trust-shared-kernel`. The same pinned CLI verifies the Node and box image release artifacts, checks Linux/Docker/disk/RAM/loop mounts, installs a private root systemd service and pairs it automatically after Owner claim. Shared-kernel Docker is for trusted code/users. No source build or registry is required.

The enable step checks `/run/systemd/system` before it writes Factory files. Without systemd, add `--no-systemd` (or `ZUGOID_FACTORY_NO_SYSTEMD=1`) and start the released node with the four variables in `factory/factory.env`, as described in [Software Factory](software-factory.md). `status` and `logs` fail clearly in that case. The box image is verified against the release's image id, config digest and index digest, so a classic Docker image store and containerd both match the published pin. `ZUGOID_NO_TLS=true` with a `127.0.0.1` domain binds the gateway to loopback. If only Factory fails during a new install, the Server stays installed and the script prints the retry command. A later install with `ZUGOID_FACTORY=true` and no executor prints that command instead of exiting silently.

Use `sudo zugoid factory status`, `logs`, `restart`, `disable`, `backup` and `remove --keep-source`. Task disks, the Node's credential and box records, and off-host backups are retained by disable/removal. Task disks are not part of the ordinary Server Compose backup; export them separately while the service is stopped. `zugoid upgrade` replaces the local Node with the new release's daemon and box image after the Server is healthy, while its service is installed, and `sudo zugoid factory enable --trust-shared-kernel` does it at any time. The Node keeps its ID, pairing, boxes and Task disks, and re-registers its new capabilities with the host signature as it starts; a failed replacement never rolls back the Server. Workspace disks of the per-command Factory before 0.0.10 stay until `zugoid factory release-old-disks --yes`. Existing remote Nodes/environments are not replaced. See [Software Factory](software-factory.md).
