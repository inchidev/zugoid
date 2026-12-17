#!/usr/bin/env bash
# Run only against disposable named volumes. No managed installation is used.
set -eo pipefail
umask 077
project=zugoid-vps-$(openssl rand -hex 6)
version=0.1.0
volume_keys=(workerd-data caddy-data caddy-config)
test_root=$(mktemp -d "$PWD/.snapshot-test-XXXXXXXX")
# shellcheck disable=SC2034 # sourced installer functions read these
stage=$test_root/stage dir=$test_root/instance backup_dir=$test_root/backups backup_result=
mkdir "$dir" "$stage"
finish() {
  if [[ -n $guard_pid ]]; then close_guard; fi
  if [[ -n $writer ]]; then kill "$writer" 2>/dev/null || true; fi
  docker rm -f "$project" >/dev/null 2>&1 || true
  for key in "${volume_keys[@]}"; do docker volume rm "${project}_$key" >/dev/null || true; done
  rm -rf -- "$test_root"
}
trap finish EXIT
node --input-type=module - "$dir" "$version" <<'NODE'
import { buildVpsRelease } from './scripts/build-vps-release.mjs'
await buildVpsRelease({ directory: process.argv[2], runtime: 'self-host/install/install.sh', version: process.argv[3], commit: '1'.repeat(40) })
NODE
sed '$d' "$dir/zugoid" > "$test_root/functions"
source "$test_root/functions"
docker() { command docker "$@"; }
compose() { fail 'Online backup invoked Compose'; }
compose_up() { fail 'Online backup restarted the stack'; }
for file in .zugoid-managed zugoid-release.json; do printf test > "$dir/$file"; done
echo "ZUGOID_RUNTIME='workerd'" > "$dir/.env"
for key in "${volume_keys[@]}"; do
  docker volume create --label "com.docker.compose.project=$project" "${project}_$key" >/dev/null
done
live() { docker run --rm -v "${project}_workerd-data:/data" alpine:3.24 sh -ec "$1"; }
live "echo $version > /data/.zugoid-version; chown -R 10001:10001 /data"

mkdir "$test_root/app"
cat > "$test_root/app/wrangler.json" <<'JSON'
{"no_bundle":true,"name":"test","main":"worker.mjs","compatibility_date":"2026-10-01",
 "d1_databases":[{"binding":"DB","database_name":"zugoid","database_id":"1234"}],
 "kv_namespaces":[{"binding":"KV","id":"123"}],"r2_buckets":[{"binding":"FILES","bucket_name":"files"}],
 "durable_objects":{"bindings":[{"name":"DO","class_name":"Example"}]},
 "migrations":[{"tag":"v1","new_sqlite_classes":["Example"]}]}
JSON
cat > "$test_root/app/worker.mjs" <<'JS'
import { DurableObject } from 'cloudflare:workers'
export class Example extends DurableObject {
  async fetch(req) {
    if (new URL(req.url).pathname === '/seed') await this.ctx.storage.put('value', 'durable')
    return new Response(await this.ctx.storage.get('value'))
  }
}
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname
    if (path === '/health') return new Response('ok')
    if (path === '/migrate') {
      await env.DB.prepare('DROP TABLE x').run()
      return new Response('ok')
    }
    if (path === '/write') {
      await env.DB.prepare('INSERT INTO x VALUES (1)').run()
      await env.FILES.put('moving', crypto.randomUUID())
      return new Response('ok')
    }
    if (path === '/replace') {
      await env.FILES.put('model', 'new')
      await env.KV.put('large', 'new')
      return new Response('ok')
    }
    if (path === '/seed') {
      await env.DB.prepare('CREATE TABLE x (id INTEGER)').run()
      await env.DB.prepare('INSERT INTO x VALUES (1)').run()
      const model = new Uint8Array(12 * 1024 * 1024)
      for (let i = 0; i < model.length; i += 65536) crypto.getRandomValues(model.subarray(i, i + 65536))
      await env.FILES.put('model', model)
      const upload = await env.FILES.createMultipartUpload('pending')
      await upload.uploadPart(1, 'first part')
      await env.KV.put('large', 'a'.repeat(100000))
      return env.DO.getByName('obj').fetch(req)
    }
    const count = await env.DB.prepare('SELECT count(*) AS n FROM x').first('n')
    const model = await env.FILES.get('model')
    const kv = await env.KV.get('large')
    const obj = await env.DO.getByName('obj').fetch(req)
    const digest = await crypto.subtle.digest('SHA-256', await model.arrayBuffer())
    return new Response([count, model.size, new Uint8Array(digest).join(','), kv.length, await obj.text()].join(' '))
  }
}
JS
chmod 755 "$test_root/app"; chmod 644 "$test_root/app/"*
start_runtime() {
  docker run -d -w /app --name "$project" --user 10001:10001 -p 127.0.0.1::8080 \
    -v "$test_root/app:/app:ro" -v "${project}_workerd-data:/data" \
    --entrypoint /usr/local/bin/workerd cloudflare/workerd:1.20261214.1@sha256:dd4e8f3865c868bab854bd87c7c391bd05593c2865bf95d6ff8e03944318098a \
    serve --experimental /app/wrangler.json --data-dir /data --socket-addr 'http=*:8080' >/dev/null
  url="http://$(docker port "$project" 8080)"
  for _ in {1..50}; do if curl -fs "$url/health" >/dev/null; then return; fi; sleep 0.2; done
  docker logs "$project"
  fail 'workerd did not start'
}
start_runtime
curl -fsS "$url/seed" >/dev/null
seed=$(curl -fsS "$url/read")
[[ $seed == "1 12582912 "*' 100000 durable' ]]
(
  while [[ ! -e $test_root/done ]]; do
    curl -fsS --max-time 5 "$url/write" >> "$test_root/writes"
    sleep 0.05
  done
) &
writer=$!
incremental_backup
snapshot_mounts=()
first=$backup_result
rm -rf "$stage/config" "$stage/gateway"
upgrade_checkpoint full
checkpoint=$backup_result
[[ $checkpoint != "$first" ]]
cmp "$dir/.env" "$stage/restore/.env"
test -z "$(find "$backup_dir" -name '*.tar*')"
echo "PASS: storage upgrade reused the existing repository, no TAR created"
snapshot_repo snapshots --json | node -e 'const a=JSON.parse(require("fs").readFileSync(0)); if(a.length!==2 || !(a[1].summary.data_added<1000000))throw Error("Deduplication failed")'
rm -rf "$stage/gateway" "$stage/config" "$stage/restore"
export_archive
touch "$test_root/done"
wait "$writer"
writer=''
test "$(wc -c < "$test_root/writes")" -gt 20
live 'test ! -e /data/.zugoid-snapshot'
curl -fsS "$url/replace" >/dev/null
reset_runtime() {
  docker rm -f "$project" >/dev/null
  for key in "${volume_keys[@]}"; do docker volume rm "${project}_$key" >/dev/null; done
}
check_restored() {
  live 'test ! -e /data/.zugoid-snapshot; test -z "$(find /data -name "*-wal" -o -name "*-shm")"; chown -R 10001:10001 /data'
  start_runtime
  local restored
  restored=$(curl -fsS "$url/read")
  [[ ${restored%% *} -gt 1 && ${restored#* } == "${seed#* }" ]]
}
reset_runtime
mkdir "$stage/restore"
tar -xzf "$backup_result" -C "$stage/restore"
restore_volumes
check_restored
reset_runtime
rm -rf "$stage/restore"
mkdir "$stage/restore"
# shellcheck disable=SC2034 # read by snapshot_repo
snapshot_mounts=(--mount "type=bind,src=$stage/restore,dst=/target")
snapshot_repo restore "$checkpoint:/config" --target /target --verify
cmp "$dir/.env" "$stage/restore/.env"
# Simulate a host interruption just after the largest volume. Only the
# same snapshot can resume and a live installation has no recovery marker.
resume_volume_test() {
  local dir=$test_root/restored status=0
  set +e
  (
    set -e
    docker() {
      if [[ $* == *":/caddy-data --target"* ]]; then exit 79; fi
      command docker "$@"
    }
    restore_snapshot_volumes "$checkpoint"
  )
  status=$?
  set -e
  [[ $status == 79 && -f $dir/.zugoid-restore ]]
  live 'test -f /data/.zugoid-version'
  if (restore_snapshot_volumes "$(openssl rand -hex 32)"); then fail 'Accepted a different snapshot on resume'; fi
  restore_snapshot_volumes "$checkpoint"
  rm "$dir/.zugoid-restore"
  if (restore_snapshot_volumes "$checkpoint"); then fail 'Accepted an existing installation'; fi
}
resume_volume_test
check_restored
rm -rf "$stage/restore"
upgrade_checkpoint code
rm -rf "$stage/config" "$stage/marker"
snapshot_repo snapshots --json "$backup_result" | jq -e '.[0].tags == ["zugoid-code"]' >/dev/null

# A late write must survive failure even after the candidate drops a table.
rm -rf "$stage/restore"
upgrade_checkpoint core
snapshot_repo snapshots --json "$backup_result" | jq -e '.[0].tags == ["zugoid-core"]' >/dev/null
snapshots prune 1 --yes
snapshots check
snapshot_repo snapshots --json | jq -e '([.[].tags[]] | sort) == ["zugoid","zugoid-code","zugoid-core"]' >/dev/null
start_guard
curl -fsS "$url/write" >/dev/null
late=$(curl -fsS "$url/read")
docker rm -f "$project" >/dev/null
guard_request pin pinned
start_runtime
curl -fsS "$url/migrate" >/dev/null
docker rm -f "$project" >/dev/null
guard_request rollback restored
close_guard
start_runtime
[[ $(curl -fsS "$url/read") == "$late" ]]
echo 'PASS: D1 rollback preserved the last write after the online checkpoint'

# Releasing the reader after a healthy start preserves the candidate commits.
start_guard
docker rm -f "$project" >/dev/null
guard_request pin pinned
start_runtime
curl -fsS "$url/write" >/dev/null
guard_request commit released
close_guard
after=$(curl -fsS "$url/read")
[[ ${after%% *} -eq $((${late%% *} + 1)) ]]
echo 'PASS: successful cutover retained candidate writes'

# A broken object must fail capture, never stop workerd or publish a snapshot.
rm -rf "$stage/gateway"
live 'rm /data/r2/blobs/*'
if (prepare_online_view) > "$test_root/rejected" 2>&1; then fail 'Accepted a missing R2 blob'; fi
grep -q 'FileNotFoundError' "$test_root/rejected"
curl -fsS "$url/health" >/dev/null
clear_online_view
echo 'PASS: live D1/R2 writes, KV and Durable Object recovery, deduplication, TAR, pruning and verification'
