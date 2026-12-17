#!/bin/sh
set -eu

app=/opt/zugoid
data=/var/lib/zugoid/workerd
config=/tmp/zugoid/wrangler.json
migration_config=/tmp/zugoid/migration.json
image_version=$(cat "$app/VERSION")

fail() { echo "zugoid: $*" >&2; exit 1; }

: "${PUBLIC_ORIGIN:?set PUBLIC_ORIGIN}" "${SERVER_ID:?set SERVER_ID}"
: "${AUTH_SECRET:?set AUTH_SECRET}" "${SETUP_TOKEN:?set SETUP_TOKEN}"
[ "${#AUTH_SECRET}" -ge 32 ] && [ "${#SETUP_TOKEN}" -ge 32 ] || fail 'AUTH_SECRET and SETUP_TOKEN must be at least 32 characters.'
if [ -n "${ADMIN_PASSWORD:-}" ]; then
  [ "${#ADMIN_PASSWORD}" -ge 12 ] || fail 'ADMIN_PASSWORD must be at least 12 characters.'
  export ADMIN_SERVER="${ADMIN_SERVER:-${APP_NAME:-Zugoid}}"
fi

umask 077
if [ -f "$data/.zugoid-version" ]; then
  data_version=$(cat "$data/.zugoid-version")
  # Prereleases with the same core version use the same schema during development.
  if [ "${image_version%%-*}" != "${data_version%%-*}" ] &&
    [ "$(printf '%s\n%s\n' "${image_version%%-*}" "${data_version%%-*}" | sort -V | head -n 1)" = "${image_version%%-*}" ]; then
    fail "Data was migrated by Zugoid $data_version. Use that release or a newer image."
  fi
fi

mkdir -p "$(dirname "$config")"
ZUGOID_MIGRATION_TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
printf 'Authorization: Bearer %s\n' "$ZUGOID_MIGRATION_TOKEN" > /tmp/zugoid/migration-header
jq --rawfile keys "$app/workerd-vars.txt" '
  .vars += ($keys | split("\n") | map(select(. != "" and env[.] != null and env[.] != "") | {key: ., value: env[.]}) | from_entries)
  | .main = "/opt/zugoid/worker.mjs"
  | .assets.directory = "/opt/zugoid/.output/public"
' "$app/wrangler.json" > "$config"

# The gateway can reach the Server only after this migration process has exited.
ZUGOID_MIGRATION_TOKEN="$ZUGOID_MIGRATION_TOKEN" jq 'del(.triggers) | .vars.ZUGOID_MIGRATION_TOKEN = env.ZUGOID_MIGRATION_TOKEN' "$config" > "$migration_config"
workerd serve --experimental "$migration_config" --data-dir "$data" --socket-addr http=127.0.0.1:8081 &
worker=$!
stop() { kill -TERM "$worker" 2>/dev/null || true; wait "$worker" 2>/dev/null || true; }
trap stop EXIT
trap 'exit 1' INT TERM
attempt=0
until [ "$(curl -s --connect-timeout 1 --max-time 1 -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/.zugoid/migrate)" = 404 ]; do
  kill -0 "$worker" 2>/dev/null || fail 'workerd exited before migrations.'
  attempt=$((attempt + 1))
  [ "$attempt" -lt 60 ] || fail 'workerd did not start.'
  sleep 1
done
curl -fsS --connect-timeout 1 --max-time 600 -X POST -H @/tmp/zugoid/migration-header http://127.0.0.1:8081/.zugoid/migrate ||
  fail 'D1 migrations failed.'
printf '%s\n' "$image_version" > "$data/.zugoid-version.new"
mv "$data/.zugoid-version.new" "$data/.zugoid-version"
stop
trap - EXIT INT TERM
rm -f /tmp/zugoid/migration-header "$migration_config"
exec workerd serve --experimental "$config" --data-dir "$data" --socket-addr http=*:8080
