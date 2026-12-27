import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { draftLifetimeMs } from "../src/cases.js";
import worker, { handleUpdate } from "../src/worker.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL("../migrations/0001_cases.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0002_deletion_requests.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0003_dialogs.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0004_everyday.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0005_media_jobs.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0006_reminder_settings.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0007_subscriptions.sql", import.meta.url), "utf8"));
  const calls = [];
  const env = {
    PILOT_USER_IDS: "11, 12",
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "test-secret",
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args) {
            return {
              first: async () => statement.get(...args),
              all: async () => ({ results: statement.all(...args) }),
              run: async () => ({ meta: statement.run(...args) }),
            };
          },
        };
      },
    },
  };
  const time = 1_798_900_000_000;
  function message(id, text, extras = {}) {
    return {
      message_id: 7, chat: { id, type: "private" },
      from: { id, language_code: "ru" }, text, ...extras,
    };
  }
  async function send(update, now = time) {
    calls.length = 0;
    await handleUpdate(update, env, async (method, body) => calls.push({ method, body }), now);
    return calls.at(-1)?.body;
  }
  return {
    sqlite, env, time, message, send,
    tap: (id, data, now) => send({
      callback_query: { id: "cb", from: { id, language_code: "ru" }, message: message(id, ""), data },
    }, now),
  };
}

test("forward, confirm, reopen and delete a case with retry-safe storage", async (t) => {
  const f = fixture(t);
  const incoming = f.message(11, "Обновить смету\nДо пятницы", { forward_origin: { type: "channel" } });
  const draft = await f.send({ message: incoming });
  const save = draft.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(draft.text, /Черновик дела/);
  assert.match(draft.text, /До пятницы/);
  assert.ok(Buffer.byteLength(save) <= 64);
  const repeated = await f.send({ message: incoming });
  assert.equal(repeated.reply_markup.inline_keyboard[0][0].callback_data, save);

  const saved = await f.tap(11, save);
  assert.match(saved.text, /Сохранённое дело/);
  await f.tap(11, save, f.time + 100);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS total FROM cases").get().total, 1);
  assert.equal(f.sqlite.prepare("SELECT saved_at FROM cases").get().saved_at, f.time);

  const recent = await f.tap(11, "list");
  const open = recent.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match((await f.tap(11, open)).text, /Обновить смету/);
  const ask = saved.reply_markup.inline_keyboard[0][1].callback_data;
  const confirmation = await f.tap(11, ask);
  assert.match(confirmation.text, /Удалить эту карточку/);
  await f.tap(11, confirmation.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match((await f.tap(11, open)).text, /Карточка недоступна/);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS total FROM cases").get().total, 0);
});

test("other users, groups and expired drafts cannot access or change a private case", async (t) => {
  const f = fixture(t);
  const draft = await f.send({ message: f.message(11, "Приватная запись") });
  const save = draft.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match((await f.tap(12, save)).text, /Карточка недоступна/);
  assert.equal(await f.send({ message: f.message(13, "Чужой пользователь") }), undefined);
  assert.equal(await f.send({ message: f.message(11, "Текст группы", { chat: { id: -22, type: "group" } }) }), undefined);
  assert.match((await f.tap(11, save, f.time + draftLifetimeMs)).text, /срок черновика истёк/);

  await new Promise((resolve, reject) => {
    worker.scheduled({ scheduledTime: f.time + draftLifetimeMs }, f.env, {
      waitUntil: (pending) => pending.then(resolve, reject),
    });
  });
  assert.equal(f.sqlite.prepare("SELECT count(*) AS total FROM cases").get().total, 0);
});

test("webhook rejects missing secrets, malformed JSON and untrusted requests", async (t) => {
  const f = fixture(t);
  const url = "https://worker.example/telegram";
  const request = (secret, body) => new Request(url, {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret }, body,
  });
  assert.equal((await worker.fetch(request("bad", "{}"), f.env)).status, 403);
  assert.equal((await worker.fetch(request("test-secret", "{"), f.env)).status, 400);
  assert.equal((await worker.fetch(request("test-secret", "{}"), f.env)).status, 200);
  assert.equal((await worker.fetch(request("test-secret", "{}"), {})).status, 503);
});

test("English instructions and help do not create cases", async (t) => {
  const f = fixture(t);
  const help = f.message(12, "/help@robotcyb_bot", { from: { id: 12, language_code: "en" } });
  assert.match((await f.send({ message: help })).text, /Forward a text message/);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS total FROM cases").get().total, 0);
});
