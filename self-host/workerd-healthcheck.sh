#!/bin/sh
set -eu
body=$(curl -fsS --connect-timeout 1 --max-time 3 http://127.0.0.1:8080/api/setup/health)
printf '%s' "$body" | jq -es 'length == 1 and (.[0] | .ok == true and .migrated == true)' >/dev/null 2>&1
