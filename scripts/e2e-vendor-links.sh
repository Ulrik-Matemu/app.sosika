#!/usr/bin/env bash
# End-to-end check of the vendor-link order flow (V1) against the LOCAL
# Firestore emulator and a local dev Worker. Touches no real project and
# sends no SMS (workers/.dev.vars must have an empty SENDAFRICA_API_KEY).
#
#   cd scripts && npm install          # once
#   firebase emulators:exec --only firestore --project sosika-dev \
#     "bash scripts/e2e-vendor-links.sh $PWD"
#
# Needs Java 21 for the emulator (JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64).
set -u
REPO="$1"
PORT="${E2E_PORT:-8799}"
LOG="${TMPDIR:-/tmp}/sosika-e2e-wrangler.log"
: "${FIRESTORE_EMULATOR_HOST:?run this inside firebase emulators:exec}"
cd "$REPO/workers"
npx wrangler dev --env dev --port "$PORT" --test-scheduled --var "FIRESTORE_EMULATOR_HOST:$FIRESTORE_EMULATOR_HOST" > "$LOG" 2>&1 &
WPID=$!
for i in $(seq 1 60); do curl -s -m 2 localhost:$PORT/health >/dev/null && break; sleep 1; done
node "$REPO/scripts/seed-dev.mjs" --apply | tail -1
node "$REPO/scripts/e2e-vendor-links.mjs" "$REPO" http://localhost:$PORT
RC=$?
kill $WPID 2>/dev/null
echo "Worker log: $LOG"
exit $RC
