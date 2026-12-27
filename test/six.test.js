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
import {sendTable} from "../src/table.js";

import {everydayStore,purchaseTitle} from "../src/everyday.js";
import {stockRisks} from "../src/analytics.js";
async function add(f,id,title,content,age=0){
 const row=await everydayStore(f.env.DB).draft(11,id,"note",title,content,f.time-age*86400000);
 f.sqlite.prepare("UPDATE everyday_items SET state='saved' WHERE id=?").run(row.id);
}
test("stack six topic, open work, isolation and pause",async t=>{
 const f=fixture(t);
 const draft=(await f.sendMessage(11,"Проект Пасека: нужно купить рамки")).at(-1).body;
 await f.click(11,draft.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith("sec:save:")).callback_data);
 await add(f,501,purchaseTitle,"рамки за 420 у Ивана");
 const ask=async(id,text)=>(await f.sendMessage(id,text)).at(-1).body.text;
 assert.match(await ask(11,"Приоритеты проектов?"),/купить рамки/);
 const topic="Сводка по теме рамки";
 const result=await ask(11,topic);
 for(const word of ["420","Ивана","Пасека"])assert.ok(result.includes(word),result);
 assert.doesNotMatch(await ask(12,topic),/420|Ивана|Пасека/);
 await personalityStore(f.env.DB).set(11,"memoryPaused",1,f.time);
 assert.match(await ask(11,topic),/паузе/);
});
test("stack six stock evidence, opt-in digest and stale history",async t=>{
 const f=fixture(t);
 const entry=(id,type,value,age)=>add(f,id,"Учёт RobotCYB",JSON.stringify({type,label:"пшеница",value,unit:"кг"}),age);
 const risk=()=>stockRisks(f.env.DB,11,f.time);
 await entry(401,"приход",5000,4);
 await entry(402,"списать",1000,2);
 await entry(403,"списать",1000,1);
 assert.equal(await risk(),null);
 await entry(404,"списать",1000,0);
 assert.match(await risk(),/примерно на 2 дн/);
 assert.equal(await stockRisks(f.env.DB,11,f.time+8*86400000),null);
 assert.equal(await stockRisks(f.env.DB,12,f.time),null);
 await personalityStore(f.env.DB).set(11,"briefHints",1,f.time);
 assert.match((await f.sendMessage(11,"Утренний план")).at(-1).body.text,/пшеница/);
});