#!/usr/bin/env bash
# Run only against disposable named volumes. No managed installation is used.
set -eo pipefail
umask 077
functions=$(mktemp)
sed '$d' self-host/install/install.sh > "$functions"
source "$functions"
rm "$functions"
docker() { command docker "$@"; }
compose() { [[ $1 == stop ]]; }
compose_up() { :; }
project=zugoid-vps-$(openssl rand -hex 6)
volume_keys=(workerd-data caddy-data caddy-config)
test_root=$(mktemp -d "$PWD/.snapshot-test-XXXXXXXX")
stage=$test_root/stage dir=$test_root/instance backup_dir=$test_root/backups
mkdir "$dir" "$stage"
finish() {
  for key in "${volume_keys[@]}"; do docker volume rm "${project}_$key" >/dev/null || true; done
  rm -rf -- "$test_root"
}
trap finish EXIT
for file in .env .zugoid-managed zugoid-compose.yml compose.vps.yml Caddyfile Caddyfile.vps zugoid-release.json zugoid; do printf test > "$dir/$file"; done
for key in "${volume_keys[@]}"; do
  docker volume create --label "com.docker.compose.project=$project" "${project}_$key" >/dev/null
done
live() { docker run --rm -v "${project}_workerd-data:/data" alpine:3.24 sh -ec "$1"; }
live 'dd if=/dev/urandom of=/data/model bs=1M count=12; echo old > /data/message'
incremental_backup
snapshot_mounts=()
first=$(snapshot_repo snapshots --json | node -pe 'JSON.parse(require("fs").readFileSync(0))[0].id')
mv "$stage/config" "$stage/previous"
live 'echo changed > /data/message; mv /data/model /data/renamed'
incremental_backup
snapshot_repo snapshots --json | node -e 'const a=JSON.parse(require("fs").readFileSync(0)); if(a.length!==2 || !(a[1].summary.data_added<1000000))throw Error("Deduplication failed")'
for key in "${volume_keys[@]}"; do docker volume rm "${project}_$key" >/dev/null; done
mkdir "$stage/restore"
snapshot_mounts=(--mount "type=bind,src=$stage/restore,dst=/target")
snapshot_repo restore "$first:/config" --target /target --verify
cmp "$dir/.env" "$stage/restore/.env"
restore_volumes "$first"
live 'test "$(cat /data/message)" = old; test "$(wc -c < /data/model)" = 12582912; test ! -e /data/renamed'
snapshots prune 1 --yes
snapshots check
echo 'PASS: encrypted incremental repo, rename, two snapshots, cold recovery, pruning and verification'
