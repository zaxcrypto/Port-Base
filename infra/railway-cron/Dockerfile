# One pass of the payment worker: each run calls GET /api/cron/payments once, then GET /api/cron/x-reply-claims
# about once a minute if X_REPLIES_URL is set, and exits. Railway runs it on the service's Cron Schedule
# (*/5 * * * *, Railway's shortest interval), set in the service settings.
FROM curlimages/curl:8.11.1
COPY run.sh /run.sh
ENTRYPOINT ["/bin/sh", "/run.sh"]
