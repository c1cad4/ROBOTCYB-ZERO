# Agent Network: next release candidate

This is a test candidate, not an activation instruction. Preserve production
and the current staging route. Keep GUARD in OBSERVE and keep Shieldy active.

## What this block changes

- Reconciles the fresh Agent Network pilot (`a10467f`) with the separately
  tested receipt, weekly story, and council work (`d9adbb7`). The merge keeps
  the newer room privacy restrictions, GUARD rules and deployment preflight.
- BOB handles each eligible Telegram update before recording its durable
  cursor. A transient failure before handling no longer loses the update.
  If a delivery was already claimed, replay after a cursor-write failure
  does not send a duplicate. Process a batch in update-ID order.
- CI for this branch runs only tests. It does not activate a Worker or run a
  migration. The existing staging workflow remains unchanged.

## Release evidence, and what it does not prove

| Gate | Evidence | Still required before public rollout |
| --- | --- | --- |
| Identity, routes, membership | Previous candidate passed the Cloudflare read-only readiness gate | Rerun on this exact commit with the isolated D1 and all four intended bot identities |
| Council | All six directed pairs in fixtures, two owner scopes, replay/restart; farm total 77 in 6 of 7 days | Run all six pairs in the closed Telegram room on the exact candidate; compare reply IDs, not usernames alone |
| GUARD | Real addressed-command receipt previously observed; combined local observer/false-positive tests | Attribute the prior reported reply and confirm complete observe-only live behavior; no new moderator grants |
| News / weekly story | Local Sunday clock, positive Telegram receipts, and no retry on unknown outcome | Live scheduled group digest and private story are different subscriptions; require destination-specific receipts |
| OCR / market | Local real Cyrillic OCR on generated JPEGs; application validates RUB amounts; independent provider and stale-data tests | Live OCR provider with synthetic media, and freshness through the actual bot scheduler |
| Rollback / operational health | Active staging and production baselines read separately; production not touched | Verify rollback in staging and observe error rate, queue lag, delivery confirmations and resource use for 72 hours |

On 20 Dec at the start of this block, Cloudflare showed staging `c10b6e62`
at 100% with an every-minute trigger, GUARD staging `fbbeb7fb`, and production
`2eb4dcb8` at 100%. These are observations of different Workers, not proof
that this candidate or the live Telegram checks passed. Recheck before any
rollout; the minute trigger alone does not prove an outgoing delivery.

Telegram reference: [Bot-to-bot communication](https://core.telegram.org/api/bots/bot-to-bot)
depends on the mode, permissions and message context. Do not equate any current
six-pair fixture with a live capability. Use Telegram as an interface; do not
make durable task state or replay safety depend on Telegram conversation history.
Webhooks and long polling cannot coexist for the same bot.

### Preflight for the live council operator

In the authorized closed pilot, `/council@robotcyb_bot проверка` checks only
the sender's current Telegram administrator status. It never creates a round,
changes permissions, saves an item, or asks SCOUT/BOB to act. It distinguishes
a confirmed administrator, a caller absent from a successful administrator
response, and an unavailable/malformed lookup. A failed room-owner or
participant gate is still fail-closed. Confirm the status from the same
operator before authorizing a new one-shot live round. A generic admin refusal
from an older version does not prove which of the two causes occurred.

### Internal transport integration
The integrated branch now contains an independent opt-in D1 work queue
and `/network test|status|council|stop` in the same closed room.
It preserves the preflight, OCR, Sunday-story and BOB cursor fixes from this
candidate. The synthetic six-direction test verifies real outgoing bot
identities separately from Telegram-native incoming bot-to-bot delivery.
See pilot/agent-room/README.md for the activation and rollback contract.
