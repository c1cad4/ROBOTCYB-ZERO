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


const ask=f=>async(text,id=11)=>(await f.sendMessage(id,text)).at(-1).body;
test("office separates cash from orders, clients and debts, private files only",async t=>{
 const f=fixture(t),send=ask(f);
 await send("Заказ Север: 30 яиц за 600");
 await send("Заказ Юг: 40 яиц за 800");
 await add(f,710,"Учёт RobotCYB",JSON.stringify({type:"доход",label:"продажа",value:30000}));
 await add(f,711,"Учёт RobotCYB",JSON.stringify({type:"мне должны",label:"Север",value:90000}));
 await add(f,712,"Учёт RobotCYB",JSON.stringify({type:"мне вернули",label:"Север",value:20000}));
 const result=(await send("Сверка с Север")).text;
 assert.match(result,/Мне должны, ₽ · 700/);
 assert.match(result,/30 яиц/);
 assert.doesNotMatch(result,/40 яиц/);
 assert.doesNotMatch((await send("Сверка с Север",12)).text,/30 яиц/);
 assert.match((await send("Отчёт руководителя")).text,/Разница по кассе, ₽ · 300/);
 const doc=await send("КП для Север");
 assert.equal(doc.chat_id,11);
 const xml=await doc.document.text();
 assert.match(xml,/30 яиц/);
 assert.doesNotMatch(xml,/40 яиц/);
 assert.match(await (await send("Отчёт руководителя Excel")).document.text(),/xl\/workbook.xml/);
 await personalityStore(f.env.DB).set(11,"memoryPaused",1,f.time);
 assert.match((await send("Отчёт руководителя")).text,/паузе/);
});
test("office costs, delivered prices, stock gaps and production plan",async t=>{
 const f=fixture(t),send=ask(f);
 assert.match((await send("Партия: 450 шт; затраты 5600; цена 20")).text,/280 шт/);
 assert.match((await send("Прайсы: Иван 35 кг за 1225 доставка 150; Анна 40 кг за 1400 доставка 0")).text,/Анна · 35 ₽/);
 assert.match((await send("Прайсы: Иван 35 кг за 1225 доставка 150; Анна 40 л за 1400 доставка 0")).text,/одной единице/);
 for(const [id,type,value] of [[810,"приход",800],[811,"минимум",1200]])await add(f,id,"Учёт RobotCYB",JSON.stringify({type,label:"корм",unit:"кг",value}));
 assert.match((await send("Закупка до минимума")).text,/докупить 4/);
 await send("Заказ Север: 5 десятков яиц за 1000");
 for(let i=0;i<7;i++)await add(f,850+i,"Операции RobotCYB",JSON.stringify({type:"yield",label:"яйца",value:1500}),i);
 assert.match((await send("План выпуска яиц остаток 20")).text,/около 2 производственных/);
});
test("office paid but unfulfilled order never generates an offer",async t=>{
 const f=fixture(t);
 await add(f,999,"Операции RobotCYB",JSON.stringify({type:"order",customer:"Север",description:"10 яиц",value:20000,paid:1,done:0}));
 assert.match((await ask(f)("КП для Север")).text,/оплаченные/);
});