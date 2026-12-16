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
import {multiList} from "../src/intent-pack.js";
import {draftKind} from "../src/brief-actions.js";
test("multi task draft keeps shopping nouns together and warns about missing time",async t=>{
 const f=fixture(t);
 const input="Циб, завтра нужно купить корм и воду, позвонить Ивану в 12:40 и проверить пчёл";
 assert.equal(multiList(input).source,"купить корм и воду; позвонить Ивану завтра в 12:40; проверить пчёл");
 assert.equal(multiList("Надо купить корм и воду"),null);
 const response=(await f.sendMessage(11,input)).at(-1).body.text;
 assert.match(response,/без уведомлений/);
 assert.match(response,/12:40/);
 assert.match(response,/3\. проверить пчёл/);
});
test("private style and paused recall respect boundaries",async t=>{
 const f=fixture(t),p=personalityStore(f.env.DB);
 await f.sendMessage(11,"Циб, говори как друг");
 assert.equal((await p.read(11)).style,"friend");
 await f.sendMessage(11,"Отвечай прямо",{forward_origin:{type:"hidden_user"}});
 assert.equal((await p.read(11)).style,"friend");
 assert.equal((await p.read(12)).style,"cold");
 await p.set(11,"memoryPaused",1,f.time);
 assert.match((await f.sendMessage(11,"Вспомни про пасеку")).at(-1).body.text,/на паузе/);
});
test("translation retains the original when model changes amounts",async t=>{
 const f=fixture(t);
 assert.equal(draftKind("Переведи на китайский"),"переведи на китайский");
 assert.equal(draftKind("Сделай промпт для музыки"),"промпт для музыки");
 f.env.AI={run:async()=>({response:"Feed 2000"})};
 const result=(await f.sendMessage(11,"Переведи на английский: Корм 1400")).at(-1).body.text;
 assert.match(result,/изменились числа/);
 assert.match(result,/1400/);
 assert.doesNotMatch(result,/2000/);
});