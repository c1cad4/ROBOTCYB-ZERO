# Closed Cloudflare Cron acceptance

Only the temporary BOB Worker with disabled public ingress and a dedicated
CRON_PILOT_DB should run this script. Use an empty, new D1 with migrations 0004
and 0006 and this directory's schema. Never use a production D1 or add a webhook.

Insert exactly one authorization row for robotcyb-cron-test-20261220 with
the closed group ID, private SHA-256 auth digest as in the delivery pilot,
explicit UTC minute in milliseconds, exact cron specification, and expiry
no more than three minutes after that minute. HTTP only exposes authenticated
read-only status. Do not manually trigger the schedule. Leave Cloudflare
time to activate the new trigger before the authorized minute. Check no
attempts before the minute, then inspect trigger_seen, trigger_status,
both attempt counts and both Telegram receipts. Do not repeat an ambiguous
run. Remove the temporary cron, restore the original pilot deployment and
remove the temporary binding. Keep the two receipts, not the authorization key.

The scheduled UTC minute must start on a minute boundary. The event may carry
a seconds offset within that exact minute. A future timestamp, a different
minute or cron string, and expired authorizations are rejected. The SQL claim
uses the configured minute, so duplicates with different seconds cannot replay.
Run node --test test/pilot-cron-e2e.test.js to check both the source and the
standalone bundle. This change does not authorize or reschedule the old run.
