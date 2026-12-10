# ROBOTCYB ZERO

Личный пилот Telegram-бота. Перешлите сообщение или введите поручение, проверьте карточку, сохраните её и вернитесь к ней через «Продолжить» или `/cases`. Можно отменить черновик или удалить сохранённое дело с подтверждением. Меню открывается через `/start` и `/help`, правила хранения доступны через `/privacy`.

Пилот формирует заголовок из первой строки и сохраняет исходный текст. Интерфейс выбирает русский или английский по языку клиента Telegram. Показаны 10 последних сохранённых дел. Допуск в пилот определяется списком Telegram ID. ИИ, распознавание голосовых и напоминания запланированы следующим этапом.

## Локальная проверка

Нужен Node.js 24.

```sh
node --test
```

Тесты вызывают обработчик с примерами Telegram-обновлений и выполняют SQL-миграцию на SQLite в памяти. Внешние вызовы Telegram заменены тестовым транспортом.

## Развёртывание пилота

Используйте Cloudflare Workers Free и D1. Перед подключением основного бота проверьте сценарий на отдельном тестовом боте.

1. Создайте D1 через `npx wrangler d1 create robotcyb-zero`, укажите полученный `database_id` в `wrangler.toml`, затем выполните `npx wrangler d1 migrations apply robotcyb-zero --remote`.
2. Выполните `npx wrangler deploy`. Задайте через `npx wrangler secret put ИМЯ` три секрета: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (случайная строка из букв, цифр, `_` и `-`) и `PILOT_USER_IDS` (числовые Telegram ID через запятую).
3. Проверьте текущий webhook у тестового бота через `getWebhookInfo`. Зарегистрируйте `https://<worker>/telegram` через Bot API `setWebhook`, указав тот же `secret_token` и `allowed_updates: ["message", "callback_query"]`. Используйте стандартный режим callback с полем `message`. После регистрации проверьте `/start`, пересылку, сохранение, повторное открытие и удаление в тестовой личке.

В рабочей базе черновики действуют 24 часа, очистка выполняется по расписанию раз в час. Тексты сохранённых дел хранятся до удаления через карточку. Удаление убирает запись из активной базы, а отправленные сообщения и уже существующие резервные копии подчиняются срокам хранения соответствующих сервисов.

[Telegram Bot API](https://core.telegram.org/bots/api) · [D1](https://developers.cloudflare.com/d1/)

## Privacy, exports and erasure (review branch)

Implemented on branch `fix/privacy-export-delete-pilot`, not deployed automatically:

- `/privacy` links to the RU/EN page `https://robotcyb.ai/privacy/`. The page is still an owner-review draft, not an approved legal policy.
- `/export_data` sends the requesting Telegram user a private JSON attachment containing their case records (drafts and saved cards). Exports over 8 MiB / 5,000 records fail explicitly rather than silently truncating data.
- `/delete_data` requires a single-use 10-minute confirmation. A D1 transaction removes that user's case records and the one-time deletion request. Cancellation revokes the outstanding confirmation.
- These operations cover ONLY the active ROBOTCYB ZERO D1 case store. They do not delete Telegram chat history, Cloudflare backups, external model logs, or unrelated ROBOTCYB services.
- Non-allowlisted users can obtain the privacy link using `/start` or `/privacy`; pilot actions remain restricted.
- Planned commands and unavailable AI capabilities respond with an honest unavailable notice.

**Before any live deployment:** apply `migrations/0002_deletion_requests.sql` to an isolated staging D1, rotate any previously disclosed bot token in BotFather, configure secrets and verified Telegram webhook, run `npm test`, and exercise Telegram flows against a dedicated test bot and account. Do not run destructive tests on production. Update and approve the privacy policy after confirming legal identity, contact, retention and hosting. Never commit D1 IDs that are meant to be environment-specific secrets, tokens, or user data.

### Telegram staging acceptance checklist

1. Check `getWebhookInfo` from your own secure environment (do not paste the bot token in chat or terminal logs).
2. As an allowed test user: send `/start`, `/privacy`, a unique test text, Save, `/cases`, `/export_data`. Confirm that the JSON file contains only that account's data.
3. As a different allowed test user: verify private data cannot be opened, exported or erased by foreign callback tokens.
4. Trigger `/delete_data` and cancel: data must remain. Trigger it again and confirm: active D1 records must be gone.
5. Check reused, expired and malformed callback tokens. No new records should be deleted by stale confirmations.
6. Verify a non-pilot user receives a privacy link, while actual cases remain inaccessible.
7. Confirm forwarding behavior, normal buttons, groups rejection, and no unintended messages in groups.
8. Inspect webhook errors and status, then approve and deploy only with owner's explicit sign-off.

