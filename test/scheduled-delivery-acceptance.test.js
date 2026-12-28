import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker, { handleUpdate } from "../src/worker.js";

const migrations = new URL("../migrations/", import.meta.url);
const owner = 11;
const group = -55;
const other = 12;
const thread = 42;
const hour = 3600000;
const start = Date.UTC(2026, 11, 19, 21); // 07:00 in Vladivostok.
const newsId = 7001;
const repo = "openai/openai-agents-python";
const tag = "robotcyb-fixture-not-a-release";
const base = "https://api.telegram.org/botfixture-no-network/";

function fixture(t, { newsChat = group } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const file of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort())
    sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));

  const env = {
    PILOT_USER_IDS: String(owner),
    TELEGRAM_BOT_TOKEN: "fixture-no-network",
    TELEGRAM_BOT_USERNAME: "robotcyb_bot",
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args) {
            return {
              exec: () => /^SELECT /u.test(sql.trim()) ? { results: statement.all(...args) } : { meta: statement.run(...args) },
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
          const result = statements.map(statement => statement.exec());
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  const sent = [], unexpected = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = String(input);
    if (url === "https://api.github.com/repos/" + repo + "/releases/latest")
      return Response.json({ id: newsId, tag_name: tag, published_at: new Date(start - hour).toISOString(),
        html_url: "https://github.com/" + repo + "/releases/tag/" + tag });
    if (["google/adk-python", "langchain-ai/langgraph"].some(name =>
      url === "https://api.github.com/repos/" + name + "/releases/latest"))
      return new Response(null, { status: 404 });
    if (url === base + "getChatAdministrators") {
      const body = JSON.parse(options.body);
      if (body.chat_id === group) return Response.json({ ok: true, result: [{ user: { id: owner }, status: "creator" }] });
    }
    if (url === base + "sendMessage") {
      const body = JSON.parse(options.body);
      const isNews = body.chat_id === group && body.message_thread_id === thread && body.text.includes(tag);
      const isReminder = body.chat_id === owner && /письмо/iu.test(body.text);
      if (isNews || isReminder) {
        sent.push(body);
        return Response.json({ ok: true, result: { message_id: sent.length, chat: { id: isNews ? newsChat : owner } } });
      }
    }
    // Never call a real host, even if a future scheduler adds a new outbound job.
    unexpected.push(url.split("/").at(-1));
    throw new Error("Unexpected destination or operation");
  });
  t.after(() => assert.deepEqual(unexpected, []));
  t.mock.timers.enable({ apis: ["Date"], now: start });

  let nextId = 100;
  const commandApi = async (method, body) => {
    if (method === "getChatAdministrators" && body.chat_id === group)
      return [{ user: { id: owner }, status: "creator" }];
    return {};
  };
  async function command(text, chat = { type: "private", id: owner }, time = start, callback) {
    const from = { id: owner, language_code: "ru", is_bot: false };
    const message = { text, message_id: nextId++, chat, from,
      ...(chat.id === group ? { is_topic_message: true, message_thread_id: thread } : {}) };
    const calls = [];
    await handleUpdate(callback ? { callback_query: { id: "cb", from, message, data: callback } } : { message },
      env, async (method, body) => { calls.push(body); return commandApi(method, body); }, time);
    return calls;
  }
  async function tick(time, copies = 1) {
    t.mock.timers.setTime(time);
    const jobs = [];
    for (let i = 0; i < copies; i++)
      worker.scheduled({ cron: "* * * * *", scheduledTime: time }, env, { waitUntil: job => jobs.push(job) });
    await Promise.all(jobs);
  }
  const setupNews = () => command("/social новости ии", { type: "supergroup", id: group });
  const receipt = () => JSON.parse(sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-12").get()?.content ?? "{}")[newsId];
  return { sqlite, sent, command, tick, setupNews, receipt };
}

test("isolated scheduler delivers one news post and one rescheduled reminder, ignores cancelled and other owner", async t => {
  const f = fixture(t);
  await f.setupNews();
  await f.command("Капсула через 5 минут открыть письмо");
  const moved = await f.command("Открыть письмо перенеси на завтра в 08");
  assert.ok(moved.some(body => /Перенёс письмо/u.test(body.text ?? "")));
  const cancelled = await f.command("Капсула через 5 минут проверить насос");
  const cancel = cancelled.flatMap(body => body.reply_markup?.inline_keyboard?.flat() ?? [])
    .find(button => button.callback_data?.startsWith("stopreminder:"));
  assert.ok(cancel);
  await f.command("", undefined, start + 60000, cancel.callback_data);
  f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES('outside-allowlist',?,400,'reminder','Напоминание','не тестовый получатель','saved',?,?)")
    .run(other, start, start + 5 * 60000);
  const due = start + 25 * hour;
  assert.equal(f.sqlite.prepare("SELECT due_at FROM everyday_items WHERE owner_id=? AND kind='reminder' AND state='saved'").get(owner).due_at, due);
  await f.tick(start + 5 * 60000, 2);
  assert.deepEqual(f.sent, []);
  await f.tick(start + hour, 2);
  assert.deepEqual(f.sent.map(body => body.chat_id), [group]);
  assert.deepEqual(f.receipt(), { state: "confirmed", at: start + hour, id: 1 });
  await f.tick(start + 6 * hour, 2);
  await f.tick(due, 2);
  await f.tick(due + 5 * 60000, 2);
  assert.deepEqual(f.sent.map(body => body.chat_id), [group, owner]);
  assert.match(f.sent[1].text, /письмо/iu);
  assert.equal(f.sqlite.prepare("SELECT state FROM everyday_items WHERE owner_id=? AND kind='reminder' AND due_at=?").get(owner, due)?.state, "sent");
});

test("isolated scheduler does not count a news receipt for a different chat as a delivery", async t => {
  const f = fixture(t, { newsChat: -56 });
  await f.setupNews();
  await f.tick(start + hour, 2);
  await f.tick(start + 6 * hour, 2);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.receipt(), { state: "unknown", at: start + hour });
});
