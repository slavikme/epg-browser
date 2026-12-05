#!/usr/bin/env bash
# Verify pending migrations locally before they reach production. Three checks, each must pass:
#   1. fresh:  empty database → all migrations → re-run is a no-op
#   2. prod:   a copy of PRODUCTION's schema (+ its schema_migrations rows) → pending migrations apply cleanly
#   3. dev:    the local dev database (real data) is migrated for real
# Needs the local stack running (docker compose up -d) and ssh access to the NAS.
set -euo pipefail
cd "$(dirname "$0")/.."
NAS="${NAS:-admin@192.168.1.37}"
NAS_DIR="${NAS_DIR:-/volume1/docker/epg-browser}"
DC="docker compose"
psql_local() { $DC exec -T postgres psql -U epg -v ON_ERROR_STOP=1 -qAt "$@"; }
migrate_into() { # db [args]
  local db=$1; shift
  $DC run --rm --no-deps -T -e NPM_CONFIG_UPDATE_NOTIFIER=false -e DATABASE_URL="postgres://epg:epg@postgres:5432/$db" worker npx tsx src/migrate-cli.ts "$@"
}
fresh_db() { psql_local -d postgres -c "DROP DATABASE IF EXISTS $1 WITH (FORCE)" -c "CREATE DATABASE $1 OWNER epg"; }
cleanup() { psql_local -d postgres -c "DROP DATABASE IF EXISTS epg_mt_fresh WITH (FORCE)" -c "DROP DATABASE IF EXISTS epg_mt_prod WITH (FORCE)" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "▸ building worker image"
$DC build -q worker

echo "▸ 1/3 fresh database"
fresh_db epg_mt_fresh
migrate_into epg_mt_fresh
[ "$(migrate_into epg_mt_fresh)" = "up to date" ] || { echo "✗ second run was not a no-op"; exit 1; }

echo "▸ 2/3 copy of production schema"
fresh_db epg_mt_prod
ssh -o BatchMode=yes "$NAS" "/usr/local/bin/docker exec epg-postgres-1 sh -c 'pg_dump -U epg -d epg --schema-only --no-owner; pg_dump -U epg -d epg --data-only -t schema_migrations 2>/dev/null || true'" \
  | psql_local -d epg_mt_prod >/dev/null
echo "  production status:"; migrate_into epg_mt_prod --status | sed 's/^/    /'
migrate_into epg_mt_prod
[ "$(migrate_into epg_mt_prod)" = "up to date" ] || { echo "✗ second run was not a no-op"; exit 1; }

echo "▸ 3/3 local dev database"
migrate_into epg

echo "✓ migrations verified"
