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
# The LAN link to the NAS sometimes drops: every remote call is retried, and the build runs detached.
SSH=nas
nas() {
  local i
  for i in 1 2 3 4 5; do
    ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$NAS" "$@" && return 0
    local rc=$?; [ $rc -eq 255 ] || return $rc   # 255 = ssh/connection error; anything else is the command's own failure
    echo "  (ssh failed, retry $i)" >&2; sleep 5
  done
  return 255
}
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
  $SSH "mkdir -p $NAS_DIR/backups && chmod 700 $NAS_DIR/backups && f=$NAS_DIR/backups/epg-$(date +%Y%m%d-%H%M%S)-pre-$REV.dump && /usr/local/bin/docker exec epg-postgres-1 pg_dump -U epg -d epg -Fc -Z 6 > \$f && chmod 600 \$f && synoacltool -del \$f >/dev/null 2>&1; ls -t $NAS_DIR/backups/*.dump | tail -n +6 | xargs -r rm -f && ls -lh $NAS_DIR/backups | tail -n +2"
else
  echo "▸ no pending migrations"
fi

echo "▸ shipping code"
$GIT archive --format=tar HEAD > /tmp/epg-deploy-$REV.tar
size=$(wc -c < /tmp/epg-deploy-$REV.tar | tr -d ' ')
for i in 1 2 3 4 5; do   # reopen the file on every try (a retried stdin would be empty)
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$NAS" "cat > /tmp/epg-deploy.tar" < /tmp/epg-deploy-$REV.tar &&
    [ "$($SSH "wc -c < /tmp/epg-deploy.tar" | tr -d ' ')" = "$size" ] && break
  [ $i = 5 ] && { echo "✗ upload failed"; exit 1; }
  echo "  (upload failed, retry $i)" >&2; sleep 5
done
rm -f /tmp/epg-deploy-$REV.tar
$SSH "cd $NAS_DIR && tar xf /tmp/epg-deploy.tar && rm /tmp/epg-deploy.tar && echo $REV > REVISION"
echo "▸ building and restarting (detached on the NAS; log: $NAS_DIR/deploy.log)"
$SSH "rm -f $NAS_DIR/deploy.exit; nohup sh -c '$DCN up -d --build > deploy.log 2>&1; echo \$? > deploy.exit' >/dev/null 2>&1 &"
for i in $(seq 1 180); do
  rc=$($SSH "cat $NAS_DIR/deploy.exit 2>/dev/null" || true)
  [ -n "$rc" ] && break
  sleep 5
done
$SSH "tail -4 $NAS_DIR/deploy.log" || true
[ "$rc" = 0 ] || { echo "✗ build/restart failed (exit '${rc:-timeout}') — see $NAS_DIR/deploy.log"; exit 1; }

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
