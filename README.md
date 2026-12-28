[**◈ C1CAD4**](https://github.com/c1cad4)　/　`AGENTS`　/　`TELEGRAM PILOT`

# ROBOTCYB ZERO

**Turn a message into a task you can finish.** In an authorized private chat, send
`/start`, forward a message, review the draft, save it and reopen it with
`/cases`. Use `/menu` for chat, tasks, memory, tools and settings. The chat
assistant can work with voice and receipts when its dependencies are available.
Confirm a proposed expense before saving. Use `/privacy` for data handling.

**Хаб.** При подключённой отдельной базе MARKET_DB меню показывает снимки
USD для ROBOTCYB и CICADAFARM из известных пулов не старше пяти минут.
Время указано в UTC. Прочерк означает отсутствие подходящего снимка.
При сбое кэша меню остаётся доступным. Игры скрыты с главного экрана.
Существующие прямые команды и журналы сохранены.

**Storage.** Drafts expire after 24 hours. Saved cases retain their original
text until deleted. Deleting a case does not erase Telegram history or backups.
Check the scope of export and erasure for each enabled feature before rollout.

## Миссия «Заработай на корм»

Запустите `node scripts/feed-mission.mjs` для [локальной проверки](docs/feed-mission.md).
В тестовом каталоге RobotCYB выбирает заказчика, сверяет недельный сбор яиц,
считает расходы и показывает черновик предложения. Кошелёк ведёт только
условный баланс. Реальных платежей и внешних рассылок нет. Режим Telegram
выключен по умолчанию.

В том же закрытом пилоте команда `/mission hives` показывает, как две заявки
делят четыре учебных улья. [Проверка с CybCore](docs/feed-mission.md) сравнивает
оба порядка заявок в SQLite без реальных броней.

В личном учебном режиме `/mission orders` показывает партии, повторные
заявки и проверку согласия. [Как воспроизвести выдачу и повторный выбор](docs/feed-mission.md#заказы-фермы).
Внешних рассылок, изменений кассы и списания реальных остатков нет.

## Release candidate

Run `npm test` with Node.js 24 and Git. Tests use temporary SQLite databases
and simulated Telegram and model calls. CI prepares six synthetic JPEGs and runs
the pixel OCR test with Russian Tesseract. For local OCR coverage, install Pillow,
DejaVu Sans, Tesseract and Russian language data, then run

```sh
python scripts/receipt-photo-fixtures.py /tmp/robotcyb-fixtures
ROBOTCYB_OCR_FIXTURES=/tmp/robotcyb-fixtures ROBOTCYB_OCR_TESSDATA=/path/to/tessdata npm test
```

The test uses generated receipts. It does not measure live model latency.
A green CI run alone does not establish release readiness.

- Keep private DB migrations 0001–0007 separate from the [closed agent room](pilot/agent-room/README.md), [market cache](pilot/market.sql) and [GUARD](guard/README.md). Never replay ALTER statements on an already migrated database.
- The staging preview checks required schema columns and the AI binding before read-only Telegram checks. It does not run inference, test message delivery, establish fresh market data or prove physical database separation. Verify actual binding identities separately.
- The root Wrangler template has a placeholder database and an hourly cleanup schedule. It cannot run minute-based deliveries as supplied. Verify minute triggers, isolated bindings, webhook continuity, backup and rollback before rollout. Do not copy staging credentials to production.
- Verify two independent users, duplicate deliveries, receipts, reactions, Sunday delivery, both USD snapshots and the council with real agents in an authorized private pilot. Record tool accuracy separately from model answers. Keep GUARD in observation until reviewed.

[Worker](src/worker.js) · [Case logic](src/cases.js) · [Migrations](migrations/) · [Pilot tests](test/pilot.test.js) · [Acceptance history](docs/agent-network-release-gates.md) · [License](LICENSE)
