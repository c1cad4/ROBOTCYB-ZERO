# Isolated Telegram delivery acceptance

Do not deploy this Worker to the main bot, add a webhook or schedule, or bind the
main bot's database. It calls the normal news and reminder delivery functions
directly; it does not prove that the configured production cron fires.

Use a new empty D1, with migrations 0004 and 0006 and this directory's schema.
Bind it only as DELIVERY_PILOT_DB to an operator-only test preview. Use an owned
BOB_PILOT_TOKEN as a secret. Add exactly one short-lived authorization row with
id robotcyb-delivery-test-20261220, the verified private group ID, a SHA-256 digest
of a cryptographically random 32-byte hex key, and an expiration no more than one
hour away. Keep the key and Telegram identifiers out of the repository and logs.

Send authenticated GET /status before any POST. A ready result checks the
empty test database, BOB membership, exact non-public group, group creator
username and an accessible private chat. Only after ready, send one POST /run
with X-RobotCYB-Test-Key. The fixture posts one labelled sample news bulletin
and one labelled reminder, using the same worker functions tested in CI.
Record receipts using an authenticated GET /status. If the result is ambiguous,
reconcile from receipts and messages; do not clear the reservation or repeat.
Restore the test preview, leaving the live webhook and schedules unchanged.
