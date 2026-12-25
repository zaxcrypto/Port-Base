#!/bin/sh
# Calls the payment worker once with the web service's CRON_SECRET, logs its report, and exits.
# With X_REPLIES_URL set (the web service's /api/cron/x-reply-claims on fazer.pro), it then reads
# replies on X that pay about once a minute until the next run, since Railway runs cron jobs at
# most every 5 minutes.
# The worker answers HTTP 200 even when a phase failed, so the JSON body must explicitly contain
# `"ok":true` for the run to succeed (preventing redirects or HTML error pages from passing).
set -eu
: "${CRON_URL:?CRON_URL must be set}"
: "${CRON_SECRET:?CRON_SECRET must be set}"

body_file=$(mktemp)
trap 'rm -f "$body_file"' EXIT
curl_status=0
curl --silent --show-error --fail-with-body --max-time 240 \
  --header "Authorization: Bearer ${CRON_SECRET}" \
  --write-out '\nworker answered %{http_code} in %{time_total}s\n' \
  --output "$body_file" \
  "$CRON_URL" || curl_status=$?
cat "$body_file"
printf '\n'
[ "$curl_status" -eq 0 ] || exit "$curl_status"

cron_ok=1
if grep -q '"ok":true' "$body_file"; then
  cron_ok=0
fi

if [ -n "${X_REPLIES_URL:-}" ]; then
  for _ in 1 2 3 4; do
    sleep 50
    # A failed read is logged and retried a minute later, so it doesn't end the run.
    curl --silent --show-error --fail-with-body --max-time 50 \
      --header "Authorization: Bearer ${CRON_SECRET}" \
      --write-out '\nX replies answered %{http_code} in %{time_total}s\n' \
      "$X_REPLIES_URL" || true
  done
fi

exit "$cron_ok"
