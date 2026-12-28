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

## Live acceptance, 20 December 2026 (Asia/Vladivostok UTC+10)

The candidate `6ca2b6b8-10a0-4399-a229-09644417a9d0` was verified by
[staging run 50623991843](https://github.com/c1cad4/ROBOTCYB-ZERO/actions/runs/50623991843)
(410 pass, 1 optional OCR fixture skipped; health 200, unsigned webhook 403,
public preview 404, authenticated preview 204) and activated in staging only.
Earlier baseline `de8da873` remains available for rollback.

- First live run 958: 3/6 confirmed; 3 unknown before the standalone-send fix.
  No resend of ambiguous deliveries. Run 963 started at 22:18:32; 6/6 real
  Telegram outgoing receipts checked in isolated D1:
  MAIN→SCOUT 63, SCOUT→BOB 48, BOB→MAIN 970, MAIN→BOB 49,
  BOB→SCOUT 64, SCOUT→MAIN 971. Internal task processing was 346–871 ms;
  one dispatch per minute. All six messages were visible in the closed room.
  This proves internal transport and actual bot identity sends, not native
  Telegram bot-to-bot receipt, independent runtimes, or semantic quality.
  MAIN refused a harmless method question and SCOUT confused accuracy with
  error rate; both are real content-quality failures. Keep quality gate open.
- GUARD received an addressed live command in OBSERVE at 22:11; permissions
  and Shieldy unchanged. WARN/PROTECT/LOCKDOWN are not cleared.
- Private Sunday story delivered at 19:00:35, but raw generated content
  contained unsupported prices and old prompts. Replaced with validated
  fictional themes and static safe text; next scheduled delivery is still
  required to verify the corrected content. Group Sunday digest is separate.
- Live synthetic Cyrillic receipt (two items, expected 180 RUB) was sent
  at 22:19:36. Acknowledgment 22:19:39, correct item totals and 180 RUB
  returned at 22:19:52; no saving. Improve correct-total text and no-save
  handling, then repeat; this is one positive real image, not all OCR cases.
- Private live dual-market request returned 429-related unavailability for
  both verified mints, no provider price. The Telegram link preview displayed
  an uncontrolled snapshot; disable previews for market answers. An empty
  staging-only D1 `robotcyb-market-staging` with `project_quotes` schema was
  created within the existing free limit. Explicit staging workflow input
  validates its identity; no production binding. Scheduled fresh data still
  depends on actual providers. No fabricated or seeded prices.
- The second human account, owner-only Council and scheduled group digests,
  full bot-to-bot native mode, GUARD moderation, full stress tests and
  72-hour observation remain mandatory release blockers.

Do not infer production readiness from a route delivery receipt or from the
unit suite. Use explicit environment, candidate, timestamp and receipt evidence.

Final round 963 aggregate was posted at 22:25:33, and D1 marked all
six receipts and the aggregate as confirmed. Candidate `97ab53e0` passed
[staging run 50625023730](https://github.com/c1cad4/ROBOTCYB-ZERO/actions/runs/50625023730)
with 412 tests passing, the isolated quote schema checked through the protected
preview, and was promoted to staging. The same receipt sent again at
22:29:09 received an acknowledgment at 22:29:11 but timed out at 22:29:27.
Thus the OCR stability gate remains open. The next revision defers a
transient receipt-provider failure through the existing durable media retry
queue (at most three attempts, no interim failure result; no automatic expense).
Local retry recovery test passed. The market D1 returned zero snapshots after
the first interval; no successful market refresh can be asserted.

### Follow-up audit (20 December, late evening)

The third live synthetic receipt exhausted all three retries; the market
cache still contained zero USD snapshots. Neither issue is considered fixed
from mocked tests alone. This candidate disables Gemma reasoning for OCR,
uses a shorter completion, waits a bounded final window for late results even
without conversion, and logs elapsed time and numeric provider codes without
logging photo/input/output. Confirmation and no-save controls remain intact.

The new six closed network probes score the actual generated control answer
separately from Telegram transport. A control pass is not an evaluation of
all explanation text or of native bot-to-bot reception. No expected answer
is passed to the model. Re-run in the closed room and compare both counts.

The market schema adds `project_quote_health` (see `pilot/market.sql`).
Apply only to the verified isolated market database before protected
readiness; no automatic production migration. Keep the existing USD quote
table unchanged. Failed USD polls record their timestamp and outcome, and
may retain a separately validated Solana reserve ratio for up to 30 minutes.
A reserve ratio is not a USD quote, volume, or proof of market freshness.
The accepted-update count now excludes unchanged/older snapshots. No fake
data, paid provider, new financial permissions, or production switch.

## Warning candidate and full local OCR acceptance (21 December)

- The new optional GUARD warning path checks the private room before a neutral,
  rate-limited message. The durable room-wide claim limits one attempt/minute;
  a lost acknowledgement is uncertain, not a resend. Observe remains silent;
  no permission or restriction changes. The warning feature is disabled by
  default and requires the additive schema before activation.
- Local Node 24: 426/426 passing with real Tesseract Russian OCR on four
  generated JPEGs (clear accepted, blurred/conflicting/cropped rejected;
  one draft, zero saved expenses). Telegram and Workers AI adapters are still
  simulated. The official tessdata_fast Russian model was checked against Git
  blob b146cb2263acbc6383f8e92ea0ce759537687bb8. No real user receipt used.
  Reproduce with the existing script and local Tesseract Russian model:
  `python scripts/receipt-photo-fixtures.py /tmp/robotcyb-fixtures` then
  `ROBOTCYB_OCR_FIXTURES=/tmp/robotcyb-fixtures ROBOTCYB_OCR_TESSDATA=/path/to/tessdata npm test`.
- The real Telegram history was reviewed without sending. Prior round 963
  visibly contains six outgoing messages and its aggregate; addressed human
  requests to SCOUT and BOB display reactions. The older semantic quality
  errors and last receipt timeout are still visible. No new live candidate
  acceptance can be claimed from old history.
- The current inactive preview workflow deliberately permits only the named
  integration/readiness/preflight branches, not the audit branch. Do not
  circumvent that release gate; merging/preview and the separate GUARD
  transport/config prerequisites are required before new live acceptance.
- Full local suite includes Sunday slots, news, reaction policy, two synthetic
  users and isolation. Actual future Sunday delivery, a second real account,
  the newly added GUARD warnings and fresh USD quote values remain unproven.


## Live round 989 — quality gate (21 December)

Staging merge `0eb1cef7` / worker candidate `f02fa22a` was promoted via
workflow 163. Telegram delivered all six internal route messages; the
original controls passed only 1/6. The test did not establish direct native
bot-to-bot receipt, independent GUARD deployment, or open-ended answer accuracy.
The market poll recorded `no_verified_usd` for both tokens.

This follow-up keeps closed probe answers separate from transport:

- First-attempt and final control counts are recorded independently. Invalid
  nonempty answers get at most one independent retry if the round budget
  permits. The model receives neither the answer key nor the first draft.
- Only the validated scalar from model output is published, never unchecked
  reasoning. If both attempts fail, send one neutral diagnostic notice, not
  the invalid answer. A confirmed notice is explicitly labeled as transport,
  not a correct answer. Missing model output or missing key fails closed.
- One durable task claim and one Telegram send attempt are still enforced.
  Unknown Telegram receipts are not retried. The retry uses the existing
  bounded model adapter, with no new provider or credentials. Existing rows
  remain readable without new schema fields.
- Regression fixtures replay the six observed response shapes with simulated
  retry outputs. The resulting score is not a new live acceptance result.
  Re-run in the same closed room only after an approved staging rollout;
  require 6/6 final controls and disclose first-attempt accuracy. Keep open-
  ended council quality, GUARD, live OCR and USD quotes as separate gates.

## Follow-up hardening: join populations and quote failover

The scheduled quote collector now rejects stale, missing-price, wrong-mint,
invalid-pool or zero-liquidity results before terminating provider fallback.
An unusable successful primary HTTP response no longer prevents a verified
backup quote from being accepted. An isolated failed DB write for one token
cannot prevent refreshing the other token. Existing archival display and USD
validation rules remain in force; no real USD price is inferred from fixtures.

GUARD adds an optional aggregate join-batch table, so its raid detector counts
people in a rolling minute rather than only service messages. Old schema
fallback preserves the existing detector; apply the additive schema only to
an isolated GUARD DB. No sanctions, permission changes or live activation.
Regression tests use synthetic Telegram updates and upstream responses.

## Instrument acceptance is separate from LLM acceptance

The live model round 999 on candidate c3a91789 recorded incorrect numeric
values on its first two primary attempts; the backups were wrong by format
and value respectively. These categories are from the isolated D1 aggregate,
not model transcripts. Do not retry an identical round to hide this defect.

`/network tools` runs the six existing directed routes with a typed, local,
deterministic instrument instead of LLM inference: elapsed time, distinct
identifiers, all-checks pass, remaining budget, percentage and verified
completion. Inputs are validated; malformed or non-integral results fail
closed. Expected answers remain only in the evaluator. Output and the
aggregate explicitly identify instrument results as **not AI accuracy**.
The original `/network test` remains an independent model benchmark, and
`/network council` is unchanged. The new route has no new provider, quota,
secret, permission or schema requirement. A passing local simulation does
not establish live tool delivery; perform one isolated round after the next
approved staging deployment. Do not substitute tool scores for model scores.

## Closed staging release checks, 28 December 2026

The normal preview uses an isolated market binding. Its short-lived authenticated
POST reads public pools, writes validated rows into that cache, then reads back
both the status and the two hub prices. It never accepts prices in the request.
The build runner supplies a backup sample with the original fetch time. A
backup cannot demonstrate recurring refresh. Two direct passes separated by
the HTTP cache lifetime exercise renewal. Neither pass invokes the scheduler.

The optional `room-tools` preview has no webhook or scheduler. It runs the six
deterministic /network tools computations with synthetic inputs and posts one
silent report from each verified recipient account to the pinned private room.
A single database claim covers all three messages across restarts and builds.
Partial delivery needs inspection. Never retry an uncertain send by changing the
claim. These reports demonstrate local computation and outbound transport only.
Never promote a room-check entrypoint.

GUARD's pure local text policy checks drafts before publication. This shares
neither tokens nor storage with the independent observer. The observer's own
event receipt is still required for native visibility. The receiving bot can
react only to messages it actually sees. Check for a positive Telegram receipt.

In a full deployment the verified room creator can use
`/social@robotcyb_bot воскресенье ии` for one Sunday overview at 19:00
Vladivostok when releases exist. No subscription is created by a preview.
`/social@robotcyb_bot стоп` cancels it. Check the Sunday receipt separately
from daily news and the private weekly story.
