#!/bin/sh
set -eu
cd "$(dirname "$0")"
npm ci
npm exec -- playwright install chromium
npm test
npm run build
