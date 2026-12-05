#!/usr/bin/env bash
# Deploy the committed HEAD to production (the NAS).
#   1. refuse a dirty tree or unpushed commits
#   2. verify migrations locally (scripts/test-migrations.sh) when any are pending in production
#   3. back up the production database
#   4. ship the code, rebuild, restart (the worker applies migrations on start)
#   5. health checks: migration status, web responds
set -euo pipefail
cd "$(dirname "$0")/.."
NAS="${NAS:-admin@192.168.1.37}"
NAS_DIR="${NAS_DIR:-/volume1/docker/epg-browser}"
URL="${URL:-http://192.168.1.37:8098}"
GIT="${GIT:-/Library/Developer/CommandLineTools/usr/bin/git}"
SSH="ssh -o BatchMode=yes -o ServerAliveInterval=30 $NAS"
DCN="cd $NAS_DIR && /usr/local/bin/docker compose -p epg -f docker-compose.yml -f docker-compose.nas.yml"

[ -z "$($GIT status --porcelain)" ] || { echo "✗ uncommitted changes — commit first"; exit 1; }
$GIT fetch -q origin
[ "$($GIT rev-parse HEAD)" = "$($GIT rev-parse '@{u}')" ] || { echo "✗ HEAD is not pushed / not in sync with origin"; exit 1; }
REV=$($GIT rev-parse --short HEAD)
echo "▸ deploying $REV to $NAS"

# Migrations in this revision that production hasn't applied yet.
applied=$($SSH "/usr/local/bin/docker exec epg-postgres-1 psql -U epg -d epg -Atc 'SELECT version FROM schema_migrations' 2>/dev/null" || true)
pending=$(ls worker/src/migrations | grep -E '^[0-9]{4}_' | while read -r f; do grep -qx "${f:0:4}" <<<"$applied" || echo "$f"; done)
if [ -n "$pending" ]; then
  echo "▸ pending migrations:"; sed 's/^/    /' <<<"$pending"
  ./scripts/test-migrations.sh
  echo "▸ backing up production database"
  $SSH "mkdir -p $NAS_DIR/backups && /usr/local/bin/docker exec epg-postgres-1 pg_dump -U epg -d epg -Fc -Z 6 > $NAS_DIR/backups/epg-$(date +%Y%m%d-%H%M%S)-pre-$REV.dump && ls -t $NAS_DIR/backups/*.dump | tail -n +6 | xargs -r rm -f && ls -lh $NAS_DIR/backups | tail -n +2"
else
  echo "▸ no pending migrations"
fi

echo "▸ shipping code"
$GIT archive --format=tar HEAD | $SSH "cd $NAS_DIR && tar xf - && echo $REV > REVISION"
echo "▸ building and restarting"
$SSH "$DCN up -d --build 2>&1 | tail -4"

echo "▸ health checks"
for i in $(seq 1 30); do
  status=$($SSH "$DCN exec -T -e NPM_CONFIG_UPDATE_NOTIFIER=false worker npx tsx src/migrate-cli.ts --status 2>/dev/null" || true)
  [ -n "$status" ] && ! grep -q PENDING <<<"$status" && break
  sleep 4
done
sed 's/^/    /' <<<"$status"
grep -q PENDING <<<"$status" && { echo "✗ migrations still pending — check: $DCN logs worker"; exit 1; }
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$URL/" || true)
[ "$code" = 200 ] || { echo "✗ web returned $code"; exit 1; }
echo "✓ $REV live at $URL"
