#!/usr/bin/env bash
# F-218: stop playerCall falling asleep, and record how far Google is from the house.
# Runs from cron on forged every 5 minutes. A preflight reaches the server but carries no sign-in
# or data and runs no player action.
#   keep-awake.sh            one ping, one log line: time, answer, network ms, server ms
#   keep-awake.sh --report   the last 24 hours in plain words
# network = one round trip to Google (the TCP handshake, DNS left out); server = the wait for the
# answer once connected, which is where a sleeping server shows up.
set -u
URL="${KEEP_AWAKE_URL:-https://us-central1-f1-app-18077.cloudfunctions.net/playerCall}"
LOG="${KEEP_AWAKE_LOG:-$HOME/keep-awake.log}"
KEEP=9000 # about a month

if [ "${1:-}" = --report ]; then
  [ -s "$LOG" ] || { echo "No pings recorded yet."; exit 1; }
  since=$(date -u -d '24 hours ago' +%FT%TZ)
  pick() { awk -v s="$since" -v c="$1" '$1 >= s && $2 == 204 { print $c }' "$LOG" | sort -n; }
  stat() { pick "$1" | awk '{ v[NR] = $1 } END { if (!NR) { print "none"; exit } m = int((NR + 1) / 2); p = int(NR * 0.95 + 0.999); printf "typical %d ms, slow (1 in 20) %d ms, worst %d ms\n", v[m], v[p], v[NR] }'; }
  awk -v s="$since" '$1 >= s { n++; if ($2 != 204) bad++; else if ($4 > 1000) slept++ } END { printf "Last 24 hours: %d pings, %d failed, %d found the server asleep\n", n, bad, slept }' "$LOG"
  echo "House to Google: $(stat 3)"
  echo "Server answer:   $(stat 4)"
  exit 0
fi

read -r code dns conn tls first < <(curl -s -o /dev/null -m 30 -X OPTIONS \
  -w '%{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer}\n' \
  -H 'Origin: https://undercut.humannpc.com' -H 'Access-Control-Request-Method: POST' "$URL")
awk -v t="$(date -u +%FT%TZ)" -v c="$code" -v d="$dns" -v n="$conn" -v s="$tls" -v f="$first" \
  'BEGIN { ok = c == 204; printf "%s %s %d %d\n", t, c, ok ? (n - d) * 1000 + 0.5 : 0, ok ? (f - s) * 1000 + 0.5 : 0 }' >> "$LOG"
if [ "$(wc -l < "$LOG")" -gt $((KEEP + 500)) ]; then tail -n "$KEEP" "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
[ "$code" = 204 ]
