# RobotCYB Telegram final pilot checklist

This candidate is not a production deployment. Keep Shieldy and production unchanged.
Use synthetic inputs, a closed pilot room and a dedicated D1. Capture active
versions, route ownership and cron configuration up front; abort if rollback
cannot be identified or if a candidate would take over an active route.

## Council

Use an authorized pilot administrator in the closed room. Send each case once.
The existing 15-minute throttle applies to an ordinary council session; do not
disable it on a live shared deployment. Run independent read-only checks meanwhile.

1. `/council@robotcyb_bot вопрос Учёт яиц за 7 дней: 15, 14, 0, пропуск, 16, 15, 17.`
   SCOUT identifies day 3 zero and day 4 missing. BOB calculates 77 over 6 of 7
   days. One summary. No writes to the farm journal (council state is separate).
2. `/council@robotcyb_bot вопрос Как проверить читаемость QR после печати? SCOUT: доля успешных сканирований. BOB: доля брака и расход на годный отпечаток.`
   Two distinct useful reports, one summary, no invented measured values.
3. Separately verify an ordinary member cannot start the council or retrieve
   another user's private records. Keep replay, restart, late/missing replies
   and receipt loss in the local harness.

## GUARD and delivery

- Observe mode only. A matching D1 row shows that GUARD classified an update;
  it does not identify a Telegram sender or prove zero outbound chat messages.
  Retain the prior reported reply as unresolved until the sender, time and text
  can be checked in Telegram. Never replace Shieldy on this evidence.
- Validate a scheduler run without a Telegram send first. The corrected BOB
  candidate accepts a timestamp within the exact authorized UTC minute,
  including +23 seconds, but not another minute or a future scheduler timestamp.
- Separate a live automatic delivery from a dry timer check and prior manual
  sends. Deliver one labeled news item and one labeled reminder only in a
  separately scoped pilot with confirmed recipients. Record both Telegram
  receipts, including chat matches. A missing receipt is UNKNOWN, not permission
  to send again. Preserve evidence and revoke authorization after the test.
- On completion restore the recorded baseline and verify the timer is absent;
  note any lingering candidate bindings rather than claiming they were removed.

## Receipts, quotes and basic chat

- Photograph a synthetic single-line RUB receipt, then an unreadable copy and
  an ambiguous example. Only a clear, unique RUB total matching the suggested
  purchase may show a confirmation. Do not confirm a write into real records.
- Verify both project mints against live providers; test stale/error behavior
  with mocks and distinguish archived quotes from current quotes.
- Exercise /start, /help, an inline button, private and closed-group chat, and
  reactions. Run each remaining manual check with two test accounts only.

Report observed Telegram messages separately from local mock results. Do not
combine overlapping suite counts. Record what was not measured, the exact
candidate commit, observed duplicate count, and whether rollback was verified.

### Repeatable local photo gate

Requires Node 24, Python Pillow, a Cyrillic font, and Tesseract with Russian
trained data from the official `tesseract-ocr/tessdata_fast` repository. These
are optional local test dependencies, not part of the production worker.

```sh
python scripts/receipt-photo-fixtures.py /tmp/robotcyb-ocr-fixtures
ROBOTCYB_OCR_FIXTURES=/tmp/robotcyb-ocr-fixtures \
ROBOTCYB_OCR_TESSDATA=/path/to/tessdata-with-rus \
npm test
```

The optional test runs real OCR on four generated JPEGs (clear, blurred,
conflicting totals, and cropped total), routes the OCR text to the normal
RobotCYB Telegram handler, and intercepts the Telegram transport. It permits
exactly one confirmation draft, for 1,400 RUB, and zero saved purchases.
This is not a benchmark or acceptance of the live Workers AI provider.

## Reconciled candidate: weekly private story receipt gate

The private Sunday story “Упущенная возможность · вымышленная развилка” is not
the group digest. Record a durable attempt before sending. Telegram success
requires a positive message ID correlated to the intended private chat. A
timestamp alone, a wrong recipient, a missing response, or a worker restart
after an attempt does not authorize another send for that week. Only an
authenticated Telegram rate-limit response with retry timing reopens a retry.
No-material skips are separately identified.

Evidence in this candidate: combined council/GUARD suites; exact scheduler tick
through a mocked Telegram transport; receipt validation and restart recovery;
and four synthetic JPEGs with real Russian Tesseract through the application
handler. The running Worker, live trigger, live Workers AI, live receipt, and
the reported GUARD reply are separate checks. This candidate does not change
the checked-in main trigger configuration or authorize a deployment.
