#!/usr/bin/env bash
# Run the integrated browser/API suite with a fresh database on the documented synthetic container.
# Usage: scripts/verify-field-notes-demo.sh  (or run from an isolated copy of this worktree).
# Build the backend jar and a frontend production build with PLANTED_API_PROXY_ORIGIN=http://127.0.0.1:28081 first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PG=planted-field-notes-fixture
WEB=http://127.0.0.1:23001
API=http://127.0.0.1:28081
DB="field_full_$(openssl rand -hex 6)"
scratch="$(mktemp -d /tmp/planted-full-demo.XXXXXX)"
api_pid= web_pid= created=
cleanup() {
  if [ -n "$web_pid" ]; then kill -TERM "$web_pid" 2>/dev/null || true; fi
  if [ -n "$api_pid" ]; then kill -TERM "$api_pid" 2>/dev/null || true; fi
  if [ -n "$created" ]; then docker exec "$PG" dropdb --force -U planted "$DB" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

test -z "$(lsof -nP -tiTCP:23001 -sTCP:LISTEN || true)"
test -z "$(lsof -nP -tiTCP:28081 -sTCP:LISTEN || true)"
test "$(docker exec "$PG" psql -XAt -U planted -d planted_fixture -c 'select current_database()')" = planted_fixture
docker exec "$PG" createdb -U planted "$DB"
created=yes
mkdir "$scratch/images"
cp "$ROOT/scripts/field-notes-demo-study.svg" "$scratch/images/fixture-study.svg"
printf 'Synthetic demo logs: %s\n' "$scratch"
env -u OPENAI_API_KEY java -jar "$ROOT/backend/target/planted-backend-0.0.1-SNAPSHOT.jar" \
  --spring.profiles.active=local,field-notes-demo --server.address=127.0.0.1 --server.port=28081 \
  "--spring.datasource.url=jdbc:postgresql://127.0.0.1:25434/$DB" \
  --spring.datasource.username=planted --spring.datasource.password=fixture_only \
  "--planted.storage.local-path=$scratch/images" --planted.weather.enabled=false \
  --planted.outdoor-reminder-refresh.enabled=false --planted.field-notes.retry-seconds=1 \
  "--planted.cors.allowed-origin-patterns[0]=$WEB" >"$scratch/api.log" 2>&1 &
api_pid=$!
ready() {
  local url=$1 budget=$2
  for ((i=0; i<budget; i++)); do
    if curl --noproxy '*' -fsS "$url" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  return 1
}
ready "$API/api/field-notes/plants" 60 || { tail -50 "$scratch/api.log"; exit 1; }
sed "s/planted_fixture/$DB/g" "$ROOT/scripts/field-notes-fixture.sql" |
  docker exec -i "$PG" psql -X -v ON_ERROR_STOP=1 -U planted -d "$DB"
cd "$ROOT/frontend"
export PLANTED_API_PROXY_ORIGIN="$API"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 23001 >"$scratch/web.log" 2>&1 &
web_pid=$!
ready "$WEB/api/field-notes/plants" 30 || { cat "$scratch/web.log"; exit 1; }
export PLANTED_E2E_CONFIRM_SYNTHETIC=yes FIELD_NOTES_TEST_URL="$WEB"
failure=0
node scripts/field-notes-browser.mjs || failure=1
FIELD_NOTES_FOCUS_ONLY=yes node scripts/field-notes-browser.mjs || failure=1
FIELD_NOTES_DISMISS_ONLY=yes node scripts/field-notes-browser.mjs || failure=1
node scripts/field-notes-photo-browser.mjs || failure=1
node scripts/field-notes-advice-smoke.mjs || failure=1
FIELD_NOTES_DETAILS_ONLY=yes node scripts/field-notes-browser.mjs || failure=1
exit "$failure"
