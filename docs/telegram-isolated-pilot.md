# Telegram isolated pilot

This branch is not a deployment. No trigger, webhook, HTTP dispatch endpoint, or
Telegram group configuration is installed by these changes.

- **SCOUT**: absent `SCOUT_PILOT_TARGET`, the existing group/topic behavior
  remains unchanged. The optional target is one verified private group ID, with
  an optional explicit topic ID (`-1000000000000:123`; placeholder example).
  A malformed target fails closed and any explicit target replaces the default,
  never expands it. Validate the numeric group and existing sender allowlist.
  The change does not add a bot identity or provision credentials. Do not start
  a competing poller using a credential already served by another worker.
- **News**: a protected operator-only runner may call `publishPinnedPilotNews`
  with server-side, immutable staging configuration. The runner must verify the
  actual staging D1 binding, authorize the operator, and pin the approved
  private chat, bot, admin, source release, and expiry. Do not expose this as
  an unauthenticated route or trust client-supplied runtime, database or plan.
  Use an isolated bot identity; verify the destination before providing
  config. It does not create or alter any recurring settings.
- Apply `0008_social_news_attempts.sql` only to the intended staging database.
  One fresh, verified release goes into one private chat. A repeat with the
  same chat and release does not send. A missing/mismatched receipt returns
  unknown, never permission to resend. Reconcile read-only first.
- In the live test, verify exactly one Telegram message and its numeric ID in
  the confirmed staging receipt. An identical second invocation must not send.
  Keep all recurring news slots off and do not switch webhooks.

Run `npm test` before any protected staging rollout.

The operator CLI is `node scripts/news-pilot-once.mjs --preflight`, then
`--send-once` only with the approved short-lived plan. Supply the staging
account/database, D1 token, independent Telegram bot token and approved plan
through the operator's secure runtime environment. Never put tokens, real
chat IDs or approved plans in repository files or messages. Preflight checks
the actual Cloudflare database name and bot identity and refuses a bot with a
configured webhook. The CLI has no workflow dispatch or scheduled trigger.
