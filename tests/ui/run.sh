#!/bin/sh
# MiTu's browser tests in real Chrome, against the built jar (./mvnw -DskipTests package first):
#   - one server with no AI key, with 14 days of seeded usage counts: stats page, chat, extras
#   - one server against a fake Gemini (fake-gemini.mjs, slow on purpose): upload, ask at once, summary later
# The chat tests mock only the AI's answer stream; uploads, share, sync and files hit the real server.
# Needs Java 21, Node 20+ and Chrome (or CHROME_PATH). Screenshots land in tests/ui/out.
set -e
cd "$(dirname "$0")"
JAR=$(ls ../../target/mitu-ai-*.jar 2>/dev/null | head -1)
[ -n "$JAR" ] || { echo "No jar: run ./mvnw -DskipTests package first"; exit 1; }
[ -d node_modules ] || npm ci --silent
P1=${MITU_TEST_PORT:-18084}
P2=$((P1 + 1))
PF=$((P1 + 15))
WORK=$(mktemp -d)
PIDS=""
status=0
finish() {
  [ -n "$PIDS" ] && kill $PIDS 2>/dev/null || true
  if [ "$status" != 0 ]; then
    for f in "$WORK"/*.log; do echo "--- last lines of $(basename "$f")"; tail -15 "$f"; done
  fi
  rm -rf "$WORK"
}
trap finish EXIT
rm -rf out

node seed-stats.mjs "$WORK/plain"
node fake-gemini.mjs "$PF" > "$WORK/fake-gemini.log" 2>&1 &
PIDS="$!"
MITU_DATA_DIR="$WORK/plain" PORT=$P1 GEMINI_API_KEY= java -jar "$JAR" > "$WORK/mitu-no-key.log" 2>&1 &
PIDS="$PIDS $!"
MITU_DATA_DIR="$WORK/fake" PORT=$P2 GEMINI_API_KEY=fake-key java -jar "$JAR" \
  --mitu.gemini.base-url="http://127.0.0.1:$PF/v1beta/models/" > "$WORK/mitu-fake-ai.log" 2>&1 &
PIDS="$PIDS $!"

up() {
  for i in $(seq 1 120); do
    curl -fs "http://localhost:$1/api/status" > /dev/null 2>&1 && return 0
    sleep 1
  done
  echo "MiTu on port $1 did not start"
  status=1
  exit 1
}
up "$P1"
up "$P2"

# stats first: the other tests add uploads to the same server
BASE="http://localhost:$P1" node stats.test.mjs || status=1
BASE="http://localhost:$P1" node chat.test.mjs || status=1
BASE="http://localhost:$P1" node extras.test.mjs || status=1
BASE="http://localhost:$P2" node upload.test.mjs || status=1
[ "$status" = 0 ] && echo "
All browser tests passed" || echo "
Some browser tests failed (see FAIL above)"
exit $status
