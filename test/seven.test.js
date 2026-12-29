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

test("seven compares normalized units, owners and duplicate records",async t=>{
 const f=fixture(t),ask=async(id,cmd="У кого лучше купить комбикорм?")=>(await f.sendMessage(id,cmd)).at(-1).body.text;
 await add(f,701,purchaseTitle,"35 кг комбикорм за 1400 у Ивана",1);
 await add(f,702,purchaseTitle,"40 кг комбикорм за 1200 у Анны",2);
 await add(f,703,purchaseTitle,"2 мешка комбикорм за 2500 у Олега",3);
 const result=await ask(11);
 assert.match(result,/Анны · 30 ₽/);
 assert.match(result,/Ивана · 40 ₽/);
 assert.match(result,/ценами — 10 ₽/);
 assert.match(result,/Проверь вес мешков/);
 assert.doesNotMatch(await ask(12),/Ивана/);
 assert.match(await ask(11,"Прогноз закупок комбикорм"),/Мало истории/);
 await add(f,704,purchaseTitle,"35 кг комбикорм за 1400 у Ивана",1);
 assert.match(await ask(11),/Возможные повторы/);
});
test("seven forecast needs all periods and uses latest supplier quote",async t=>{
 const f=fixture(t);
 for(const [i,age] of [2,35,72,110].entries())await add(f,730+i,purchaseTitle,"10 кг овёс за "+(100+i*100)+" у Ивана",age);
 const ask=async text=>(await f.sendMessage(11,text)).at(-1).body.text;
 assert.match(await ask("Прогноз закупок овес"),/10 кг на 200 ₽/);
 assert.match(await ask("Сравни поставщиков: овёс"),/Ивана · 10 ₽/);
});
test("seven manual corrections preserve goal on repeat and respect pause",async t=>{
 const f=fixture(t),p=personalityStore(f.env.DB);
 await f.sendMessage(11,"Исправь цель: Пасека");
 await f.sendMessage(11,"Исправь следующий шаг: Купить рамки");
 await f.sendMessage(11,"Исправь цель: Пасека");
 assert.equal((await p.read(11)).personal.step,"Купить рамки");
 await f.sendMessage(11,"Исправь привычку: Вести журнал");
 await f.sendMessage(11,"Исправь привычку: Играть",{forward_origin:{type:"hidden_user"}});
 await p.set(11,"memoryPaused",1,f.time);
 await f.sendMessage(11,"Исправь привычку: Читать");
 assert.equal((await p.read(11)).personal.habit,"Вести журнал");
});