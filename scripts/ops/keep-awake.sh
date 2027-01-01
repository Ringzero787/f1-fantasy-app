#!/usr/bin/env bash
# F-218: stop playerCall falling asleep. Runs from cron on forged every 5 minutes.
# A preflight reaches the server but carries no sign-in or data and runs no player action.
# Prints only when something is wrong.
set -u
URL="${KEEP_AWAKE_URL:-https://us-central1-f1-app-18077.cloudfunctions.net/playerCall}"
code=$(curl -s -o /dev/null -m 30 -X OPTIONS -w '%{http_code}' \
  -H 'Origin: https://undercut.humannpc.com' -H 'Access-Control-Request-Method: POST' "$URL")
[ "$code" = 204 ] && exit 0
echo "$(date -Is) playerCall ping answered $code"
exit 1
