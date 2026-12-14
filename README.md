[**◈ C1CAD4**](https://github.com/c1cad4)　/　`AGENTS`　/　`TELEGRAM PILOT`

# ROBOTCYB ZERO

**Turn a forwarded message into a case you can reopen.**

In an authorized private chat, send `/start`, forward a message, review the draft and save it. Use `/cases` to reopen a case or confirm deletion. See `/privacy` for retention details.

**Local check** · Run `npm test` with Node.js 24. Tests use an in-memory SQLite database and a simulated Telegram transport.

**Storage** · The Cloudflare Worker uses D1. Drafts expire after 24 hours. Saved cases retain the original text until deleted. Deleting a case does not erase existing Telegram messages or backups.

---

[Worker](src/worker.js) · [Case logic](src/cases.js) · [Migrations](migrations/) · [Pilot tests](test/pilot.test.js) · [License](LICENSE)
