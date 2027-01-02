#!/usr/bin/env bash
set -euo pipefail
export PORT=5000
export FIREBASE_PROJECT_ID=demo-gamehub
export FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export CLIENT_ORIGIN=http://127.0.0.1:5173,http://localhost:5173
PAYSTACK_SECRET_KEY=sk_test_mock node -r ./qa/paystackMock.cjs server.js &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in {1..60}; do
  if curl -fsS --noproxy '*' http://127.0.0.1:5000/health >/dev/null 2>&1; then break; fi
  sleep 0.25
done
if ! curl -fsS --noproxy '*' http://127.0.0.1:5000/health >/dev/null; then
  echo "Game server did not become healthy on port 5000" >&2
  exit 1
fi
node qa/loginNames.cjs
node qa/emulator.cjs
node qa/market.cjs
if [[ -n "${HUB_BROWSER_TEST:-}" ]]; then bash "$HUB_BROWSER_TEST"; fi
