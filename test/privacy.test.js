Warning: truncated output (original token count: 50553)
Total output lines: 3558

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker, { handleUpdate } from "../src/worker.js";
import { deliverWeekly, personalityStore } from "../src/personality.js";
import { mediaJobs } from "../src/media-jobs.js";
import { telegramFile } from "../src/everyday.js";
import { deletionRequestLifetimeMs } from "../src/cases.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const name of ["0001_cases.sql", "0002_deletion_requests.sql", "0003_dialogs.sql", "0004_everyday.sql", "0005_media_jobs.sql", "0006_reminder_settings.sql", "0007_subscriptions.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  }
  const apiCalls = [];
  const env = {
    PILOT_USER_IDS: "11,12",
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "test-secret",
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args) {
            return {
              readOnly: /^SELECT /u.test(sql.trim()),
              first: async () => statement.get(...args),
              all: async () => ({ results: statement.all(...args) }),
              run: async () => ({ meta: statement.run(...args) }),
            };
          },
        };
      },
      async batch(statements) {
        sqlite.exec("BEGIN");
        try {
          const result = [];
          for (const statement of statements) result.push(await (statement.readOnly ? statement.all() : statement.run()));
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  const time = Date.UTC(2026, 11, 11);
  let nextMessageId = 100;
  const message = (id, text, extras = {}) => ({
    message_id: nextMessageId++,
    chat: { id, type: "private" },
    from: { id, language_code: "ru" },
    text, ...extras,
  });
  async function sendMessage(id, text, extras = {}, now = time) {
    apiCalls.length = 0;
    await handleUpdate({ message: message(id, text, extras) }, env,
      async (method, body) => apiCalls.push({ method, body }), now);
    return apiCalls.filter(({ method }) => method !== "sendChatAction");
  }
  async function click(id, data, now = time) {
    apiCalls.length = 0;
    await handleUpdate({
      callback_query: {
        id: "cb",
        from: { id, language_code: "ru" },
        message: { chat: { id, type: "private" }, message_id: 999 },
        data,
      },
    }, env, async (method, body) => apiCalls.push({ method, body }), now);
    return apiCalls;
  }
  return { sqlite, env, time, message, sendMessage, click };
}

test("privacy is linked and not falsely marked approved", async (t) => {
  const f = fixture(t);
  const responses = await f.sendMessage(11, "/privacy");
  assert.match(responses[0].body.text, /https:\/\/robotcyb.ai\/privacy\//);
  assert.match(responses[0].body.text, /на согласовании/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 0);
});

test("non-pilot users can read privacy notice but cannot create cases", async (t) => {
  const f = fixture(t);
  const privacy = await f.sendMessage(13, "/privacy");
  assert.equal(privacy.length, 1);
  assert.match(privacy[0].body.text, /https:\/\/robotcyb.ai\/privacy\//);
  const msg = await f.sendMessage(13, "Приватная запись");
  assert.equal(msg.length, 0);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 0);
});

test("public private access admits new accounts without sharing their records", async (t) => {
  const f = fixture(t);
  f.env.PUBLIC_PRIVATE_ACCESS = "true";
  assert.ok((await f.sendMessage(13, "Запись нового пользователя")).length);
  assert.ok((await f.sendMessage(14, "Запись второго пользователя")).length);
  const calls = await f.sendMessage(13, "/export_data");
  const sent = calls.find(({ method }) => method === "sendDocument");
  assert.ok(sent);
  const exported = JSON.parse(await sent.body.document.text());
  assert.equal(exported.telegram_user_id, 13);
  assert.deepEqual(exported.cases.map(({ source_text }) => source_text), ["Запись нового пользователя"]);
});

test("full JSON export belongs only to the requesting user and includes drafts", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Мои личные данные");
  await f.sendMessage(12, "Данные другого пользователя");
  const calls = await f.sendMessage(11, "/export_data");
  const sent = calls.find(({ method }) => method === "sendDocument");
  assert.ok(sent, "sendDocument is required for a private full export");
  assert.equal(sent.body.chat_id, 11);
  assert.ok(sent.body.document instanceof Blob);
  const json = JSON.parse(await sent.body.document.text());
  assert.equal(json.telegram_user_id, 11);
  assert.equal(json.cases.length, 1);
  assert.equal(json.cases[0].source_text, "Мои личные данные");
  assert.equal(json.cases[0].state, "draft");
  assert.ok(!JSON.stringify(json).includes("Данные другого пользователя"));
});

test("delete_data is confirm-only, scoped, one-time and never removes other users", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Личное");
  await f.sendMessage(12, "Чужое");
  const prompt = await f.sendMessage(11, "/delete_data");
  const nonce = prompt[0].body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(nonce, /^erase:[0-9a-f-]{36}$/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 2);
  // A different authorized user cannot use the same callback token.
  const cross = await f.click(12, nonce);
  assert.match(cross.at(-1).body.text, /устарел/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 2);
  const erased = await f.click(11, nonce);
  assert.match(erased.at(-1).body.text, /Удалено записей: 1/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases WHERE owner_id=11").get().n, 0);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases WHERE owner_id=12").get().n, 1);
  await f.sendMessage(11, "Новая запись");
  const repeat = await f.click(11, nonce);
  assert.match(repeat.at(-1).body.text, /устарел/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases WHERE owner_id=11").get().n, 1);
});

test("expired delete request does not delete anything", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Сохранить");
  const prompt = await f.sendMessage(11, "/delete_data");
  const nonce = prompt[0].body.reply_markup.inline_keyboard[0][0].callback_data;
  const expired = await f.click(11, nonce, f.time + deletionRequestLifetimeMs);
  assert.match(expired.at(-1).body.text, /устарел/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases WHERE owner_id=11").get().n, 1);
});

test("cancelled delete request cannot later delete data", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Сохранить");
  const prompt = await f.sendMessage(11, "/delete_data");
  const [yes, no] = prompt[0].body.reply_markup.inline_keyboard[0];
  await f.click(11, no.callback_data);
  const retry = await f.click(11, yes.callback_data);
  assert.match(retry.at(-1).body.text, /устарел/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 1);
});

test("inline callback without a message is acknowledged, not dereferenced", async (t) => {
  const f = fixture(t);
  const calls = [];
  await handleUpdate({
    callback_query: { id: "inline", from: { id: 11, language_code: "ru" },
      inline_message_id: "abc", data: "list" },
  }, f.env, async (method, body) => calls.push({ method, body }), f.time);
  assert.deepEqual(calls.map(x => x.method), ["answerCallbackQuery"]);
});

test("planned AI commands disclose unavailable functionality instead of pretending", async (t) => {
  const f = fixture(t);
  const calls = await f.sendMessage(11, "/chat");
  assert.match(calls[0].body.text, /не доступна/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 0);
});

test("AI commands pass only the prompt to Workers AI and create no cases", async (t) => {
  const f = fixture(t);
  const modelCalls = [];
  f.env.AI = {
    async run(model, options) {
      modelCalls.push({ model, options });
      return { response: "Готовый ответ" };
    },
  };
  for (const command of ["/chat", "/create"]) {
    const calls = await f.sendMessage(11, command + "@robotcyb_bot Пример текста");
    assert.equal(calls[0].body.text, "Готовый ответ");
  }
  assert.equal(modelCalls.length, 2);
  assert.deepEqual(modelCalls[0].options.messages[1], { role: "user", content: "Пример текста" });
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 0);
});

test("dialog context is scoped, exported and erased with its owner", async (t) => {
  const f = fixture(t);
  const prompts = [];
  f.env.AI = {
    async run(model, { messages }) {
      prompts.push(messages.filter((message) => message.role === "user").map((message) => message.content));
      return { response: "Ответ" };
    },
  };
  await f.sendMessage(11, "/chat");
  await f.sendMessage(11, "Первый вопрос");
  await f.sendMessage(11, "Уточнение");
  const original = f.sqlite.prepare("SELECT id FROM dialogs WHERE owner_id = 11 AND active = 1").get().id;
  await f.sendMessage(11, "/new");
  await f.sendMessage(11, "Другой диалог");
  await f.sendMessage(12, "/chat");
  await f.click(12, "dialog:" + original);
  await f.sendMessage(12, "Чужой пользователь");
  assert.deepEqual(prompts, [["Первый вопрос"], ["Первый вопрос", "Уточнение"],
    ["Другой диалог"], ["Чужой пользователь"]]);

  const exported = await f.sendMessage(11, "/export_data");
  const data = JSON.parse(await exported[0].body.document.text());
  assert.equal(data.dialogs.length, 2);
  assert.equal(data.dialog_turns.length, 3);

  const deletion = await f.sendMessage(11, "/delete_data");
  await f.click(11, deletion[0].body.reply_markup.inline_keyboard[0][0].callback_data);
  assert.deepEqual(f.sqlite.prepare("SELECT owner_id FROM dialog_turns").all().map(row => row.owner_id), [12]);
});


test("research presents links from search results and never persists the query", async (t) => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.origin, "https://ru.wikipedia.org");
    assert.equal(url.searchParams.get("srsearch"), "Пчёлы");
    return Response.json({ query: { search: [{ pageid: 42, title: "Пчёлы", snippet: "<span>Насекомые</span>" }] } });
  });
  f.env.AI = {
    async run(model, { messages }) {
      assert.match(messages.at(-1).content, /Насекомые/);
      return { response: "См. источник [1]." };
    },
  };
  const calls = await f.sendMessage(11, "/research Пчёлы");
  assert.match(calls[0].body.text, /https:\/\/ru.wikipedia.org\/\?curid=42/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM dialog_turns").get().n, 0);
});

test("project knowledge uses sourced cards and supplies context to RobotCYB", async (t) => {
  const f = fixture(t);
  const card = await f.sendMessage(11, "/knowledge mastercyb");
  assert.match(card[0].body.text, /https:\/\/github.com\/cyberia-to\/cyb\/releases/);
  const catalog = await f.sendMessage(11, "/knowledge");
  assert.match(catalog[0].body.text, /cicadafarm/);
  assert.doesNotMatch(catalog[0].body.text, /mastercyb/iu);
  for (const action of ["help:knowledge", "kb:mastercyb"]) {
    const menu = await f.click(11, action);
    const buttons = menu.at(-1).body.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map(({ callback_data }) => callback_data),
      ["kb:robotcyb", "kb:cicadafarm", "kb:cyb", "home"]);
  }
  f.env.AI = {
    async run(model, { messages }) {
      assert.match(messages[0].content, /MasterCYB is a public contributor/);
      assert.match(messages[0].content, /https:\/\/github.com\/cyberia-to\/cyb\/releases/);
      return { response: "MasterCYB публиковал релизы Cyb." };
    },
  };
  const masterChat = await f.sendMessage(11, "/chat Кто такой MasterCYB?");
  assert.match(masterChat[0].body.text, /публиковал релизы/u);
  f.env.AI = {
    async run(model, { messages }) {
      assert.match(messages[0].content, /CicadaFarm is associated/);
      assert.match(messages[0].content, /Future plans/);
      return { response: "Цикада Ферма" };
    },
  };
  const chat = await f.sendMessage(11, "/chat Что такое Цикада Ферма?");
  assert.equal(chat[0].body.text, "Цикада Ферма");
});

test("home offers chat, examples and knowledge, and lists chats by first question", async (t) => {
  const f = fixture(t);
  f.env.AI = { async run() { return { response: "Ответ" }; } };
  await f.sendMessage(11, "/start");
  const home = await f.sendMessage(11, "/menu");
  const actions = home[0].body.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
  assert.deepEqual(actions, ["mode:chat", "mode:tasks", "personal:show", "hub:tools", "cyb:settings"]);
  const tools = (await f.click(11, "hub:tools")).at(-1).body.reply_markup.inline_keyboard.flat();
  for (const action of ["help:ideas", "mode:list", "help:research", "list", "help:knowledge", "cyb:modes"]) {
    assert.ok(tools.some(button => button.callback_data === action));
  }
  const ideas = await f.click(11, "help:ideas");
  assert.match(ideas.at(-1).body.text, /Цикада Фермы/);
  const knowledge = await f.click(11, "help:knowledge");
  assert.equal(knowledge.at(-1).body.reply_markup.inline_keyboard[0][1].callback_data, "kb:cicadafarm");
  const farm = await f.click(11, "kb:cicadafarm");
  assert.match(farm.at(-1).body.text, /Цикада Ферма/);
  await f.click(11, "mode:chat");
  await f.sendMessage(11, "Как подготовить пчёл к зиме?");
  const dialogs = await f.click(11, "mode:list");
  assert.equal(dialogs.at(-1).body.reply_markup.inline_keyboard[0][0].text, "Как подготовить пчёл к зиме?");
  const resumed = await f.click(11, "home");
  assert.match(resumed.at(-1).body.text, /Сейчас открыт ИИ-чат/);
});


test("first start opens chat and leaving assignments resumes the previous context", async (t) => {
  const f = fixture(t);
  const input = [];
  f.env.AI = {
    async run(model, { messages }) {
      input.push(messages.filter((message) => message.role === "user").map((message) => message.content));
      return { response: "Тестовый ответ" };
    },
  };
  const home = await f.sendMessage(11, "/start");
  assert.match(home[0].body.text, /Я RobotCYB/);
  const reply = await f.sendMessage(11, "Привет");
  assert.equal(reply[0].body.text, "Тестовый ответ");
  await f.click(11, "mode:tasks");
  await f.sendMessage(11, "/start");
  assert.match((await f.sendMessage(11, "Купить корм"))[0].body.text, /Черновик дела/);
  await f.click(11, "mode:chat");
  await f.sendMessage(11, "Ты помнишь прошлое сообщение?");
  assert.deepEqual(input, [["Привет"], ["Привет", "Ты помнишь прошлое сообщение?"]]);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM dialogs").get().n, 1);
});

test("RobotCYB and Cyb comparison covers both projects even if AI is down", async (t) => {
  const f = fixture(t);
  f.env.AI = { async run() { throw new Error("unavailable"); } };
  await f.sendMessage(11, "/start");
  const reply = (await f.sendMessage(11, "в чем отличаеться robotcyb от cyb"))[0].body.text;
  assert.match(reply, /RobotCYB — разум, CicadaFarm — тело/);
  assert.match(reply, /Cyb — цифровой робот и клиент команды Cyberia/);
  assert.match(reply, /Главное различие/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM dialog_turns").get().n, 1);
});

test("plain replies have no buttons and only the plan owner can turn a plan into a draft", async (t) => {
  const f = fixture(t);
  let answer = "Привет!";
  f.env.AI = { async run() { return { response: answer }; } };
  await f.sendMessage(11, "/start");
  const plain = (await f.sendMessage(11, "Привет"))[0].body;
  assert.deepEqual(plain.reply_markup.inline_keyboard, []);
  answer = "1. Проверить корм\n2. Подготовить воду";
  const plan = (await f.sendMessage(11, "Составь план"))[0].body;
  const action = plan.reply_markup.inline_keyboard.flat();
  assert.equal(action.length, 1);
  assert.equal(action[0].text, "Сделать поручением");
  await f.click(12, action[0].callback_data);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 0);
  const draft = (await f.click(11, action[0].callback_data)).at(-1);
  assert.equal(draft.method, "sendMessage");
  assert.match(draft.body.text, /Черновик дела/);
  await f.click(11, action[0].callback_data);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM cases").get().n, 1);
});

test("everyday actions require confirmation and are isolated by user", async (t) => {
  const f = fixture(t);
  const draft = (await f.sendMessage(11, "Запомни: пшеница стоит 1350 рублей"))[0].body;
  const save = draft.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match((await f.sendMessage(11, "/ask пшеница"))[0].body.text, /Не нашёл/);
  await f.click(12, save);
  assert.match((await f.sendMessage(11, "/ask пшеница"))[0].body.text, /Не нашёл/);
  await f.click(11, save);
  assert.match((await f.sendMessage(11, "/ask пшеница"))[0].body.text, /1350 рублей/);
  assert.match((await f.sendMessage(12, "/ask пшеница"))[0].body.text, /Не нашёл/);

  const log = (await f.sendMessage(11, "Запиши в журнал: собрал 15 яиц"))[0].body;
  await f.click(11, log.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match((await f.sendMessage(11, "/journal"))[0].body.text, /в записях: 15/);

  const pending = (await f.sendMessage(11, "Напомни завтра в 09:00 проверить ульи"))[0].body;
  assert.match(pending.text, /09:00.*Asia\/Vladivostok/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state = 'saved'").get().n, 3);

  const exported = await f.sendMessage(11, "/export_data");
  assert.equal(JSON.parse(await exported[0].body.document.text()).saved_materials.length, 3);
  const erase = (await f.sendMessage(11, "/delete_data"))[0].body;
  await f.click(11, erase.reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items").get().n, 0);
});

test("voice can propose a note and documents expose only confirmed text", async (t) => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/getFile")) return Response.json({ ok: true, result: { file_path: "file/input.ogg", file_size: 4 } });
    return new Response("тест документа");
  });
  f.env.AI = {
    async run(model, payload) {
      assert.match(model, /whisper/);
      assert.ok(payload.audio.length > 0);
      return { text: "Запомни: новый корм" };
    },
  };
  const voice = await f.sendMessage(11, "", { voice: { file_id: "voice", duration: 3 } });
  assert.match(voice[0].body.text, /новый корм/);
  assert.equal(voice[0].body.reply_markup.inline_keyboard[0][0].text, "Сохранить");
  const document = (await f.sendMessage(11, "", { document: { file_id: "doc", file_name: "корм.txt" } }))[0].body;
  assert.match(document.text, /тест документа/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state = 'saved'").get().n, 0);
});

test("scheduled delivery sends three reminders without a confirmation click", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Напомни завтра в 09:00 проверить ульи");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url, /sendMessage$/);
    calls.push(JSON.parse(options.body));
    return Response.json({ok:true,result:{message_id:calls.length,chat:{id:calls.at(-1).chat_id}}});
  });
  const due = f.sqlite.prepare("SELECT due_at FROM everyday_items WHERE state = 'saved'").get().due_at;
  const tick = async (now) => {
    let pending;
    worker.scheduled({ cron: "* * * * *", scheduledTime: now }, f.env, { waitUntil(task) { pending = task; } });
    await pending;
  };
  await tick(due - 60_000);
  assert.equal(calls.length, 0);
  await tick(due);
  await tick(due + 60_000);
  await tick(due + 10 * 60_000);
  await tick(due + 20 * 60_000);
  await tick(due + 30 * 60_000);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ chat_id, text }) => chat_id === 11 && text === "🔔 проверить ульи"));
});

test("first-use purchase can be confirmed and recalled in a new chat with plain Russian", async (t) => {
  const f = fixture(t);
  const start = (await f.sendMessage(11, "/start"))[0].body;
  assert.equal(start.reply_markup.inline_keyboard.flat().length, 1);
  assert.equal(start.reply_markup.inline_keyboard[0][0].text, "Попробовать");
  await f.click(11, "help:try");
  const draft = (await f.sendMessage(11, "Купили 40 кг пшеницы за 1350 рублей. Запомни цену."))[0].body;
  assert.match(draft.text, /33,75 ₽\/кг/);
  const before = (await f.sendMessage(11, "Сколько стоила пшеница?"))[0].body;
  assert.match(before.text, /Не нашёл/);
  await f.click(11, draft.reply_markup.inline_keyboard[0][0].callback_data);
  await f.click(11, "mode:new");
  const result = (await f.sendMessage(11, "Сколько стоила пшеница?"))[0].body;
  assert.match(result.text, /33,75 ₽\/кг/);
  assert.match(result.text, /Запись от/);
  assert.match(result.text, /Купили 40 кг пшеницы за 1350 рублей/);
  const other = (await f.sendMessage(12, "Сколько стоила пшеница?"))[0].body;
  assert.match(other.text, /Не нашёл/);
});

test("media webhook returns immediately, deduplicates replay and keeps no finished payload", async (t) => {
  const f = fixture(t);
  const sends = [];
  let started;
  const processing = new Promise((resolve) => { started = resolve; });
  let unblock;
  const gate = new Promise((resolve) => { unblock = resolve; });
  t.after(() => unblock());
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/sendMessage")) {
      sends.push(JSON.parse(options.body).text);
      return Response.json({ ok: true });
    }
    if (url.endsWith("/getFile")) {
      started();
      await gate;
      return Response.json({ ok: true, result: { file_path: "file/input.txt" } });
    }
    return new Response("данные документа");
  });
  const update = { message: f.message(11, "", { document: { file_id: "document", file_name: "test.txt" } }) };
  const request = () => new Request("https://worker.example/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
    body: JSON.stringify(update),
  });
  const tasks = [];
  const ctx = { waitUntil(task) { tasks.push(task); } };
  assert.equal((await worker.fetch(request(), f.env, ctx)).status, 200);
  await processing;
  assert.equal((await worker.fetch(request(), f.env, ctx)).status, 200);
  assert.equal(tasks.length, 1);
  assert.deepEqual(sends, ["Файл получил. Обрабатываю…"]);
  unblock();
  await Promise.all(tasks);
  assert.equal(sends.length, 2);
  assert.match(sends[1], /данные документа/);
  const row = f.sqlite.prepare("SELECT state, payload, attempts FROM media_jobs").get();
  assert.equal(row.state, "done");
  assert.equal(row.payload, null);
  assert.equal(row.attempts, 1);
});

test("job lease permits recovery, caps new media and pauses erasure during processing", async (t) => {
  const f = fixture(t);
  const jobs = mediaJobs(f.env.DB);
  const message = (id) => f.message(11, "", { message_id: id, voice: { file_id: "voice" } });
  assert.equal(await jobs.enqueue(message(1), "voice", f.time), "queued");
  assert.equal(await jobs.enqueue(message(1), "voice", f.time), "duplicate");
  assert.equal(await jobs.enqueue(message(2), "voice", f.time), "queued");
  assert.equal(await jobs.enqueue(message(3), "voice", f.time), "queued");
  assert.equal(await jobs.enqueue(message(4), "voice", f.time), "busy");

  const first = await jobs.claim(11, 1, f.time);
  assert.equal(await jobs.claim(11, 1, f.time + 1), undefined);
  const deletion = (await f.sendMessage(11, "/delete_data"))[0].body;
  const erase = deletion.reply_markup.inline_keyboard[0][0].callback_data;
  const busy = (await f.click(11, erase, f.time + 1)).at(-1).body.text;
  assert.match(busy, /ещё обрабатывается/);

  const reclaimed = await jobs.claim(11, 1, first.lease_until + 1);
  assert.equal(reclaimed.attempts, 2);
  assert.equal(await jobs.active(first), undefined);
  await jobs.finish(reclaimed, "done");
  await f.click(11, erase, first.lease_until + 2);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM media_jobs").get().n, 0);
});

test("voice retries with the byte-array Whisper variant after a model error", async (t) => {
  const f = fixture(t);
  const models = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/getFile")) return Response.json({ ok: true, result: { file_path: "voice/voice.oga" } });
    return new Response(new Uint8Array([79, 103, 103, 83]));
  });
  f.env.AI = {
    async run(model, payload) {
      models.push(model);
      if (models.length === 1) {
        assert.equal(payload.audio, "T2dnUw==");
        throw Object.assign(new Error("provider busy"), { code: 429 });
      }
      assert.deepEqual(payload.audio, [79, 103, 103, 83]);
      return { text: "Запомни: проверить ульи" };
    },
  };
  const calls = await f.sendMessage(11, "", { voice: { file_id: "voice", duration: 5 } });
  assert.match(calls[0].body.text, /проверить ульи/);
  assert.deepEqual(models, ["@cf/openai/whisper-large-v3-turbo", "@cf/openai/whisper"]);
});

test("voice metadata failure is reported separately without invoking AI", async (t) => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: false }, { status: 404 }));
  f.env.AI = { async run() { assert.fail("Unfetched audio must not reach AI"); } };
  const calls = await f.sendMessage(11, "", { voice: { file_id: "voice", duration: 5 } });
  assert.match(calls[0].body.text, /загрузить голосовое из Telegram/);
});

test("Telegram file download follows same-origin redirects without forwarding to a foreign host", async (t) => {
  let target = "/file/redirected.oga";
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    urls.push(url);
    assert.equal(options.redirect, "manual");
    if (url.endsWith("/getFile")) return Response.json({ ok: true, result: { file_path: "voice/a.oga" } });
    if (url.endsWith("/voice/a.oga")) return new Response(null, { status: 302, headers: { location: target } });
    return new Response(new Uint8Array([79, 103, 103, 83]));
  });
  const result = await telegramFile("test", "voice", 100);
  assert.deepEqual([...new Uint8Array(result)], [79, 103, 103, 83]);
  target = "https://example.org/should-not-be-requested";
  await assert.rejects(telegramFile("test", "voice", 100), /telegram_download_redirect/);
  assert.equal(urls.some((url) => url.startsWith("https://example.org/")), false);
});

test("a natural reminder uses the owner's local clock and stops repeats when marked done", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Часовой пояс: Амстердам");
  const draft = (await f.sendMessage(11, "Напомни мне купить комбикорм в 12-30"))[0].body;
  assert.match(draft.text, /12:30.*Europe\/Amsterdam/);
  const calendar = draft.reply_markup.inline_keyboard[0][1].callback_data;
  const file = (await f.click(11, calendar)).find(({ method }) => method === "sendDocument");
  assert.match(await file.body.document.text(), /DTSTART:20261211T113000Z\r\n/);
  const due = f.sqlite.prepare("SELECT due_at FROM everyday_items WHERE kind = 'reminder'").get().due_at;
  assert.equal(due, Date.UTC(2026, 11, 11, 11, 30));
  const delivered = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    delivered.push(JSON.parse(options.body));
    return Response.json({ok:true,result:{message_id:delivered.length,chat:{id:delivered.at(-1).chat_id}}});
  });
  const tick = async (now) => {
    let pending;
    worker.scheduled({ cron: "* * * * *", scheduledTime: now }, f.env, { waitUntil(task) { pending = task; } });
    await pending;
  };
  await tick(due);
  await tick(due + 10 * 60_000);
  assert.equal(delivered.length, 2);
  assert.match(delivered[0].text, /купить комбикорм/);
  await f.click(11, delivered[0].reply_markup.inline_keyboard[0][0].callback_data, due + 10 * 60_000);
  await tick(due + 20 * 60_000);
  assert.equal(delivered.length, 2);
  const tooLate = (await f.sendMessage(11, "Напомни купить корм в 09-00", {}, due))[0].body;
  assert.match(tooLate.text, /12\.12\.2026/);
});

test("finished voice jobs do not fill the concurrent file limit", async (t) => {
  const f = fixture(t);
  const jobs = mediaJobs(f.env.DB);
  for (let id = 1; id <= 4; id += 1) {
    const message = f.message(11, "", { message_id: id, voice: { file_id: "voice" } });
    assert.equal(await jobs.enqueue(message, "voice", f.time), "queued");
    const claimed = await jobs.claim(11, id, f.time);
    await jobs.finish(claimed, "done");
  }
});

test("spoken reminder accepts spaced time and distinguishes a past time today", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Часовой пояс: Амстердам");
  const now = Date.UTC(2026, 11, 11, 11, 40);
  for (const clock of ["12 -47", "12 47", "12.47", "12 — 47"]) {
    const reply = (await f.sendMessage(11, "Напомни мне сегодня в " + clock + " купить комбикорм", {}, now))[0].body;
    assert.match(reply.text, /Готово.*купить комбикорм.*12:47/s);
  }
  const past = (await f.sendMessage(11, "Напомни мне сегодня в 12 27 купить комбикорм", {}, now))[0].body;
  assert.match(past.text, /12:27.*уже прошло/s);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE kind = 'reminder' AND repeats_left = 2").get().n, 4);
});

test("today lists private local reminders and a move replaces the old schedule", async (t) => {
  const f = fixture(t);
  const now = Date.UTC(2026, 11, 11, 11, 0);
  await f.sendMessage(11, "Часовой пояс: Амстердам", {}, now);
  await f.sendMessage(11, "Напомни сегодня в 12:47 забрать корм", {}, now);
  await f.sendMessage(11, "Напомни завтра в 09:00 проверить ульи", {}, now);
  await f.sendMessage(12, "Напомни сегодня в 22:00 позвонить", {}, now);
  const today = async () => (await f.sendMessage(11, "Что у меня сегодня?", {}, now))[0].body.text;
  assert.match(await today(), /12:47 — забрать корм/);
  assert.doesNotMatch(await today(), /ульи|позвонить/);
  await f.sendMessage(11, "Напомни завтра в 08:00 купить корм", {}, now);
  assert.match((await f.sendMessage(11, "Корм перенеси на завтра в 10", {}, now))[0].body.text, /несколько напоминаний/);
  const confirmation = (await f.sendMessage(11, "Забрать корм перенеси на завтра в 10", {}, now))[0].body.text;
  assert.match(confirmation, /Готово, перенёс: забрать корм.*12\.12\.2026.*10:00/s);
  assert.match(await today(), /активных напоминаний нет/);
  const rows = f.sqlite.prepare("SELECT due_at, repeats_left FROM everyday_items WHERE owner_id = 11 AND content = 'забрать корм'").all();
  assert.deepEqual(rows.map(({ due_at, repeats_left }) => [due_at, repeats_left]), [[Date.UTC(2026, 11, 12, 9), 2]]);
});

test("purchase register calculates totals, filters by month and owner, and supports undo", async (t) => {
  const f = fixture(t);
  const dec = Date.UTC(2026, 11, 11, 11, 0);
  const nov = Date.UTC(2026, 10, 29, 11, 0);
  const first = (await f.sendMessage(11, "Купил два мешка комбикорма по 1400, запиши", {}, dec))[0].body;
  assert.match(first.text, /Записал.*2\s800.*1\s400/s);
  await f.sendMessage(11, "Купил два мешка комбикорма за 1400 за оба, запиши", {}, dec + 100);
  await f.sendMessage(11, "Купил два мешка комбикорма за 800, запиши", {}, nov);
  await f.sendMessage(12, "Купил два мешка комбикорма по 900, запиши", {}, dec);
  const wheat = (await f.sendMessage(11, "Купил 40 кг пшеницы за 1350 рублей у Ивана, запиши", {}, dec))[0].body;
  assert.match(wheat.text, /33,75.*кг.*у Ивана/);
  const latest = (await f.sendMessage(11, "Почём я в последний раз брал пшеницу?", {}, dec))[0].body;
  assert.match(latest.text, /Последняя покупка.*33,75/s);
  const ask = async () => (await f.sendMessage(11, "Сколько я потратил на корм в этом месяце?", {}, dec))[0].body.text;
  assert.match(await ask(), /4\s200/);
  await f.click(12, first.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match(await ask(), /4\s200/);
  await f.click(11, first.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match(await ask(), /1\s400/);
  const ambiguous = (await f.sendMessage(11, "Купил два мешка комбикорма 1400, запиши", {}, dec))[0].body;
  assert.match(ambiguous.text, /Уточни сумму/);
});

test("pool cards use the exact Solana address and shared chat replies don't run private commands", async (t) => {
  const f = fixture(t);
  const target = "5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
  const link = "https://www.geckoterminal.com/ru/solana/pools/" + target;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), "https://api.geckoterminal.com/api/v2/networks/solana/pools/" + target);
    return Response.json({ data: { attributes: { address: target, name: "ROBOTCYB / SOL", reserve_in_usd: "27.34", base_token_price_usd: "0.000002", market_cap_usd: null } } });
  });
  const reply = (await f.sendMessage(11, link))[0].body.text;
  assert.match(reply, /ROBOTCYB \/ SOL.*27,34.*Рыночная капитализация: нет данных/s);
  const sent = [];
  const api = async (method, body) => sent.push({ method, body });
  await handleUpdate({ guest_message: {
    from: { id: 11 }, guest_query_id: "query-1", text: "@robotcyb_bot покажи ликвидность",
    entities: [{ type: "mention", offset: 0, length: 13 }],
    reply_to_message: { text: link },
  } }, f.env, api);
  assert.equal(sent[0].method, "answerGuestQuery");
  assert.match(sent[0].body.result.input_message_content.message_text, /27,34/);
  await handleUpdate({ guest_message: { from: { id: 11 }, guest_query_id: "query-2", text: "/export_data" } }, f.env, api);
  assert.equal(sent[1].method, "answerGuestQuery");
  assert.match(sent[1].body.result.input_message_content.message_text, /личных записей/);
  await handleUpdate({ guest_message: { from: { id: 999 }, guest_query_id: "query-3", text: link } }, f.env, api);
  assert.equal(sent.length, 2);
});

test("X subscriptions report missing credentials without fetching or creating a rule", async (t) => {
  const f = fixture(t);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected fetch"); });
  assert.match((await f.sendMessage(11, "Следи за @example, только новые посты"))[0].body.text, /API X пока не подключён/);
  assert.match((await f.sendMessage(11, "Мои подписки"))[0].body.text, /пока нет/);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("liquidity subscription notifies only on downward threshold crossings", async (t) => {
  const f = fixture(t);
  const target = "4WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
  const link = "https://www.geckoterminal.com/solana/pools/" + target;
  let clock = 1_798_000_000_000;
  let liquidity = 60;
  const sends = [];
  t.mock.method(Date, "now", () => clock);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).endsWith("/sendMessage")) {
      sends.push(JSON.parse(options.body));
      return Response.json({ ok: true });
    }
    return Response.json({ data: { attributes: { address: target, name: "Test pool", reserve_in_usd: liquidity } } });
  });
  const reply = (await f.sendMessage(11, "Следи за ликвидностью " + link + " если ниже $50"))[0].body;
  assert.match(reply.text, /Подписка включена/);
  const tick = async (value) => {
    liquidity = value;
    clock = Math.ceil(clock / 300_000) * 300_000 + 300_000;
    let pending;
    worker.scheduled({ cron: "* * * * *", scheduledTime: clock }, f.env, { waitUntil(task) { pending = task; } });
    await pending;
  };
  await tick(49);
  await tick(44);
  await tick(57);
  await tick(49);
  assert.equal(sends.length, 2);
  assert.ok(sends.every((message) => message.chat_id === 11 && message.text.includes("$49")));
});

test("market keeps a labeled snapshot on 429 and honors cooldown before retrying", async (t) => {
  const f = fixture(t);
  const target = "3WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
  const link = "https://www.geckoterminal.com/solana/pools/" + target;
  let clock = 1_798_000_000_000;
  let fail = false;
  t.mock.method(Date, "now", () => clock);
  const calls = t.mock.method(globalThis, "fetch", async () => fail
    ? new Response(null, { status: 429, headers: { "retry-after": "120" } })
    : Response.json({ data: { attributes: { address: target, name: "Test pool", reserve_in_usd: 61 } } }));
  const card = async () => (await f.sendMessage(11, link))[0].body.text;
  assert.doesNotMatch(await card(), /Последний доступный/);
  clock += 61_000;
  fail = true;
  assert.match(await card(), /Последний доступный.*61/s);
  clock += 61_000;
  assert.match(await card(), /Последний доступный/);
  assert.equal(calls.mock.callCount(), 2);
  clock += 60_000;
  fail = false;
  assert.doesNotMatch(await card(), /Последний доступный/);
  assert.equal(calls.mock.callCount(), 3);
});

test("two pilot participants can continue a guest conversation using the replied-to message", async (t) => {
  const f = fixture(t);
  const turns = [];
  f.env.AI = { async run(model, payload) {
    turns.push(JSON.parse(payload.messages.at(-1).content));
    return { response: "Да, давайте обсудим." };
  } };
  const sent = [];
  const api = async (method, body) => sent.push({ method, body });
  const guest = (id, text, context) => handleUpdate({ guest_message: {
    from: { id }, guest_query_id: String(sent.length), text,
    reply_to_message: context ? { text: context } : undefined,
  } }, f.env, api);
  await guest(11, "Привет");
  await guest(12, "Поможешь составить план?", "Привет! Я RobotCYB.");
  await guest(11, "С чего начать?", "Да, давайте обсудим.");
  assert.equal(sent.length, 3);
  assert.deepEqual(turns, [
    { request: "Поможешь составить план?", context: "Привет! Я RobotCYB." },
    { request: "С чего начать?", context: "Да, давайте обсудим." },
  ]);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM dialog_turns").get().n, 0);
});

test("photos are queued with their caption and generated images are sent as Telegram photos", async (t) => {
  const f = fixture(t);
  const jpeg = Uint8Array.of(255, 216, 255, 217);
  const models = [];
  f.env.AI = { async run(model, payload) {
    models.push({ model, payload });
    if (model.endsWith("schnell")) return { image: "/9j/2Q==" };
    return { response: model.includes("vision") ? "На ценнике 1 400 ₽." : "winter taiga" };
  } };
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/getFile")
    ? Response.json({ ok: true, result: { file_path: "photos/file.jpg" } }) : new Response(jpeg));
  const result = await f.sendMessage(11, "", { photo: [{ file_id: "photo" }], caption: "Сколько стоит?" });
  assert.match(result[0].body.text, /1 400/);
  assert.match(models[0].payload.image, /^data:image\/jpeg;base64,/);
  assert.equal(models[0].payload.messages[1].content, "Сколько стоит?");
  const created = await f.sendMessage(11, "Нарисуй зимнюю тайгу");
  assert.equal(created[0].method, "sendPhoto");
  assert.equal(created[0].body.photo.type, "image/jpeg");
  assert.equal(models.at(-1).payload.prompt, "winter taiga");
  const jobs = mediaJobs(f.env.DB);
  const message = f.message(11, "", { photo: [{ file_id: "photo" }], caption: "Сколько стоит?" });
  assert.equal(await jobs.enqueue(message, "document", f.time), "queued");
  const { payload } = await jobs.claim(11, message.message_id, f.time);
  assert.equal(JSON.parse(payload).caption, "Сколько стоит?");
});

test("a receipt becomes an expense only after its owner confirms the amount", async (t) => {
  const f = fixture(t);
  f.env.AI = { async run() {
    return { response: "Итого 2 800 ₽\nПОКУПКА: 2 мешка комбикорма за 2800" };
  } };
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/getFile")
    ? Response.json({ ok: true, result: { file_path: "photos/r.jpg" } })
    : new Response(Uint8Array.of(255, 216, 255, 217)));
  const [reply] = await f.sendMessage(11, "", { photo: [{ file_id: "receipt" }], caption: "Разбери чек" });
  assert.match(reply.body.text, /Проверь покупку.*2\s800/s);
  const save = reply.body.reply_markup.inline_keyboard[0][0].callback_data;
  const count = () => f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state = 'saved'").get().n;
  assert.equal(count(), 0);
  await f.click(12, save);
  assert.equal(count(), 0);
  await f.click(11, save);
  assert.equal(count(), 1);
  assert.match((await f.sendMessage(11, "Сколько я потратил на корм в этом месяце?"))[0].body.text, /2\s800/);
});

test("relative reminders resolve both before and after the task", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Через 20 минут напомни выключить насос");
  await f.sendMessage(11, "Напомни проверить корм через полчаса");
  const rows = f.sqlite.prepare("SELECT content, due_at, repeats_left FROM everyday_items ORDER BY due_at").all();
  assert.deepEqual(rows.map(({ content, due_at, repeats_left }) => [content, due_at, repeats_left]), [
    ["выключить насос", f.time + 20 * 60_000, 2],
    ["проверить корм", f.time + 30 * 60_000, 2],
  ]);
});

test("a conversational drawing request queues and uploads a photo through the webhook", async (t) => {
  const f = fixture(t);
  const calls = [];
  f.env.AI = { async run(model, payload) {
    if (!model.includes("flux")) return { response: "a blue mug" };
    assert.equal(payload.prompt, "a blue mug");
    return { image: "data:image/png;base64,iVBORw0KGgo=" };
  } };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ method: String(url).split("/").at(-1), body: options.body });
    return Response.json({ ok: true });
  });
  const request = new Request("https://worker.test/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": f.env.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({ message: f.message(11, "RobotCYB, можешь нарисовать синюю кружку") }),
  });
  let task;
  const response = await worker.fetch(request, f.env, { waitUntil(pending) { task = pending; } });
  assert.equal(response.status, 200);
  await task;
  assert.deepEqual(calls.map(({ method }) => method), ["sendMessage", "sendPhoto"]);
  assert.match(JSON.parse(calls[0].body).text, /Рисую/);
  assert.equal(calls[1].body.get("photo").type, "image/png");
  assert.equal(calls[1].body.get("photo").name, "robotcyb.png");
});

test("the dog stays the subject and blank-caption images use the fallback if vision is unavailable", async (t) => {
  const f = fixture(t);
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const called = [];
  f.env.AI = { async run(model, payload) {
    called.push(model);
    if (model.endsWith("schnell")) {
      assert.match(payload.prompt, /single clearly visible domestic dog/);
      return { image: "/9j/2Q==" };
    }
    if (model.includes("llama")) throw Object.assign(new Error("not available"), { code: 403 });
    assert.match(model, /moondream/);
    assert.match(payload.image, /^data:image\/png;base64,/);
    assert.match(payload.question, /Кратко опиши фото/);
    return { answer: "На снимке собака." };
  } };
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/getFile")
    ? Response.json({ ok: true, result: { file_path: "documents/p.png" } }) : new Response(png));
  const [generated] = await f.sendMessage(11, "Нарисуй мне собаку");
  assert.equal(generated.method, "sendPhoto");
  assert.match(generated.body.caption, /собаку/);
  const [described] = await f.sendMessage(11, "", { document: { file_id: "png", file_name: "test.png" } });
  assert.match(described.body.text, /На снимке собака/);
  assert.equal(called.length, 3);
});

test("French bulldog requests generate a breed-specific image while informational questions stay in chat", async (t) => {
  const f = fixture(t);
  const modelCalls = [];
  f.env.AI = { async run(model, payload) {
    modelCalls.push({ model, payload });
    return model.endsWith("schnell") ? { image: "/9j/2Q==" } : { response: "Текстовый ответ." };
  } };
  for (const text of ["Французский бульдог", "Нарисуй французского бульдога"]) {
    assert.equal((await f.sendMessage(11, text))[0].method, "sendPhoto");
    assert.match(modelCalls.at(-1).payload.prompt, /French Bulldog.*upright bat ears/);
  }
  await f.sendMessage(11, "/start");
  assert.equal((await f.sendMessage(11, "Расскажи о французском бульдоге"))[0].method, "sendMessage");
  const reply = f.message(11, "Теперь пусть он будет на диване", {
    reply_to_message: { from: { is_bot: true }, photo: [{}], caption: "🎨 французский бульдог" },
  });
  const jobs = mediaJobs(f.env.DB);
  await jobs.enqueue(reply, "document", f.time);
  const job = await jobs.claim(11, reply.message_id, f.time);
  const sent = [];
  await handleUpdate({ message: JSON.parse(job.payload) }, f.env, async (method) => sent.push(method));
  assert.deepEqual(sent, ["sendPhoto"]);
  assert.match(modelCalls.at(-2).payload.messages.at(-1).content, /французский бульдог.*на диване/);
});

test("purchase reports match different adjective endings", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Купил два мешка тестового комбикорма по 1400, запиши");
  const [report] = await f.sendMessage(11, "Сколько я потратил на тестовый комбикорм в этом месяце?");
  assert.match(report.body.text, /Расходы.*2\s800/s);
});

test("scheduled reminders honor Telegram retry_after without losing the reminder", async (t) => {
  const f = fixture(t);
  await f.sendMessage(11, "Через 2 минуты напомни проверить насос");
  const due = f.time + 120_000;
  let attempts = 0;
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    ++attempts === 1
      ? Response.json({ ok: false, error_code: 429, parameters: { retry_after: 90 } }, { status: 429 })
      : Response.json({ok:true,result:{message_id:attempts,chat:{id:11}}}));
  const tick = async (now) => {
    let pending;
    worker.scheduled({ cron: "* * * * *", scheduledTime: now }, f.env, { waitUntil(task) { pending = task; } });
    await pending;
  };
  await tick(due);
  await tick(due + 60_000);
  assert.equal(fetchMock.mock.callCount(), 1);
  await tick(due + 120_000);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(f.sqlite.prepare("SELECT repeats_left FROM everyday_items").get().repeats_left, 1);
});

test("image provider failure records a failed job instead of a successful generation", async (t) => {
  const f = fixture(t);
  f.env.AI = { async run() { throw Error("Provider unavailable"); } };
  const notices = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    notices.push(JSON.parse(options.body).text);
    return Response.json({ ok: true });
  });
  const req = new Request("https://worker.test/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": f.env.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({ message: f.message(11, "/image dog") }),
  });
  let pending;
  assert.equal((await worker.fetch(req, f.env, { waitUntil(task) { pending = task; } })).status, 200);
  await pending;
  assert.match(notices[1], /Генерация картинки сейчас недоступна/);
  assert.equal(f.sqlite.prepare("SELECT state FROM media_jobs").get().state, "failed");
});

test("market quotes use a labeled backup when CoinGecko is unavailable", async (t) => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async (url) => String(url).includes("api.coingecko.com")
    ? new Response(null, { status: 429 }) : Response.json({ open: "100", last: "102" }));
  const [reply] = await f.sendMessage(11, "Покажи SOL и BTC за сутки");
  assert.match(reply.body.text, /Coinbase Exchange.*BTC.*\+2%.*SOL.*\+2%/s);
});

test("a forwarded generated photo gets a description even when the vision query is empty", async (t) => {
  const f = fixture(t);
  const inputs = [];
  f.env.AI = { async run(model, payload) {
    inputs.push(payload);
    if (model.includes("vision")) throw Error("unavailable");
    if (payload.task === "query") return { answer: "" };
    if (payload.task === "caption") return { caption: "A French bulldog is sitting." };
    return { response: "На снимке сидит французский бульдог." };
  } };
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/getFile")
    ? Response.json({ ok: true, result: { file_path: "photos/dog.jpg" } })
    : new Response(Uint8Array.of(255, 216, 255, 217)));
  const [reply] = await f.sendMessage(11, "", { photo: [{ file_id: "dog" }], caption: "🎨 французского бульдога", forward_origin: { type: "user" } });
  assert.match(reply.body.text, /сидит французский бульдог/);
  assert.match(inputs[0].messages[1].content, /Кратко опиши фото/);
  assert.equal(inputs[2].task, "caption");
});

test("photo description reaches Gemma even when both existing image models fail", async (t) => {
  const f = fixture(t);
  f.env.AI = { async run(model, payload) {
    if (!model.includes("gemma")) throw Error("Image model unavailable");
    assert.equal(payload.messages[1].content[0].type, "image_url");
    assert.match(payload.messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/);
    assert.match(payload.messages[1].content[1].text, /Кратко опиши фото/);
    return { choices: [{ message: { content: "На изображении французский бульдог на синем диване." } }] };
  } };
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/getFile")
    ? Response.json({ ok: true, result: { file_path: "photos/dog.jpg" } })
    : new Response(Uint8Array.of(255, 216, 255, 217)));
  const [reply] = await f.sendMessage(11, "", { photo: [{ file_id: "dog" }] });
  assert.match(reply.body.text, /бульдог на синем диване/);
});

test("situational reminders are private, match paraphrases and deliver once", async (t) => {
  const f = fixture(t);
  const reminder = await f.sendMessage(11, "Когда поеду за кормом, напомни взять канистру");
  const cancel = reminder.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(reminder.at(-1).body.text, /Запомнил условие/u);
  await f.click(12, cancel);
  assert.match((await f.sendMessage(11, "Мои условия")).at(-1).body.text, /канистру/u);
  for (const [owner, phrase, extra] of [
    [12, "Собираюсь за комбикормом"],
    [11, "Не еду за комбикормом"],
    [11, "Еду за комбикормом", { forward_origin: { type: "hidden_user" } }],
  ]) {
    assert.ok(!(await f.sendMessage(owner, phrase, extra)).some(({ body }) => /🔔 Напоминаю/u.test(body.text)));
  }
  const delivery = await f.sendMessage(11, "Собираюсь за комбикормом");
  assert.equal(delivery.at(-1).body.text, "🔔 Напоминаю: взять канистру");
  const done = delivery.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(!(await f.sendMessage(11, "Еду за кормом")).some(({ body }) => /🔔 Напоминаю/u.test(body.text)));
  assert.match((await f.click(11, done)).at(-1).body.text, /Готово/u);
  assert.match((await f.sendMessage(11, "Мои условия")).at(-1).body.text, /Условий пока нет/u);
});

test("a voice transcript can register and trigger a situational reminder", async (t) => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/getFile")) return Response.json({ ok: true, result: { file_path: "file/input.ogg" } });
    return new Response("mock audio");
  });
  const transcripts = [
    "Напомни взять журнал, когда буду созваниваться с Вейсом",
    "Сейчас позвоню Вейсу",
  ];
  f.env.AI = { run: async () => ({ text: transcripts.shift() }) };
  const voice = { voice: { file_id: "voice", duration: 3 } };
  assert.match((await f.sendMessage(11, "", voice)).at(-1).body.text, /Запомнил условие/u);
  assert.equal((await f.sendMessage(11, "", voice)).at(-1).body.text, "🔔 Напоминаю: взять журнал");
});

test("styles are private and independent of modes, with typing and a styled failure", async (t) => {
  const f = fixture(t);
  const prompts = [];
  f.env.AI = { async run(_, { messages }) {
    prompts.push(messages);
    if (JSON.stringify(messages.at(-1)).includes("сбой")) throw Error("offline");
    return { response: "Версия событий." };
  } };
  await f.click(11, "cyb:style:skeptic");
  await f.click(11, "cyb:flirt:1");
  await f.click(11, "cyb:mode:domino");
  assert.match((await f.sendMessage(11, "Разлил кофе")).at(-1).body.text, /Эффект Домино/u);
  assert.match(prompts.at(-1)[0].content, /сухую иронию/u);
  const calls = [];
  await handleUpdate({ message: f.message(11, "сбой") }, f.env, async (method, body) => calls.push({ method, body }), f.time);
  assert.deepEqual(calls.map(({ method }) => method), ["sendChatAction","sendMessage"]);
  assert.match(calls.at(-1).body.text, /матрицы бывают выходные/u);
  assert.match((await f.sendMessage(12, "/settings")).at(-1).body.text, /Холодный Сверхразум/u);
  assert.match((await f.sendMessage(11, "/twin менять работу?")).at(-1).body.text, /Вымышленная история/u);
  await f.click(11, "cyb:mode:subtext");
  assert.match((await f.sendMessage(11, "Сделай как знаешь", {
    forward_origin: { type: "hidden_user" },
  })).at(-1).body.text, /Версия событий/u);
  assert.match(prompts.at(-1)[0].content, /Две возможные трактовки/u);
  assert.match((await f.sendMessage(11, "Напомни через 20 минут выключить насос")).at(-1).body.text, /насос/u);
});

test("weekly fiction is opt-in, owner-scoped, deduplicated and erased on unsubscribe", async (t) => {
  const f = fixture(t);
  const sunday = Date.UTC(2026, 11, 13, 9);
  const prompts = [];
  const sent = [];
  f.env.AI = { async run(_, { messages }) {
    prompts.push(messages.at(-1).content);
    return { response: "Одна возможная развилка." };
  } };
  await f.sendMessage(11, "/start", {}, sunday - 2 * 60_000);
  await f.sendMessage(11, "Не вошло до подписки", {}, sunday - 2 * 60_000);
  await f.click(11, "cyb:weekly:1", sunday - 60_000);
  await f.sendMessage(11, "Пролил чай по пути на ферму", {}, sunday - 30_000);
  await f.sendMessage(12, "/start", {}, sunday - 30_000);
  await f.sendMessage(12, "Чужой секрет", {}, sunday - 20_000);
  const deliver = (now) => deliverWeekly(f.env, now, async (_, body) => sent.push(body), ["11","12"], "Asia/Vladivostok");
  await deliver(sunday - 60_000);
  assert.equal(sent.length, 0);
  await Promise.all([deliver(sunday), deliver(sunday)]);
  await deliver(sunday + 5 * 60_000);
  await f.sendMessage(11, "Часовой пояс: Владивосток", {}, sunday + 9 * 60_000);
  await deliver(sunday + 10 * 60_000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, 11);
  assert.match(sent[0].text, /вымышленная развилка/u);
  assert.equal(prompts.at(-1), JSON.stringify(["Пролил чай по пути на ферму"]));
  await f.click(11, "cyb:weekly:0", sunday + 5 * 60_000);
  const profile = personalityStore(f.env.DB);
  assert.equal((await profile.read(11)).weekly, 0);
  assert.deepEqual(await profile.snippets(11, sunday + 5 * 60_000), []);
});

test("forwarded supplier promise needs confirmation and only its owner can close it", async (t) => {
  const f = fixture(t);
  const draft = await f.sendMessage(11, "В четверг пришлю новую цену на комбикорм. Скажи до пятницы, сколько мешков брать.", {
    forward_origin: { type: "hidden_user" },
  });
  assert.match(draft.at(-1).body.text, /Тебя просят: «Скажи до пятницы/u);
  const save = draft.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match((await f.sendMessage(11, "/waiting")).at(-1).body.text, /Пока нет/u);
  assert.match((await f.click…20553 tokens truncated… доставка 300 ₽");
  await f.sendMessage(11,"Заказ Север: 30 яиц за 600");
  await f.sendMessage(12,"Заказ Север: 88 яиц за 900");
  const lookup=async(extras={})=>(await f.sendMessage(11,"Что связано с Север?",extras))[0].body.text;
  const text=await lookup();
  assert.match(text,/доставка 300/);assert.match(text,/30 яиц/);assert.doesNotMatch(text,/88 яиц/);
  assert.doesNotMatch(await lookup({forward_date:100}),/30 яиц/);
  await f.click(11,"personal:pause");
  assert.match(await lookup(),/на паузе/);
});
test("costs use the requested period and report the break-even boundary",async t=>{
  const f=fixture(t),run=async n=>(await f.sendMessage(11,"Сравни затраты: А 5000 + 300/мес; Б 2000 + 800/мес; "+n+" мес"))[0].body.text;
  assert.match(await run(12),/«А» дешевле «Б» на 3000 ₽.*\n.*7-й/);
  assert.match(await run(6),/суммы равны/);
  assert.match(await run(1),/«Б» дешевле/);
  assert.match(await run(0),/Укажи/);
});
test("paused chat neither feeds prior messages into model nor stores new turns for resume",async t=>{
  const f=fixture(t),calls=[];
  f.env.AI={run:async(_,x)=>{calls.push(JSON.stringify(x));return {response:"ответ"};}};
  await f.sendMessage(11,"/chat");
  await f.sendMessage(11,"Отвечай кратко");
  await f.sendMessage(11,"Мой любимый цвет бирюзовый");
  assert.match(calls.at(-1),/1–3 предложениях/);
  await f.click(11,"personal:pause");
  await f.sendMessage(11,"Как выращивать укроп?");
  assert.match(calls.at(-1),/укроп/);assert.doesNotMatch(calls.at(-1),/бирюзовый/);
  await f.click(11,"personal:resume");
  await f.sendMessage(11,"Как устроена радуга?");
  assert.doesNotMatch(calls.at(-1),/укроп/);
});
test("weekly does not send paused history",async t=>{
  const f=await weeklyFixture(t);
  await f.store.remember(11,10,"пример",sun79-1000);
  await f.store.set(11,"memoryPaused",1,sun79-500);
  let count=0;await f.deliver(()=>count++);assert.equal(count,0);
});
test("waiting list puts overdue commitments first, links exclude closed ones",async t=>{
  const f=fixture(t);
  for(const name of ["Север","Юг"]){
    const draft=(await f.sendMessage(11,"На контроль "+name+": завтра в "+(name==="Север"?"12:30":"16:30")+" пришлю цену")).at(-1).body;
    await f.click(11,draft.reply_markup.inline_keyboard[0][0].callback_data);
  }
  const now=f.time+27*3600000;
  const list=(await f.sendMessage(11,"/waiting",{},now)).at(-1).body;
  assert.match(list.text,/Срок прошёл.*Север[\s\S]*Юг/);
  await f.click(11,list.reply_markup.inline_keyboard[0][0].callback_data,now);
  assert.doesNotMatch((await f.sendMessage(11,"/links Север",{},now))[0].body.text,/Обещание/);
});

test("schedule drafts fit work hours without creating reminders",async t=>{
  const f=fixture(t),send=async text=>(await f.sendMessage(11,text))[0].body.text;
  await send("Рабочее время 10:00–12:00");
  await send("Напомни сегодня в 11:00 проверить насос на 1 час");
  const original=await send("/plan");
  const draft=await send("Распланируй: звонок 20 мин; закупка 1 час");
  assert.match(draft,/Сегодня 10:00–10:20.*звонок/);
  assert.match(draft,/Завтра 10:00–11:00.*закупка/);
  assert.equal(await send("/plan"),original);
  assert.match(await send("Распланируй: звонок 0 мин"),/длительностью/);
  await send("Запомни следующий шаг: позвонить Игорю");
  assert.match(await send("/schedule"),/позвонить Игорю/);
  assert.doesNotMatch((await f.sendMessage(12,"/schedule"))[0].body.text,/Игорю/);
});
test("conflicting direct statements preserve facts until explicit replacement",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:"ok"})};
  await f.sendMessage(11,"/chat");await f.click(11,"personal:auto");
  await f.sendMessage(11,"Моя цель: пасека");
  assert.match((await f.sendMessage(11,"Моя цель: сад"))[0].body.text,/Оставил прежнее/);
  const old=(await f.sendMessage(11,"/facts",{},f.time+31*86400000))[0].body.text;
  assert.match(old,/пасека[\s\S]*автопамять.*актуальность/);
  await f.sendMessage(11,"Запомни цель: сад");
  assert.match((await f.sendMessage(11,"/facts"))[0].body.text,/сад[\s\S]*вручную/);
  await f.sendMessage(11,"Забудь цель");
  assert.equal((await personalityStore(f.env.DB).read(11)).factInfo.goal,undefined);
});
test("photo table emits guarded csv without creating a purchase",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:JSON.stringify([["Название","Цена"],["=SUM(A1)","1350"]])})};
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  const [reply]=await f.sendMessage(11,"",{photo:[{file_id:"table"}],caption:"Извлеки таблицу в CSV"});
  assert.equal(reply.method,"sendDocument");
  assert.match(await reply.body.document.text(),/'=SUM/);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM everyday_items WHERE title='Покупка'").get().n,0);
});
test("broken or uneven tables do not generate misleading files",async()=>{
  const {sendTable}=await import("../src/table.js");
  for(const s of ["bad","[]",'[["a","b"],["c"]]']) assert.match(await sendTable(s,11,()=>assert.fail(),x=>x),/фрагмент/);
});
test("document table returns csv only to its requester",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:'[["Товар","Цена"],["Овёс","900"]]'})};
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"documents/price.txt"}}):new Response("Товар Цена\nОвёс 900"));
  const [reply]=await f.sendMessage(11,"",{document:{file_id:"price",file_name:"price.txt",file_size:50},caption:"Таблица"});
  assert.equal(reply.method,"sendDocument");
  assert.equal(reply.body.chat_id,11);
  assert.match(await reply.body.document.text(),/Овёс.*900/);
});
test("mind shortcuts stay private and respond independently of AI",async t=>{
  const f=fixture(t);
  assert.match((await f.click(11,"mind:guide")).at(-1).body.text,/Распланируй/);
  assert.match((await f.click(11,"mind:review")).at(-1).body.text,/Обзор дня/);
});

test("media studio gives a private guide and seven day markets have labeled outages",async t=>{
  const f=fixture(t);
  assert.match((await f.sendMessage(11,"/media"))[0].body.text,/Голос до 10 минут/);
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:503}));
  assert.match((await f.sendMessage(11,"/markets week"))[0].body.text,/RobotCYB[\s\S]*CicadaFarm/);
});
test("long audio is a transcript, never a command, and limits precede downloads",async t=>{
  const f=fixture(t);
  const text="Напомни через 5 минут полить сад. "+"слово ".repeat(700);
  f.env.AI={run:async()=>({text})};
  const calls=t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"voice/test.ogg"}}):new Response("audio"));
  const [doc]=await f.sendMessage(11,"",{voice:{file_id:"abc",duration:450}});
  assert.equal(await doc.body.document.text(),text.trim());
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE kind='reminder'").get().n,0);
  assert.match((await f.sendMessage(11,"",{voice:{file_id:"abc",duration:601}}))[0].body.text,/10 минут/);
  assert.equal(calls.mock.callCount(),2);
});
test("voice reply through queue preserves meeting instruction and does not execute audio",async t=>{
  const f=fixture(t),{mediaUpdate}=await import("../src/media-jobs.js");
  const original=f.message(11,"",{voice:{file_id:"abc",duration:42}});
  const message=f.message(11,"Итоги встречи",{reply_to_message:original});
  const incoming=mediaUpdate({message},["11"]);
  const jobs=mediaJobs(f.env.DB);
  await jobs.enqueue(incoming.message,incoming.kind,f.time);
  const queued=JSON.parse((await jobs.claim(11,message.message_id,f.time)).payload);
  assert.equal(queued.caption,"Итоги встречи");
  f.env.AI={run:async model=>model.includes("whisper")?{text:"Напомни через час позвонить"}:{response:"Звонок"}};
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"voice/a.ogg"}}):new Response("audio"));
  const replies=await f.sendMessage(11,"",queued);
  assert.match(replies.at(-1).body.text,/Черновик · итоги встречи/);
  assert.equal(mediaUpdate({message:{...message,reply_to_message:f.message(12,"",{voice:original.voice})}},["11"]),null);
});
test("price comparison refuses duplicate rows and different units",async()=>{
  const {prices}=await import("../src/media-studio.js");
  const a={title:"A",content:"Овёс;кг;30,50\nКорм;мешок;1400"},b={title:"Б",content:"Корм;кг;35\nОвёс;кг;29"};
  assert.match(prices([a,b]),/Сопоставлено — 1[\s\S]*Б дешевле на 1,5 ₽/);
  assert.match(prices([a,{...b,content:b.content+"\nОвёс;кг;32"}]),/без дублей/);
});
test("contracts only quote private saved rows and respect pause",async t=>{
  const f=fixture(t);
  const add=f.sqlite.prepare("INSERT INTO everyday_items (id,owner_id,message_id,kind,title,content,state,created_at) VALUES (?,?,?,'document','doc',?,?,?)");
  for(const [id,owner,body,state] of [[1,11,"Цена 100\nДоставка 7 дней","saved"],[2,11,"Срок 12 дней","saved"],[3,12,"Цена 999","saved"],[4,11,"Цена 888","draft"]])
    add.run(String(id),owner,id,body,state,f.time);
  const text=(await f.sendMessage(11,"Сравни договоры"))[0].body.text;
  assert.match(text,/строка 2 — Доставка 7 дней/);
  assert.doesNotMatch(text,/999|888/);
  await f.click(11,"personal:pause");
  assert.match((await f.sendMessage(11,"/terms"))[0].body.text,/на паузе/);
});
test("public sources use two providers and no private profile",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Запомни проект: Секретный");
  const urls=[];
  t.mock.method(globalThis,"fetch",async url=>{
    urls.push(String(url));
    return String(url).includes("wikipedia")?Response.json({query:{search:[{title:"Пасека",pageid:17}]}}):new Response("<item><title>Мёд</title><link>https://news.google.com/articles/1</link></item>");
  });
  const result=(await f.sendMessage(11,"/sources пчёлы"))[0].body.text;
  assert.match(result,/curid=17[\s\S]*Мёд/);
  assert.doesNotMatch(decodeURIComponent(urls.join()),/Секретный/);
});
test("news starts silently, deduplicates reordered headlines and respects stop",async t=>{
  const f=fixture(t),{checkWatches}=await import("../src/watch.js");
  let list=["A","B"];
  t.mock.method(globalThis,"fetch",async()=>new Response(list.map(x=>"<item><title>"+x+"</title><link>https://news.google.com/articles/"+x+"</link></item>").join("")));
  const reply=(await f.sendMessage(11,"Следи за новостями: пчёлы"))[0].body;
  assert.match(reply.text,/Google Новости/);
  const sent=[],tick=n=>checkWatches(f.env.DB,f.time+n*3600000,async(_,body)=>sent.push(body),["11"]);
  list.reverse();await tick(1);assert.equal(sent.length,0);
  list=["C","C","B"];await tick(2);await tick(3);assert.equal(sent.length,1);
  assert.equal(sent[0].chat_id,11);
  await f.click(11,reply.reply_markup.inline_keyboard[0][0].callback_data);
  list=["D"];await tick(4);assert.equal(sent.length,1);
});
test("studio produces drafts without disclosing memory and reports model outage",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Запомни имя: Иван");
  const requests=[];
  f.env.AI={run:async(_,x)=>{requests.push(x);return {response:"Зимняя тайга"};}};
  for(const name of ["Пост","Контент-план","Сценарий","Объявление","Презентация"]){
    const reply=await f.sendMessage(11,name+": тайга");
    assert.equal(reply.length,1);
    assert.match(reply[0].body.text,/Черновик/);
  }
  assert.doesNotMatch(JSON.stringify(requests),/Иван/);
  f.env.AI.run=async()=>{throw Error("private")};
  assert.match((await f.sendMessage(11,"Пост: море"))[0].body.text,/не ответила/);
});
test("photo translation, product descriptions and receipt ambiguity",async t=>{
  const f=fixture(t), prompts=[];
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  f.env.AI={run:async(_,x)=>{prompts.push(x.messages[1].content);return {response:"ПОКУПКА: корм за 150\nПОКУПКА: сено за 200"};}};
  for(const caption of ["Переведи на китайский","Карточка товара","Разбери чек"]){
    const [reply]=await f.sendMessage(11,"",{photo:[{file_id:"a"}],caption});
    if(caption==="Разбери чек") assert.match(reply.body.text,/несколько позиций/);
  }
  assert.match(prompts[0],/китайский/);assert.match(prompts[1],/этикетке/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE title='Покупка'").get().n,0);
});
test("visual check falls back to multimodal chat when other models are unavailable",async t=>{
  const f=fixture(t);
  f.env.AI={run:async name=>{
    if(name.includes("schnell")) return {image:"/9j/2Q=="};
    if(name.includes("gemma")) return {choices:[{message:{content:"MATCH"}}]};
    throw Error("offline");
  }};
  const responses=await f.sendMessage(11,"Нарисуй с проверкой собаку");
  assert.deepEqual(responses.map(r=>r.method),["sendPhoto"]);
});

test("failed search shows encoded manual links without inventing results",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:503}));
  const {text,reply_markup}= (await f.sendMessage(11,"/sources пчеловодство"))[0].body;
  const links=reply_markup.inline_keyboard.flat().map(b=>b.url).join(" ");
  assert.match(text,/прямые ссылки/);
  assert.ok(links.includes("search="+encodeURIComponent("пчеловодство")));
  assert.ok(links.includes("&q="+encodeURIComponent("пчеловодство")));
});

test("office reply exports stay in one private chat, no extra AI call",async t=>{
  const f=fixture(t);
  const reply_to_message={chat:{id:11},from:{is_bot:true},text:"Поставка & цена\n<1350 ₽>"};
  for(const command of ["В Word","В PowerPoint","/docx","/pptx"]){
    const [file]=await f.sendMessage(11,command,{reply_to_message});
    assert.equal(file.method,"sendDocument");
    assert.equal(file.body.chat_id,11);
    assert.match(await file.body.document.text(),/Поставка &amp; цена/);
    assert.match(await file.body.document.text(),/&lt;1350 ₽&gt;/);
    assert.match((await f.sendMessage(12,command,{reply_to_message}))[0].body.text,/Ответь на сообщение/);
  }
});
test("slides from topic deliver an editable deck or explicit model failure",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:"Слайд 1. План\nЗакупки\nСлайд 2. Итог\nСроки"})};
  const [file]=await f.sendMessage(11,"Сделай презентацию: Закупки");
  assert.match(await file.body.document.text(),/slides\/slide2.xml/);
  f.env.AI.run=async()=>{throw Error("offline")};
  assert.match((await f.sendMessage(11,"Сделай презентацию: Ферма"))[0].body.text,/не ответила/);
});

test("invoice photo produces numeric XLSX and compares only private saved prices",async t=>{
  const f=fixture(t);
  const add=f.sqlite.prepare("INSERT INTO everyday_items (id,owner_id,message_id,kind,title,content,state,created_at) VALUES (?,?,?,'document','doc',?,'saved',?)");
  for(const id of [11,12]) add.run(String(id),id,id,"Овёс;кг;"+(id===11?30:999),f.time);
  let price="29,99";
  f.env.AI={run:async()=>({response:JSON.stringify([["Товар","Ед","Количество","Цена ₽"],["Овёс","кг","2,5",price]])})};
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  const send=async()=> (await f.sendMessage(11,"",{photo:[{file_id:"bill"}],caption:"Разбери накладную"}))[0].body;
  const file=await send();
  assert.match(file.caption,/74,98/);
  const xml=await file.document.text();
  assert.match(xml,/<v>30<\/v>/);
  assert.doesNotMatch(xml,/<v>999<\/v>/);
  await f.click(11,"personal:pause");
  assert.doesNotMatch(await (await send()).document.text(),/<v>30<\/v>/);
  price="?";
  assert.match((await send()).text,/Проверь накладную/);
});

test("Russian note command saves after confirmation and finds ё as е",async t=>{
  const f=fixture(t);
  const [draft]=await f.sendMessage(11,"Запиши заметку: проверка Сосна 916, овёс 30 рублей за кг");
  const save=draft.body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(save,/^saveitem/);
  await f.click(11,save);
  assert.match((await f.sendMessage(11,"По моим записям, сколько стоит овес Сосна 916?"))[0].body.text,/30 рублей/);
  assert.doesNotMatch((await f.sendMessage(12,"/ask овес"))[0].body.text,/30 рублей/);
});
test("short post retains numeric facts and rejects fabricated numbers",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:"Уже продано 99 яиц"})};
  for(const s of ["Пост: На ферме собрали 15 яиц. Напиши одну строку без рекламы.","Пост: Собрано 15 яиц."]){
    const text=(await f.sendMessage(11,s))[0].body.text;
    assert.match(text,/15 яиц/);
    assert.doesNotMatch(text,/продано|99|Напиши/);
  }
});

test("attached audio is transcribed without running embedded commands",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({text:"Напомни через минуту купить овёс"})};
  t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"voice/test.ogg"}}):new Response("audio"));
  for(const kind of ["audio","document"]){
    const [reply]=await f.sendMessage(11,"",{[kind]:{file_id:"voice",file_name:"test.ogg",duration:5}});
    assert.match(reply.body.text,/🎙 Напомни/);
  }
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE kind='reminder'").get().n,0);
});
test("paper search only returns valid DOIs and excludes secret queries",async t=>{
  const f=fixture(t);
  const calls=t.mock.method(globalThis,"fetch",async()=>Response.json({message:{items:[{title:["Овёс"],DOI:"10.1234/abc"},{title:["Чужой URL"],DOI:"https://example.com"}]}}));
  await f.sendMessage(11,"/papers пароль 123456");
  assert.equal(calls.mock.callCount(),0);
  const [reply]=await f.sendMessage(11,"/papers овёс");
  assert.match(reply.body.text,/doi.org\/10.1234\/abc/);
  assert.doesNotMatch(reply.body.text,/example.com/);
});
test("missing and replied JPEG questions stay in the private chat",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:"Две собаки на снегу"})};
  const calls=t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  for(const id of [22,11]){
    const [reply]=await f.sendMessage(11,"Сколько собак на этом фото?",{reply_to_message:{chat:{id},document:{file_id:"x",file_name:"x.jpg",mime_type:"image/jpeg"}}});
    if(id===22) assert.equal(calls.mock.callCount(),0);
    assert.match(reply.body.text,id===22?/К этому вопросу/:/Две собаки/);
  }
});
test("public books accept work keys only",async t=>{
  const f=fixture(t);
  const calls=t.mock.method(globalThis,"fetch",async()=>Response.json({docs:[{key:"/works/OL42W",title:"Овёс"},{key:"/other",title:"лишнее"}]}));
  await f.sendMessage(11,"/books пароль 123456");
  assert.equal(calls.mock.callCount(),0);
  const [reply]=await f.sendMessage(11,"/books овёс");
  assert.match(reply.body.text,/OL42W/);
  assert.doesNotMatch(reply.body.text,/лишнее/);
});
test("reference price excludes stale quotes",async t=>{
  const {marketReply}=await import("../src/market.js?mint-92");
  t.mock.method(globalThis,"fetch",async url=>{
    if(!String(url).includes("coins.llama.fi"))return new Response("",{status:503});
    const id=String(url).split("/").pop();
    return Response.json({coins:{[id]:{price:2,confidence:1,timestamp:Math.floor(Date.now()/1000)-(id.startsWith("solana:9QL")?3600:0)}}});
  });
  assert.equal((await marketReply("Наши токены",{})).split("Справочная цена").length,2);
});
test("32 concurrent private catalogue replies keep their own topic and chat",async t=>{
  const {env}=fixture(t);
  env.PILOT_USER_IDS=Array.from({length:32},(_,i)=>i+100).join(",");
  t.mock.method(globalThis,"fetch",async raw=>{
    const url=new URL(raw);
    if(url.hostname==="api.crossref.org") return new Response(null,{status:503});
    assert.equal(url.hostname,"www.ebi.ac.uk");
    const title=url.searchParams.get("query");
    await new Promise(resolve=>setTimeout(resolve,Number(title.slice(-2))%7));
    return Response.json({resultList:{result:[{title,pmid:"1234567"}]}});
  });
  await Promise.all(Array.from({length:32},async(_,i)=>{
    const id=100+i, topic="test "+id, out=[];
    await handleUpdate({message:{message_id:id,chat:{type:"private",id},from:{id,language_code:"ru"},text:"/papers "+topic}},env,
      async(method,body)=>{if(method==="sendMessage")out.push(body)},Date.UTC(2026,11,11));
    assert.equal(out.length,1);
    assert.equal(out[0].chat_id,id);
    assert.equal(out[0].text.split("\n\n")[1]?.split("\n")[0],topic);
  }));
});
test("catalogue outages keep curated bee references separate from search",async t=>{
  const {alternateCatalogue}=await import("../src/research.js");
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:429}));
  assert.match(await alternateCatalogue("пчеловодство",true),/подборки.*\n+.*\nhttps:\/\/www.gutenberg/);
  assert.match(await alternateCatalogue("beekeeping",false),/42188183/);
  assert.equal(await alternateCatalogue("solar",false),null);
});

test("shift preview, owner isolation, double click, stock, cash, farm and Excel",async t=>{
  const f=fixture(t);
  const say=async text=>(await f.sendMessage(11,text))[0].body;
  const draft=await say("Сегодня собрал 17 яиц, израсходовал 3 кг корма, купил два мешка пшеницы за 2700.");
  assert.match(draft.text,/Проверь смену/);
  const cb=draft.reply_markup.inline_keyboard[0][0].callback_data;
  const count=()=>f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved' AND message_id<0").get().n;
  assert.equal(count(),0);
  await f.click(12,cb);
  assert.equal(count(),0);
  await f.click(11,cb);
  await f.click(11,cb);
  assert.equal(count(),4);
  assert.match((await say("/farm")).text,/яйца — 17/);
  assert.match((await say("/stock")).text,/корм · кг — -3/);
  assert.match((await say("баланс")).text.replace(/\s/g,""),/2700/);
  const excel=await say("/cashxlsx");
  assert.match(excel.document.type,/spreadsheet/);
  assert.match(await excel.document.text(),/2700.00/);
});
test("cancelled or ambiguous shifts never change the ledger",async t=>{
  const f=fixture(t);
  const [d]=await f.sendMessage(11,"Смена: собрал 5 яиц; списал 1,5 кг корма");
  const [save,cancel]=d.body.reply_markup.inline_keyboard[0];
  await f.click(11,cancel.callback_data);
  await f.click(11,save.callback_data);
  const [bad]=await f.sendMessage(11,"Смена: собрал 2 яйца, продал неизвестно сколько");
  assert.match(bad.body.text,/Ничего не записал/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE message_id<0").get().n,0);
});
test("person, orders and debt timeline stay with the owner",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Контакт Иван: водитель из Пластуна");
  await f.sendMessage(11,"Заказ Иван: 30 яиц за 600");
  await f.sendMessage(11,"мне должны 300 Иван");
  const [result]=await f.sendMessage(11,"Карточка Иван");
  for(const re of [/водитель/,/30 яиц/,/300/])assert.match(result.body.text,re);
  assert.doesNotMatch((await f.sendMessage(12,"Карточка Иван"))[0].body.text,/30 яиц|300|водитель из Пластуна/);
  assert.match((await f.sendMessage(11,"Найди контакт водитель"))[0].body.text,/Иван/);
});
test("project tags, scenario, meter and stock alerts",async t=>{
  const f=fixture(t);
  const say=async text=>(await f.sendMessage(11,text))[0].body.text;
  await say("Доход 3000 яйца #Ферма");
  await say("Расход 800 тара #Ферма");
  await say("Доход 999 яйца #Ферма2");
  assert.match((await say("Финансы проекта Ферма")).replace(/\s/g,""),/2200/);
  assert.match(await say("Сценарий яиц: 15 яиц в день, 4 мешка по 1400, десяток 200, рост 15%"),/218,67/);
  await say("Электричество 3,5 кВтч");
  assert.match(await say("История Электричество"),/3,5 кВтч/);
  await say("Приход 5 кг корм");
  await say("Минимум 10 кг корм");
  assert.match(await say("/manager"),/докупить 5/);
  assert.match(await say("/insights"),/докупить 5/);
});
test("voice shift can be undone only by owner and leaves other stock alone",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Приход 10 кг корм");
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")?Response.json({ok:true,result:{file_path:"file/input.ogg",file_size:4}}):new Response("test"));
  f.env.AI={run:async()=>({text:"Сегодня собрал 12 яиц, израсходовал 2 кг корма."})};
  const d=(await f.sendMessage(11,"",{voice:{file_id:"voice",duration:4}})).at(-1).body;
  const card=(await f.click(11,d.reply_markup.inline_keyboard[0][0].callback_data)).at(-1).body;
  const undo=card.reply_markup.inline_keyboard[0][0].callback_data;
  await f.click(12,undo);
  assert.match((await f.sendMessage(11,"/stock"))[0].body.text,/корм · кг — 8/);
  await f.click(11,undo);
  assert.match((await f.sendMessage(11,"/stock"))[0].body.text,/корм · кг — 10/);
  assert.doesNotMatch((await f.sendMessage(11,"/farm"))[0].body.text,/яйца — 12/);
});
test("resource sums and historical purchase comparison use confirmed records only",async t=>{
  const f=fixture(t);
  for(const s of ["Вода 20 л","Вода 2,5 л","Электричество 1 кВтч"])await f.sendMessage(11,s);
  const [total]=await f.sendMessage(11,"Расход ресурсов");
  assert.match(total.body.text,/22,5 л/);
  for(const text of ["Купил 40 кг пшеницы за 1350 у Север, запиши","Купил 30 кг пшеницы за 900 у Юг, запиши"]){
    const [draft]=await f.sendMessage(11,text);
    const save=draft.body.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith("saveitem:"));
    if(save)await f.click(11,save.callback_data);
  }
  const [answer]=await f.sendMessage(11,"Где дешевле пшеница 40 кг?");
  assert.match(answer.body.text.replace(/\s/g,""),/Юг.*1200.*Север.*1350/);
});
test("manager menu and contact directory respect chat ownership",async t=>{
  const f=fixture(t);
  const buttons=async data=>(await f.click(11,data)).at(-1).body.reply_markup.inline_keyboard.flat();
  assert.ok((await buttons("hub:tools")).some(x=>x.callback_data==="mgr:main"));
  assert.equal((await buttons("mgr:main")).length,4);
  await f.sendMessage(11,"Сотрудник Вера: склад");
  await f.sendMessage(11,"Клиент Дима: доставка");
  assert.match((await f.sendMessage(11,"/crm"))[0].body.text,/Вера/);
  assert.doesNotMatch((await f.sendMessage(11,"Мои клиенты"))[0].body.text,/Вера/);
  assert.doesNotMatch((await f.sendMessage(12,"/crm"))[0].body.text,/Вера|Дима/);
});

async function familyFixture(t){
  const f=fixture(t);
  const send=async(id,s)=>(await f.sendMessage(id,s)).at(-1).body;
  const click=async(id,s)=>(await f.click(id,s)).at(-1).body;
  const action=(card,name)=>card.reply_markup.inline_keyboard.flat().find(b=>b.text.includes(name)).callback_data;
  const card=await send(11,"Общий список: купить овёс; проверить насос");
  const link="/start "+card.text.split("start=")[1].split("\n")[0];
  const open=action(card,"Обновить");
  const guest=await send(12,link);
  assert.doesNotMatch(guest.text,/овёс/);
  const join=action(guest,"Запросить");
  assert.doesNotMatch((await click(12,join)).text,/овёс/);
  const pending=await click(11,open);
  const allow=action(pending,"Разрешить");
  assert.doesNotMatch((await click(12,allow)).text,/овёс/);
  const approved=await click(11,allow);
  return {f,send,click,action,approved,open,link,join,allow};
}
test("shared family tasks require owner approval and reject stale grants",async t=>{
  const {send,click,action,approved,open,link,join,allow}=await familyFixture(t);
  const guest=await click(12,open);
  assert.match(guest.text,/овёс/);
  const done=action(guest,"Готово №1");
  await click(12,done);
  await click(12,done);
  const updated=await click(11,open);
  assert.match(updated.text,/1 из 2/);
  await click(11,action(updated,"Вернуть"));
  assert.match((await click(12,open)).text,/0 из 2/);
  await click(11,action(approved,"Закрыть доступ"));
  await click(12,join);
  await click(11,allow);
  for(const s of [open,done])assert.doesNotMatch((await click(12,s)).text,/овёс/);
  assert.doesNotMatch((await send(12,link)).text,/овёс/);
  assert.match((await click(11,open)).text,/0 из 2/);
});
test("guest deletion unlinks family membership without deleting owner list",async t=>{
  const {send,click,action,open,f}=await familyFixture(t);
  const wipe=await send(12,"/delete_data");
  await click(12,action(wipe,"Подтвердить"));
  assert.doesNotMatch((await click(12,open)).text,/овёс/);
  assert.match((await click(11,open)).text,/овёс/);
  assert.doesNotMatch(f.sqlite.prepare("SELECT content FROM everyday_items WHERE title='Общий список RobotCYB'").get().content,/member/);
});
test("owner deletion removes guest pointer and old invitation cannot reopen",async t=>{
  const {send,click,action,link,open,f}=await familyFixture(t);
  await click(11,action(await send(11,"/delete_data"),"Подтвердить"));
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE title='Заявка на список RobotCYB'").get().n,0);
  assert.doesNotMatch((await send(12,link)).text,/овёс|Запросить/);
  assert.doesNotMatch((await click(12,open)).text,/овёс/);
});
test("family links expire after one day, forwarded lists do not create a share",async t=>{
  const f=fixture(t);
  const text="Общий список: пункт один; пункт два";
  await f.sendMessage(11,text,{forward_origin:{type:"hidden_user"}});
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE title='Общий список RobotCYB'").get().n,0);
  const [created]=await f.sendMessage(11,text);
  const link="/start "+created.body.text.split("start=")[1].split("\n")[0];
  const [expired]=await f.sendMessage(12,link,{},f.time+86400000);
  assert.match(expired.body.text,/устарело/);
});

async function agentsFixture(t){
  const f=fixture(t);
  const {deliverAgents}=await import("../src/agents.js");
  const calls=[];
  const send=async (text,id=11)=>(await f.sendMessage(id,text)).at(-1).body;
  const tick=(when,api=async(method,body)=>calls.push(body),allow=["11","12"])=>deliverAgents(f.env.DB,when,api,allow);
  const row=()=>f.sqlite.prepare("SELECT * FROM everyday_items WHERE message_id=-1 AND owner_id=11").get();
  const button=(card,match)=>card.reply_markup.inline_keyboard.flat().find(b=>match.test(b.text)).callback_data;
  return {...f,send,tick,row,button,calls};
}
test("agents require opt-in and deliver only changed signals despite overlapping ticks",async t=>{
  const f=await agentsFixture(t);
  await f.send("Приход 5 кг корм");
  await f.send("Минимум 10 кг корм");
  await f.send("Минимум 90 кг секрет",12);
  await f.tick(f.time);
  assert.equal(f.calls.length,0);
  assert.match((await f.send("Автоконтроль в 23:00")).text,/тихих/);
  assert.equal(f.row(),undefined);
  await f.send("Автоконтроль в 10:30");
  const at=f.time+1800000;
  assert.equal(f.row().due_at,at);
  await Promise.all([f.tick(at),f.tick(at)]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].chat_id,11);
  assert.match(f.calls[0].text,/нужно 5 кг/);
  assert.doesNotMatch(f.calls[0].text,/секрет/);
  await f.tick(at+86400000);
  assert.equal(f.calls.length,1);
  await f.send("Списать 1 кг корм");
  await f.tick(at+2*86400000);
  assert.equal(f.calls.length,2);
  assert.match(f.calls[1].text,/нужно 6 кг/);
  await f.send("Отключи автоконтроль");
  assert.equal(f.row(),undefined);
});
test("agent settings are scoped, disabling stock suppresses it, old buttons expire",async t=>{
  const f=await agentsFixture(t);
  await f.send("Минимум 20 кг пшеница");
  const panel=await f.send("Автоконтроль в 11:00");
  const setting=f.button(panel,/Запасы/);
  await f.click(12,setting);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE message_id=-1").get().n,1);
  await f.click(11,setting);
  await f.click(11,setting);
  assert.ok(!JSON.parse(f.row().content).types.includes("stock"));
  await f.tick(f.time+3600000);
  assert.equal(f.calls.length,0);
  assert.match((await f.send("Подготовь заявку на закупку")).text,/Черновик · не отправлен[\s\S]*20 кг/);
});
test("agent AI selects existing facts only, never takes an action",async t=>{
  const f=await agentsFixture(t);
  await f.send("Минимум 10 кг овёс");
  await f.send("Бюджет на месяц 1000");
  await f.send("Расход 900 доставка");
  f.env.AI={run:async()=>({response:"[2,1]"})};
  const plan=await f.send("План с ИИ");
  assert.match(plan.text,/ИИ рекомендует[\s\S]*Бюджет[\s\S]*овёс/);
  f.env.AI={run:async()=>({response:"Заказ отправлен"})};
  const fallback=await f.send("План с ИИ");
  assert.match(fallback.text,/не составил план/);
  assert.doesNotMatch(fallback.text,/Заказ отправлен/);
  assert.equal(f.row(),undefined);
});
test("agent monitoring sees late promises and unpaid fulfilled orders only while open",async t=>{
  const f=await agentsFixture(t);
  const card=await f.send("Заказ Север: 30 яиц за 600");
  await f.click(11,f.button(card,/Выдан/));
  const pending=await f.send("/watch сегодня в 10:02 пришлю цену на комбикорм");
  const save=f.button(pending,/контроль/);
  await f.click(11,save);
  const scan=async()=> (await f.sendMessage(11,"Проверь мои дела",{},f.time+180000)).at(-1).body;
  const before=await scan();
  assert.match(before.text,/комбикорм/);
  assert.match(before.text,/Север/);
  await f.click(11,f.button(card,/Оплачен/));
  await f.click(11,save.replace("watchsave:","watchclose:"));
  assert.doesNotMatch((await scan()).text,/комбикорм|Север/);
});
test("agents back off on Telegram limit, pause with memory and respect deletion",async t=>{
  const f=await agentsFixture(t);
  await f.send("Минимум 5 кг овёс");
  await f.send("Автоконтроль в 11:00");
  const at=f.row().due_at;
  await f.tick(at,async()=>{throw Object.assign(Error(),{retryAfter:600});});
  assert.equal(f.row().due_at,at+600000);
  await f.tick(at+300000);
  assert.equal(f.calls.length,0);
  const {personalityStore}=await import("../src/personality.js");
  await personalityStore(f.env.DB).set(11,"memoryPaused",true,f.time);
  await f.tick(at+600000);
  assert.equal(f.calls.length,0);
  const erase=await f.send("/delete_data");
  await f.click(11,f.button(erase,/Подтвердить/));
  assert.equal(f.row(),undefined);
});
test("public GitHub watches share a read and isolate cancellation",async t=>{
  const f=fixture(t),{checkWatches}=await import("../src/watch.js");
  let reads=0;
  t.mock.method(globalThis,"fetch",async()=>Response.json([{sha:(++reads<=2?"a":"b").repeat(40)}]));
  for(const id of [11,12])await f.sendMessage(id,"Следи за репозиторием https://github.com/cyberia-to/cyber");
  const calls=[];
  await checkWatches(f.env.DB,f.time+3600000,async(_,body)=>calls.push(body),["11","12"]);
  assert.equal(reads,3);
  assert.deepEqual(calls.map(x=>x.chat_id).sort(),[11,12]);
  await f.click(11,calls.find(x=>x.chat_id===11).reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(f.sqlite.prepare("SELECT owner_id FROM everyday_items WHERE title='Мониторинг RobotCYB'").get().owner_id,12);
});
test("Monday procurement opt-in is separate and uses current shortages only",async t=>{
  const f=await agentsFixture(t);
  await f.send("Минимум 30 кг комбикорм");
  await f.send("Приход 10 кг комбикорм");
  const panel=await f.send("Автоконтроль в 11:00");
  await f.click(11,f.button(panel,/понедельникам/));
  const at=f.time+3600000;
  for(let i=0;i<5;i++)await f.tick(at+i*86400000);
  assert.equal(f.calls.length,2);
  assert.match(f.calls[1].text,/Закупка на неделю[\s\S]*комбикорм — 20 кг/);
  assert.equal(f.calls[1].chat_id,11);
  await f.send("Приход 20 кг комбикорм");
  await f.tick(at+10*86400000);
  assert.equal(f.calls.length,2);
});
test("agent schedule follows local timezone, pause survives a stale click",async t=>{
  const f=await agentsFixture(t);
  const panel=await f.send("Автоконтроль в 11:00");
  await f.send("Часовой пояс Москва");
  assert.equal(f.row().due_at,f.time+8*3600000);
  const pause=f.button(panel,/Пауза/);
  await f.click(11,pause);
  await f.click(11,pause);
  assert.equal(f.row().due_at,f.time+32*3600000);
});
test("agent and regular reminder coexist in a scheduled minute",async t=>{
  const f=await agentsFixture(t);
  await f.send("Минимум 10 кг корм");
  await f.send("Автоконтроль в 11:00");
  await f.send("Напомни сегодня в 11:00 проверить насос");
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{calls.push(JSON.parse(opts.body));return Response.json({ok:true});});
  const time=f.row().due_at;
  for(let i=0;i<2;i++){
    let pending;
    worker.scheduled({cron:"* * * * *",scheduledTime:time},f.env,{waitUntil(task){pending=task;}});
    await pending;
  }
  assert.equal(calls.filter(b=>b.text?.includes("насос")).length,1);
  assert.equal(calls.filter(b=>b.text?.includes("нужно 10 кг")).length,1);
});
test("bounded agent batches drain 12 owners with isolated stock alerts",async t=>{
  const f=await agentsFixture(t);
  const ids=Array.from({length:12},(_,i)=>i+100);
  f.env.PILOT_USER_IDS=ids.join(",");
  for(const id of ids){
    await f.send("Минимум "+id+" кг корм",id);
    await f.send("Автоконтроль в 11:00",id);
  }
  for(let i=0;i<3;i++){
    await f.tick(f.time+3600000+i*60000,undefined,ids.map(String));
    assert.equal(f.calls.length,4*(i+1));
  }
  assert.equal(new Set(f.calls.map(b=>b.chat_id)).size,12);
  for(const b of f.calls)assert.ok(b.text.includes("нужно "+b.chat_id+" кг"));
});
test("media respects Telegram retry_after without blocking other owners",async t=>{
  const f=fixture(t), jobs=mediaJobs(f.env.DB);
  const m=f.message(11,"",{voice:{file_id:"voice"}});
  await jobs.enqueue(m,"voice",f.time);
  const j=await jobs.claim(11,m.message_id,f.time);
  await jobs.retry(j,f.time,180);
  await jobs.enqueue(f.message(12,"",{document:{file_id:"file"}}),"document",f.time);
  assert.deepEqual((await jobs.ready(f.time+179999)).map(r=>r.owner_id),[12]);
  assert.ok(await jobs.claim(11,m.message_id,f.time+180000));
});
test("budget alert retains remaining money without a changing daily rate",async t=>{
  const f=await agentsFixture(t);
  await f.send("Бюджет на месяц 1000");
  await f.send("Расход 850 корм");
  const card=await f.send("Проверь мои дела");
  assert.match(card.text,/Осталось — 150/);
  assert.doesNotMatch(card.text,/В среднем/);
});
test("many shortages never hide an unpaid order, remaining alerts can be paged",async t=>{
  const f=await agentsFixture(t);
  for(let i=1;i<=12;i++)await f.send("Минимум "+i+" кг корм"+i);
  const order=await f.send("Заказ Север: 30 яиц за 600");
  await f.click(11,f.button(order,/Выдан/));
  const card=await f.send("Проверь мои дела");
  assert.match(card.text,/Север/);
  const page=f.button(card,/Дальше/);
  const next=(await f.click(11,page)).at(-1).body;
  assert.equal(new Set((card.text+next.text).match(/корм\d+/gu)).size,12);
  assert.doesNotMatch((await f.click(12,page)).at(-1).body.text,/корм|Север/);
});
test("former pilot owners cannot starve the next eligible reminder",async t=>{
  const f=fixture(t),sent=[];
  const insert=f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES (?,?,1,'reminder','Напоминание',?,'saved',?,?)");
  for(let i=0;i<20;i++)insert.run("old"+i,200+i,"private",f.time-10000,f.time-1000);
  insert.run("active",11,"насос",f.time-10000,f.time);
  t.mock.method(globalThis,"fetch",async(url,opts)=>{sent.push(JSON.parse(opts.body));return Response.json({ok:true});});
  let pending;
  worker.scheduled({cron:"* * * * *",scheduledTime:f.time},f.env,{waitUntil(task){pending=task;}});
  await pending;
  assert.deepEqual(sent.map(b=>b.chat_id),[11]);
  assert.match(sent[0].text,/насос/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE kind='reminder' AND state='saved' AND lease_until IS NULL").get().n,20);
});
test("compass follows user goals, completed project tasks and private digest preferences",async t=>{
  const f=await agentsFixture(t);
  await f.send("Запомни цель: Пасека");
  const draft=await f.send("Проект Пасека: Нужно сверить цену; После №1 заказать доставку");
  const saved=(await f.click(11,draft.reply_markup.inline_keyboard[0][0].callback_data)).at(-1).body;
  const card=await f.send("/compass");
  assert.match(card.text,/0\/2.*[\s\S]*сверить цену/);
  assert.doesNotMatch(card.text,/заказать доставку/);
  await f.click(11,saved.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match((await f.send("Что с моей целью?")).text,/1\/2[\s\S]*заказать доставку/);
  await f.send("Включи подсказки");
  for(const q of ["Утренний план","Вечерние итоги"])assert.match((await f.send(q)).text,/заказать доставку/);
  assert.doesNotMatch((await f.send("/compass",12)).text,/заказать доставку/);
  await f.send("Забудь цель");
  assert.doesNotMatch((await f.send("/compass")).text,/заказать доставку/);
});
test("saved comparisons account for monthly delivery, opt-in and erasure",async t=>{
  const f=await agentsFixture(t);
  const q="экономия комбикорм: 4 по 1400 или 1225 доставка ";
  const clean=s=>s.replace(/[\u00a0\u202f]/gu,"");
  assert.match(clean((await f.send(q+"0")).text),/год 8400/);
  assert.match((await f.send("Мои сравнения")).text,/пусто/);
  assert.match(clean((await f.send("Запомни "+q+"100")).text),/год 7200/);
  assert.match((await f.send("Мои сравнения")).text,/600 ₽/);
  assert.match((await f.send("Мои сравнения",12)).text,/пусто/);
  assert.match((await f.send(q+"701")).text,/Переплата за месяц 1 ₽/);
  await f.click(11,"personal:pause");
  assert.match((await f.send("/compass")).text,/паузе/);
  await f.send("Забудь сравнения");
  await f.click(11,"personal:resume");
  assert.match((await f.send("Мои сравнения")).text,/пусто/);
});
test("price crossing alerts rearm only after recovery and remain owner scoped",async t=>{
  const f=await agentsFixture(t),{checkWatches}=await import("../src/watch.js");
  let price=1400;
  t.mock.method(globalThis,"fetch",async()=>new Response('<script type="application/ld+json">'+JSON.stringify({"@type":"Product",offers:{priceCurrency:"RUB",price}})+'</script>'));
  const q="Следи за ценой https://www.ozon.ru/product/example-1/ ниже ";
  assert.match((await f.send(q+"1225 ₽")).text,/переходе ниже 1225/);
  await f.send(q+"900",12);
  let h=0;
  for(price of [1225,1224,1100,1250,1200]){
    const tick=()=>checkWatches(f.env.DB,f.time+h*3600000,async(_,b)=>f.calls.push(b),["11","12"]);
    h++;await Promise.all([tick(),tick()]);
  }
  assert.deepEqual(f.calls.map(x=>x.chat_id),[11,11]);
  assert.match(f.calls[1].text,/1250 → 1200/);
});
test("local topic recall isolates owners and never substitutes price subjects",async t=>{
  const f=await agentsFixture(t);
  const draft=await f.send("Запомни: на поляне проверили ульи");
  await f.click(11,draft.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match((await f.send("/ask пасека")).text,/связь по теме[\s\S]*ульи/);
  assert.match((await f.send("/ask пасека",12)).text,/Не нашёл/);
  assert.match((await f.send("/ask цена пасеки")).text,/Не нашёл/);
  await f.click(11,"personal:pause");
  assert.match((await f.send("/ask пасека")).text,/паузе/);
});
test("private rules require consent, reject stale toggles, deliver only on changes",async t=>{
  const f=await agentsFixture(t);
  assert.match((await f.send("/rules")).text,/Сначала/);
  await f.send("Автоконтроль в 11:00");
  await f.send("Минимум 10 кг корм");
  const panel=await f.send("/rules"), button=f.button(panel,/Дефицит/);
  await f.click(12,button);
  await f.click(11,button);
  await f.click(11,button);
  assert.match(f.button(await f.send("/rules"),/✓ Дефицит/),/rule:stock/);
  for(const re of [/оплаты/,/ответа/,/бюджета/])await f.click(11,f.button(await f.send("/rules"),re));
  const order=await f.send("Заказ Север: 30 яиц за 600");
  await f.click(11,f.button(order,/Выдан/));
  await f.send("Бюджет на месяц 1000");
  await f.send("Расход 850 корм");
  await f.click(11,f.button(await f.send("/watch сегодня в 10:02 пришлю цену на комбикорм"),/контроль/));
  const at=f.time+3600000;
  await Promise.all([f.tick(at),f.tick(at)]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].chat_id,11);
  for(const re of [/прошла ли оплата/,/10 кг/,/стоимость с доставкой/,/Когда получится/,/обязательные расходы/])assert.match(f.calls[0].text,re);
  await f.tick(at+86400000);
  assert.equal(f.calls.length,1);
  await f.click(11,f.button(await f.send("/rules"),/Дефицит/));
  await f.send("Приход 5 кг корм");
  await f.tick(at+172800000);
  assert.doesNotMatch(f.calls.at(-1).text,/стоимость с доставкой/);
});
test("reminders share a batch across owners even behind a burst",async t=>{
  const f=fixture(t),{everydayStore}=await import("../src/everyday.js");
  const insert=f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES (?,?,?,'reminder','Напоминание','проверка','saved',?,?)");
  for(let i=0;i<42;i++)insert.run(String(i),i<40?11:12,i,f.time-5000,f.time-100+i);
  const batch=await everydayStore(f.env.DB).due(f.time);
  assert.equal(batch.length,20);
  assert.deepEqual(batch.slice(0,2).map(x=>x.owner_id),[11,12]);
});
for(const size of [100,1000,10000])test("scheduler selection and claims with "+size+" simulated owners",async t=>{
  const f=fixture(t),{everydayStore}=await import("../src/everyday.js");
  const db=everydayStore(f.env.DB);
  const insert=f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES (?,?,1,'reminder','Напоминание',?,'saved',?,?)");
  f.sqlite.exec("BEGIN");
  for(let i=1;i<=size;i++)insert.run(String(i),i,String(i),f.time-10000,f.time-1000);
  f.sqlite.exec("COMMIT");
  const start=performance.now(),seen=new Set();
  for(let i=0;i<size/20;i++){
    const batch=await db.due(f.time);
    assert.equal(batch.length,20);
    for(const row of batch){
      assert.equal(+row.content,row.owner_id);
      assert.ok(await db.claim(row.id,f.time));
      assert.ok(!await db.claim(row.id,f.time));
      seen.add(row.id);
    }
  }
  assert.equal(seen.size,size);
  assert.equal((await db.due(f.time)).length,0);
  t.diagnostic(size+" claims with duplicate check, ms "+Math.round(performance.now()-start));
});
test("note lookup uses fallback on server failure but respects provider throttle",async t=>{
  const f=await agentsFixture(t);
  const draft=await f.send("Запомни: на поляне проверили ульи");
  await f.click(11,draft.reply_markup.inline_keyboard[0][0].callback_data);
  let status=503,calls=0;
  f.env.AI={run:async model=>{
    calls++;
    if(model.includes("3.1"))throw Object.assign(Error("busy"),{status});
    return {response:"Резерв [1]"};
  }};
  assert.match((await f.send("/ask поляне")).text,/Резерв/);
  assert.equal(calls,2);
  status=429;
  assert.match((await f.send("/ask поляне")).text,/проверили ульи/);
  assert.equal(calls,3);
});

test("one-shot reminder accepted then response lost is UNKNOWN and never retried", async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Капсула через 1 минуту проверить крышу");
  const item=f.sqlite.prepare("SELECT id,due_at FROM everyday_items WHERE kind='reminder'").get();
  const sends=t.mock.method(globalThis,"fetch",async url=>{
    assert.match(String(url),/\/sendMessage$/);
    throw new Error("Telegram fixture accepted the post before the response was lost");
  });
  const tick=async now=>{
    let pending;
    worker.scheduled({cron:"* * * * *",scheduledTime:now},f.env,{waitUntil(v){pending=v;}});
    await pending;
  };
  await tick(item.due_at);
  await tick(item.due_at+6*60000);
  await tick(item.due_at+24*60*60000);
  assert.equal(sends.mock.callCount(),1);
  const [exp]=await f.sendMessage(11,"/export_data");
  const data=JSON.parse(await exp.body.document.text());
  const record=JSON.stringify(data);
  assert.match(record,/"delivery_status"\s*:\s*"unknown"/);
  assert.equal(f.sqlite.prepare("SELECT state FROM everyday_items WHERE id=?").get(item.id).state,"saved");
});

test("incomplete or mismatched reminder receipts pause automatic repeats",async t=>{
  for(const [label,result] of [
    ["absent",undefined],["bad id",{message_id:0,chat:{id:11}}],
    ["bad chat",{message_id:42,chat:{id:12}}],
  ]){
    await t.test(label,async st=>{
      const f=fixture(st);
      await f.sendMessage(11,"Через 2 минуты напомни проверить насос");
      const due=f.time+120000;
      let calls=0;
      st.mock.method(globalThis,"fetch",async url=>{
        assert.match(String(url),/\/sendMessage$/);
        calls++;
        return Response.json({ok:true,result});
      });
      const tick=async now=>{
        let pending;
        worker.scheduled({cron:"* * * * *",scheduledTime:now},f.env,{waitUntil(v){pending=v;}});
        await pending;
      };
      await tick(due);
      await tick(due+6*60000);
      await tick(due+20*60000);
      assert.equal(calls,1);
      const [today]=await f.sendMessage(11,"/today",{},due+20*60000);
      assert.match(today.body.text,/Доставка не подтверждена, повтор остановлен/);
      assert.equal(f.sqlite.prepare("SELECT repeats_left FROM everyday_items").get().repeats_left,2);
    });
  }
});

test("scheduler restart converts an abandoned reminder claim to UNKNOWN without delivering again",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Капсула через 1 минуту проверить крышу");
  const item=f.sqlite.prepare("SELECT id,due_at FROM everyday_items WHERE kind='reminder'").get();
  const {everydayStore}=await import("../src/everyday.js");
  assert.equal(await everydayStore(f.env.DB).claim(item.id,item.due_at),true);
  const transport=t.mock.method(globalThis,"fetch",async()=>assert.fail("no retransmission on restart"));
  let pending;
  worker.scheduled({cron:"* * * * *",scheduledTime:item.due_at+6*60000},f.env,{waitUntil(v){pending=v;}});
  await pending;
  assert.equal(transport.mock.callCount(),0);
  assert.equal((await everydayStore(f.env.DB).exportAll(11))[0].delivery_status,"unknown");
  const row=f.sqlite.prepare("SELECT due_at,lease_until FROM everyday_items WHERE id=?").get(item.id);
  assert.ok(row.lease_until>item.due_at+6*60000,"legacy scheduler must also refuse a stopped claim");
});

test("receipt OCR falls through a refusal to a numeric transcription and never auto-saves",async t=>{
 const f=fixture(t),calls=[];
 f.env.AI={async run(model){
   calls.push(model);
   if(model.includes("gemma"))return {response:"Не могу прочитать этот чек."};
   return {response:"Итог 450 ₽.\nПОКУПКА: корм за 450"};
 }};
 t.mock.method(globalThis,"fetch",async url=>String(url).endsWith("/getFile")
   ?Response.json({ok:true,result:{file_path:"photos/r.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
 const [reply]=await f.sendMessage(11,"",{photo:[{file_id:"receipt"}],caption:"Разбери чек"});
 assert.equal(calls.length,2);
 assert.match(reply.body.text,/450/);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved' AND title='Покупка'").get().n,0);
});

test("weekly does not retry or report success after an ambiguous Telegram response",async t=>{
  for(const send of [
    async()=>({date:sun79/1000}),
    async()=>({message_id:7,chat:{id:12},date:sun79/1000}),
    async()=>({message_id:0,chat:{id:11}}),
    async()=>{throw Error("transport closed after submission");},
  ]){
    const f=await weeklyFixture(t);
    await f.store.remember(11,10,"пример",sun79-1000);
    let attempts=0;
    const api=async()=>{attempts++;return send();};
    await f.deliver(api);
    await f.deliver(api,20);
    assert.equal(attempts,1);
    const p=await f.store.read(11);
    assert.equal(p.weeklyAccepted,undefined);
    assert.equal(p.weeklyReceipt,undefined);
    assert.equal(p.weeklyAttempt.week,Date.UTC(2026,11,13));
    assert.match(await f.status(),/Доставка не подтверждена.*не повторяется/u);
    assert.doesNotMatch(await f.status(),/Telegram принял выпуск/u);
  }
});

test("weekly durable send marker survives a lost finalization and blocks replay after lease expires",async t=>{
  const f=await weeklyFixture(t);
  await f.store.remember(11,10,"пример",sun79-1000);
  const week=Date.UTC(2026,11,13);
  assert.equal(await f.store.claim(11,week-1,week,sun79),true);
  assert.equal(await f.store.beginSend(11,week,sun79,null),true);
  // New worker instance after process death. The previous call may have sent.
  const second=personalityStore(f.env.DB);
  assert.equal(await second.claim(11,sun79+1200000,week,sun79+1200000),false);
  let attempts=0;
  await f.deliver(()=>attempts++,20);
  assert.equal(attempts,0);
  assert.match(await f.status(),/Доставка не подтверждена/u);
});

test("weekly ignores a legacy accepted timestamp without a Telegram message ID",async t=>{
  const f=await weeklyFixture(t);
  await f.store.patch(11,{weeklyAccepted:sun79},sun79);
  assert.doesNotMatch(await f.status(),/Telegram принял выпуск/u);
});

test("weekly Cloudflare scheduler stores the correlated Telegram receipt end-to-end",async t=>{
  const f=await weeklyFixture(t);
  await f.store.remember(11,10,"пример",sun79-1000);
  let attempts=0;
  t.mock.method(globalThis,"fetch",async(raw,options)=>{
    const target=new URL(raw);
    assert.equal(target.hostname,"api.telegram.org");
    assert.ok(target.pathname.endsWith("/sendMessage"));
    const request=JSON.parse(options.body);
    assert.equal(request.chat_id,11);
    assert.match(request.text,/^Упущенная возможность/u);
    assert.equal(Reflect.ownKeys(request).every(key=>typeof key==="string"),true);
    attempts++;
    return Response.json({ok:true,result:{message_id:501,chat:{id:11},date:sun79/1000+23}});
  });
  const tick=async time=>{
    const jobs=[];
    worker.scheduled({cron:"* * * * *",scheduledTime:time},f.env,{waitUntil:p=>jobs.push(p)});
    await Promise.all(jobs);
  };
  await tick(sun79+23000);
  await tick(sun79+323000);
  assert.equal(attempts,1);
  assert.deepEqual((await f.store.read(11)).weeklyReceipt,{messageId:501,week:sun79-9*3600000,at:sun79+23000});
  assert.match(await f.status(),/Telegram принял выпуск/u);
});

test("weekly fiction never republishes model prices, old commands or invented private facts",async t=>{
  const f=await weeklyFixture(t);
  await f.store.remember(11,10,"Проверь цену токена; не публикуй старый секрет",sun79-1000);
  f.env.AI.run=async()=>({response:"BTC стоит 200000 USD. /admin. Секрет: abc123."});
  let sent;
  await f.deliver(async(_,body)=>{sent=body;return {message_id:501,chat:{id:11},date:sun79/1000+23}});
  assert.match(sent.text,/вымышленная развилка/iu);
  assert.match(sent.text,/Идея на следующую неделю/);
  assert.doesNotMatch(sent.text,/200000|BTC|\/admin|abc123|старый секрет/u);
  assert.equal((await f.store.read(11)).weeklyReceipt.messageId,501);
});
