# RobotCYB GUARD

This Worker is separate from the Telegram assistant. Use a dedicated test bot, D1 database and webhook. Never point RobotCYB, SCOUT or BOB at this handler.

## Isolated staging
1. Bind a new empty D1 as GUARD_DB and apply guard/schema.sql. Set GUARD_TOKEN and a random GUARD_SECRET of at least 32 characters as Worker secrets. Set GUARD_USERNAME in lower case without @. Set GUARD_CHATS to comma-separated negative numeric chat IDs and GUARD_TRUSTED_IDS to comma-separated numeric bot IDs. No spaces. Keep these out of git.
2. Use a dedicated staging route ending in /guard. The template disables public routes. Configure Telegram setWebhook with secret_token matching GUARD_SECRET and allowed_updates message, edited_message and callback_query. Check getMe, getWebhookInfo and membership before sending. Telegram only exposes permitted updates.
3. Start in observe mode. No messages, bans or permission edits. Inspect counts with SELECT kind,result,count(*) FROM events GROUP BY kind,result. Investigate uncertain or stale claimed rows manually. Do not replay ambiguous sends. Check daily retention cleanup.
4. Only in a private pilot with the intended participants, set GUARD_MODE to challenge for interactive checks. Join service messages trigger a 60-second arithmetic prompt for up to three new humans. Three attempts, seven days of verification within that chat. Successful prompts are deleted. Expired buttons stop working. This is a soft check, not an admission gate. During a join burst prompts are suppressed.
5. /guard, /stats, /lockdown and /unlock check live creator or restrict-members privileges. Lockdown flags links from unverified accounts for ten minutes. It never changes group permissions. /report and /appeal record event categories only by default; optional case handling is described below. No automatic sanction. No transcript is stored. Signals remain in D1 for seven days plus the cleanup interval.
6. To stop interactive behavior, set GUARD_MODE to observe. For full rollback remove the dedicated webhook without dropping pending updates and disable the staging route. Keep Shieldy unchanged.

## Assistant integration
- Use the existing minute trigger and optional isolated MARKET_DB binding with pilot/market.sql to enable five-minute quote refresh. Verify both rows and timestamps. Cached data is labeled archival and expires after 24 hours.
- In an authorized pilot topic, /social дайджест ии selects 08, 13 and 19 Vladivostok time with a Sunday roundup at 19. Only validated public release links are eligible. No eligible source means no post. /social стоп turns it off. Existing opt-ins are unchanged.
- Verify with npm test on Node 24. The prebuilt delivery and Cron bundles remain separate fixed experiments and do not deploy this branch.

## Optional closed observation transport
Instead of a webhook, use GUARD_TRANSPORT=poll, GUARD_MODE=observe, GUARD_CHATS set to the one private numeric pilot room ID and a dedicated GUARD_TOKEN secret. Apply the complete schema including guard_poll. Add the minute trigger alongside the daily cleanup only when authorized. Never run two consumers for the same bot. The poll checks identity, empty webhook, exact private room title and verified membership (member or non-anonymous administrator with the configured bot identity and manage-chat flag). It blocks HTTP ingress and never sends. Only updates visible under Telegram privacy rules are processed. Check SELECT state,updated_at FROM guard_poll and aggregated event counts. Disable the minute trigger to stop observation.

## Observation acceptance
Run `node --test test/guard.test.js test/agent-room.test.js` on Node 24.
The council fixture feeds simulated Telegram deliveries to a separate GUARD
database. Real visibility still depends on Telegram permissions. No moderation
decision can be inferred from an event that never reached GUARD.

A flood is more than seven human messages or edits from one account within
ten seconds in one room. Polls use Telegram timestamps, not the batch arrival
time. Ten joins in one service message or ten join events in a minute start
temporary link review. Link mismatches and promotions are review signals only.
Destination checks parse hosts locally. They never open user-supplied links.

## Additional acceptance safeguards
The observer rejects forum rooms and rooms with visible history before polling.
Safety warnings and independent credential requests in the same message are
evaluated separately, even within a single sentence. Negation is scoped to the
individual request or directly coordinated warning, not the whole sentence.
All bot identities, including allowlisted agents, receive the same content
checks for deceptive links, credential requests and suspicious promotions.
These explicit security signals take precedence over identity and flood
labels. Every message and edit still contributes to the rate window. Bot
messages never trigger automatic warnings or replies, including in challenge
mode. An allowlisted agent can be compromised or relay untrusted content.
The Russian/English lexical detector flags review signals; it is not a
complete multilingual phishing classifier and must not trigger sanctions. A join burst is retained as a raid signal even if it
includes an unknown bot. The policy tests are simulated labelled cases, not a
measured production spam-detection rate. Keep observe mode until a separate live
challenge and false-positive audit has passed.

The observer sorts each received batch by update ID before advancing its
cursor; shuffled or duplicate events cannot silently hide an earlier report
or appeal. Forwarded administrator commands (including legacy forward_date)
never change review state. Links containing HTTP user-info syntax are flagged
for review locally, including concealed destinations; GUARD never fetches a
user link and does not sanction anyone from this signal.

## Formatted messages and buttons

The observer inspects visible rich text, including nested paragraphs, captions,
table cells, lists and buttons, and the inline keyboard of ordinary messages.
The same checks cover edits and allowlisted senders. Links are compared locally
using UTF-16 label offsets. No callback payloads, media contents, linked pages
or reply history are read. Only ordinary text can trigger a moderator command.

The projection stops after 1024 nodes, depth 24, 32768 UTF-16 units or 128
links. Destinations are limited to 2048 units each. Truncated input and
invalid structural fields detected by the parser get a silent `rich-review`
signal unless a stronger content signal is already present. Unknown fields
are ignored. The extracted content is transient. No new permissions,
sanctions or text storage are required.

## Optional case register (test candidate)

Apply the additive `guard/schema.sql` only to the isolated GUARD database and explicitly set `GUARD_CASES=on` after acceptance. Default remains off. Reply to a same-chat message using `/report spam|scam|abuse|other`; five new reports per person/day, one per reporter/message. In interactive challenge mode a short case number is returned. A verified group administrator with moderation rights may use `/cases` for aggregate counts and `/resolve <case-id> confirm|dismiss`. The reported participant alone may send one `/appeal <case-id>` (only after confirmation); an administrator reviews the appeal. No automatic penalties, transcript storage or external messages. Inspect the original message in Telegram when reviewing. OBSERVE registers only explicitly enabled cases, never replies, fetches administrator status, resolves or sanctions. Case records expire after seven days from creation; identifiers do not persist beyond scheduled cleanup. Test with forged replies, duplicate updates, different rooms/users, forwarded commands, daily caps, appeals and retention. Live functionality remains gated on separate isolated acceptance.

## Warning-only closed pilot (off by default)

This additive candidate introduces `guard_notices`. Apply the schema only to
the isolated GUARD database. `GUARD_WARNINGS=on` requires challenge mode, webhook
transport, and exactly one allowed group ID. GUARD checks the current room
identity and private group title before sending a neutral warning for phishing,
deceptive links, promotions, flood or raid. No message content, personal
identifiers, mentions or links are copied into a warning. A durable room-wide
one-minute cooldown is claimed before any API call; uncertain delivery is not
replayed. Old, forwarded, bot and public-room updates never trigger warnings.
No bans, restrictions or rights changes. Inspect category/outcome in
`guard_notices`; purge after seven days. Switch warnings off or return to
OBSERVE to stop all warning sends. Keep Shieldy unchanged.

## Join population hardening

The additive `guard_join_batches` table holds only room ID, update sequence,
arrival time and a capped count of distinct joining IDs (not their IDs). The
60-second raid window sums people across service messages, using one per
legacy event when the batch row is absent. A 6-person plus 4-person sequence
in the same room now triggers review. Older schemas retain the former
message-count detector until the additive table is applied. Duplicated
updates do not inflate counts. A delayed raid cannot shorten a newer lock.
The seven-day cleanup also removes batch aggregates. Observe remains silent;
this is not a ban or a change to any Telegram rights. Apply only to the
verified isolated GUARD database and verify the aggregate detector before
activating interactive features.

## Interactive webhook boundary

The active webhook now permits interactive actions only in the single explicitly
configured closed room `robotcyb agent`, with the actual `robotcyb_guard_bot`
identity and ordinary membership. The live chat is checked before any state
write or publication; public, repurposed, forum/history-visible rooms, stale
updates and mismatched identities are rejected. This is intentionally a staging
safety gate, not general public moderation or an administrator permission
grant. Observation remains silent and requires no interactive preflight.

## Updating the existing observer

On the integration branch, select `guard-observer` in the manual staging
workflow and supply only the isolated GUARD D1 ID. The job checks the pinned
database and uploads an inactive version to the GUARD staging service.
It verifies the binding metadata and never sets a webhook, edits triggers,
writes secrets or polls Telegram. Promote only the verified version on that
service and retain the former version for rollback. Confirm a recent
`guard_poll.updated_at` and a new event from a controlled group command.
The observer entry point rejects HTTP requests and interactive configuration.

GUARD screens complete command messages (including link entities and buttons)
before interpreting their arguments or checking administrator privileges.
Credential requests, misleading links, promotional scams and incomplete rich
content take priority over the command and flood labels. The administrative
commands /guard, /stats, /lockdown and /unlock accept no extra arguments.
A rejected command cannot apply a lockdown, open a case or call the admin API.
Observation mode remains silent; interactive warnings still require their
separate opt-in and verified private-room checks.
