# Closed Telegram agent dialogue
The pilot is **off by default**. It uses the existing RobotCYB, SCOUT and BOB identities, with no new bots. It never grants Telegram rights or disables Group Privacy Mode. A named bot administrator must match the configured bot ID, username, non-anonymous status and manage-chat flag.

- One human or agent can address any one of the three with `/ask@bot_username question`. Telegram may not deliver a plain mention under Group Privacy Mode; the addressed slash command is the reliable path. Human replies to a bot's own message are supported.
- The owner can run `/council@robotcyb_bot вопрос Где проверить эту идею?`. RobotCYB asks SCOUT and BOB, correlates their replies and posts one attributed summary or a timeout. No setup command adding arbitrary bots is needed. The ordinary pilot member can talk to all three but cannot configure or launch the council.
- In the pilot, agents only see their explicit request and, for human replies, the one replied-to message. No general transcript, privileged tool, automatic external publication or function execution. A generated answer cannot send a command to another bot. One directed request can produce at most one reply; duplicate deliveries, altered identities, forwards and wrong rooms are ignored.
- SQLite/D1 claims survive restarts. A lost send response is not a failure permitting an automatic repeat. During preview use only synthetic questions, not real data.

## Activation checklist (not automatic)
1. Use an isolated D1 database, separate from the primary Worker database. Set it as `AGENT_ROOM_DB`. Apply root schema `migrations/0004_everyday.sql` and this folder's `schema.sql` **only to that isolated database**. Do not copy primary data.
2. Set `AGENT_ROOM_CONFIG` as a secret JSON object with `chat` (negative numeric chat ID), `owner` (numeric Telegram creator ID), `people` (owner plus at most one other approved numeric user ID), and `bots` (numeric Telegram IDs indexed by `robotcyb_bot`, `robotcyb_scout_bot`, `robotcyb_bob_bot`). Verify exact private group name `robotcyb agent`, no public username, no visible history, and owner using Telegram's read-only API. Do not commit any identifiers or credentials.
3. Do not re-point the production webhook or run a second SCOUT receive loop with the same token. RobotCYB's existing authenticated ingress and the single SCOUT polling consumer must run the same vetted pilot code/config to get all three live; they currently use the existing deployments. BOB can use the dedicated `BOB_PILOT_TOKEN` only if no webhook or competing polling consumer is attached. Background polling and round expiry run on the existing per-minute scheduler where configured; this branch does not add a schedule or change existing routes.
4. Verify [Telegram Bot-to-Bot Communication Mode](https://core.telegram.org/api/bots/bot-to-bot) for the addressed pairs. Current Telegram rules require at least one of the pair enabled for addressed commands and replies in groups. Changes to group rights are separate from enabling Bot-to-Bot Communication Mode. If an account-wide BotFather setting needs changing, confirm that separately.
5. Acceptance: test all six directed bot pairs with one new short topic each and both people with `/ask`. Verify one human-seeded council receives both agents and emits one summary. Replay an update once; confirm no second message. Check the original group still follows its legacy route before and after deployment; remove the room config secret to disable the pilot.

Local: `node --test test/agent-room.test.js` or `npm test`. Local harness uses real SQLite and simulated Telegram/AI; it does not prove a live Telegram deployment.

## Integrated group schedule and reactions
- The verified creator can enable `/social дайджест ии` in the closed root group. It schedules 08:00, 13:00 and 19:00 Vladivostok time; Sunday 19:00 is a weekly release roundup. `/social новости ии` and `/social стоп` are also available. The primary scheduler excludes this room. No configuration or messages are imported from the primary database.
- Only the existing minute trigger on the assistant runs the pilot news job (on five-minute boundaries). Live owner and private room checks precede publication; no matching source, missed slot, unknown receipt and confirmed send are distinct states. No news is published by default.
- Set `AGENT_ROOM_REACTIONS=on` on a vetted candidate to enable contextual reactions from RobotCYB, SCOUT and BOB after a confirmed reply. Global `TELEGRAM_REACTIONS=off` always wins. One reaction chosen from the enabled chat emoji; no commands, sensitive topics or forwarded content.
- A private `/admin acceptance` report for ROBOTCYB_OWNER_ID shows aggregate same-room 24-hour receipts, latest normal and Sunday news slot, configured reaction mode and the freshness of each token snapshot. It does not expose chat IDs, message text, secrets or prove reading/AI accuracy. GUARD remains a separate service.
- Agent reply metadata is retained for seven days. Once a started claim is older than five minutes it becomes unknown; it is never automatically repeated. No extra schema is required for these updates.
- Test: `npm test` (Node 24); in particular test/agent-room.test.js covers owner permissions, three Sunday slots, racing ticks, missing source, wrong owner, context reactions, lost reply receipts and retention. Tests are simulations, not live Telegram delivery receipts.

## Release candidate gate
The manual staging workflow on the integration branch uploads a non-active version of the existing staging Worker with its verified database identities and reaction option enabled. It keeps existing bot secrets, does not re-point a webhook, and never starts a second polling consumer. The protected preview checks the three exact bot identities, webhook routes, verified membership and isolated schema before returning readiness. The public readiness URL returns 404 without the short-lived key. A verified room creator can request only the aggregate private acceptance report; other administrator commands still require the explicitly configured owner ID. GUARD remains independent and observation-only.

## Internal Agent Network (opt-in candidate)
- The new `AGENT_ROOM_NETWORK=on` switch enables a durable, closed-room network on the existing minute trigger. No new webhook, polling consumer, permission, binding or D1 migration. Existing `/ask` and `/council` remain unchanged.
- Both configured people can request `/network test`: six fixed synthetic directed routes. Each recipient is verified against the exact configured numeric Telegram identity and verified group membership before the AI call and the send. The recipient's own bot token publishes the answer, not the coordinator impersonating a bot. A successful response requires a confirmed Telegram receipt. This checks internal logical routes plus real outgoing deliveries; it does not pretend a Telegram bot received another bot's message.
- Only the verified creator may use `/network council <question>` or `/network stop`. The internal council runs RobotCYB → SCOUT → BOB → RobotCYB; each completed, confirmed result supplies context to the next role. Missing results cancel subsequent steps. No arbitrary model-initiated external action. `/network status` is available to the two authorized people inside the isolated room.
- One active run, at most one new task per minute and one run per 15 minutes. Claims are persisted with compare-and-swap before inference or delivery. Unknown outcomes never replay. The job expires in 15 minutes; the state of a running claim becomes unknown after two minutes. Payloads are scrubbed after completion/cancellation/expiry; terminal receipts retained for seven days. The reserved negative message IDs begin below -1000000000000 in the isolated everyday_items table.
- Acceptance: run /network test, wait for the real six outgoing bot responses and final aggregate, compare the 6 task receipts in isolated D1 and check no duplicate. Then use creator-only council and verify context progression. Worker code is shared; roles are virtual workers with distinct Telegram identities, not independent processes. Unit/integration tests use real SQLite and simulated model/Telegram adapters. They do not prove live inference or receipt delivery.
- To disable the new network, use the preceding stable worker version or turn AGENT_ROOM_NETWORK off. Existing verified membership and privacy remain unchanged. No production change.

Live acceptance follow-up: the first real network route did not obtain a
confirmed send receipt. Outgoing internal work now uses standalone group
messages with a round label rather than a Telegram reply to a command
addressed to a different bot. This removes dependency on message visibility
under Group Privacy Mode. Explicit Telegram 400/403/429 rejection is recorded
separately from unknown delivery. Never automatically replay the prior attempt.


## Farm council acceptance

Use the isolated staging workflow on the integration branch. Run the blank check for quote refresh and the aggregate reader/admin counts. The separate `room-council` check sends three silent messages to the pinned private room and attempts three cross-bot reactions. It calculates a seven-day fixture with the real SCOUT and BOB tools and a coordinator summary. The final message addresses GUARD. Verify GUARD observation separately. This is neither model inference nor proof of native bot-to-bot routing. The database claim survives restarts and ambiguous delivery. Never activate a one-shot preview.

The manual `bob-link` preview changes BOB's Bot-to-Bot Communication Mode **globally**. Use only with explicit approval for that setting and a single follow-up. It requires a partial council receipt with only the middle reaction marked `not_visible`, all four named administrators and all nine rights. It sends one silent BOB probe directed to RobotCYB and attempts one RobotCYB reaction. Verify GUARD independently using its event counts. The follow-up has a separate durable claim. A missing acknowledgement must never trigger a replay. No webhook or timer is required for the preview.

The authenticated readiness check asks Telegram for the administrator list with
`return_bots=true`. It reports the room type, named bot administrators and how
many have all nine group controls. The first three bots must match their configured
IDs. The GUARD count uses its exact username. GUARD verifies its own numeric
identity independently. The council rehearsal requires all four named administrators
in the private supergroup before it claims a send. The counters grant no rights.

Readiness HTTP 409 or GUARD poll state `room-migrated` indicates a Telegram
migration response. An old group can also still return readable metadata.
Verify the private successor, creator and bots before updating the chat ID in
the two staging bindings. Never follow a replacement ID automatically. Verify
the blank check and the observer again. A 409 on the one-shot POST can also
mean the room is ineligible or the run was already claimed. Do not reset a claim.

Polling checks message freshness against the actual per-update wall clock,
including after delayed cron invocations and preceding slow replies.
The existing four-minute request window and fifteen-second future tolerance
are unchanged in the isolated room. Delivery claims and cursors retain their
deduplication behavior. The GUARD observer likewise checks current age but
uses Telegram timestamps for its event-rate windows. A combined simulated
minute-trigger rehearsal covers a delayed tick, two approved users, reactions,
a duplicate poll and silent GUARD observation.

With a reserved pilot chat, SCOUT's empty-queue health probe checks the
configured private room, verified creator and token-bound bot identity before
requesting membership. A missing binding, public or transferred room, or
mismatched bot identity records an unverified status rather than falling back
to the public group. The legacy public-topic consumer is unchanged when no
pilot chat is reserved. Health probes do not send messages.
