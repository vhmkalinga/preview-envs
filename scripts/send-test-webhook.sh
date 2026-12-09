#!/usr/bin/env bash
# Send a signed pull_request event to a running controller, e.g. to try it locally:
#   GITHUB_WEBHOOK_SECRET=dev ./scripts/send-test-webhook.sh http://localhost:8080 opened 42
set -euo pipefail
URL="${1:?controller base URL}"; ACTION="${2:-opened}"; PR="${3:-1}"
SECRET="${GITHUB_WEBHOOK_SECRET:?set GITHUB_WEBHOOK_SECRET}"
SHA="${SHA:-$(openssl rand -hex 20)}"
STATE=open; [ "$ACTION" = closed ] && STATE=closed
BODY=$(cat <<JSON
{"action":"$ACTION","installation":{"id":${INSTALLATION_ID:-1}},
 "repository":{"full_name":"${REPO:-OWNER/demo-app}"},
 "pull_request":{"number":$PR,"state":"$STATE","title":"Test PR $PR","user":{"login":"tester"},
   "head":{"sha":"$SHA","ref":"test-branch"},"labels":[]}}
JSON
)
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')"
curl -sS -X POST "$URL/webhooks/github" \
  -H "content-type: application/json" -H "x-github-event: pull_request" \
  -H "x-github-delivery: test-$(date +%s)" -H "x-hub-signature-256: $SIG" \
  --data-binary "$BODY"; echo
