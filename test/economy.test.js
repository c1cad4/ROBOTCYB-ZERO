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

import {reserveChat} from "../src/growth.js";
const day=86400000;
const ask=async(f,id,text,now=f.time)=>(await f.sendMessage(id,text,{},now)).at(-1).body.text;
test("economy previews and trial never bill, expire or alter real rate caps",async t=>{
 const f=fixture(t);
 assert.match(await ask(f,11,"/plans"),/Бизнес/);
 for(const key of ["pro","family","business"]){
   const result=await f.click(11,"eco:apply:"+key);
   assert.deepEqual(result.filter(x=>x.method.includes("Invoice")||x.method.includes("Payment")),[]);
   assert.match(result.at(-1).body.text,/Реальный лимит/);
 }
 assert.match(await ask(f,11,"/balance"),/Бизнес/);
 assert.match(await ask(f,12,"/balance"),/Бесплатный/);
 const requests=await Promise.all(Array.from({length:14},()=>reserveChat(f.env.DB,11,f.time)));
 assert.equal(requests.filter(Boolean).length,12);
 assert.match(await ask(f,11,"/costdemo 500"),/12 запросов ≈ 6 ₽/);
 assert.match(await ask(f,11,"/stars 300"),/10 XTR/);
 assert.match(await ask(f,11,"/balance",f.time+30*day),/Бесплатный/);
});
test("economy referral requires primary usage, no self or repeated start rewards",async t=>{
 const f=fixture(t);
 const code=(await ask(f,11,"/invite")).match(/ref_[a-f0-9]{32}/u)[0];
 await ask(f,11,"/start "+code);
 await ask(f,12,"/start "+code);
 assert.match(await ask(f,11,"/bonuses"),/Итого · \+0/);
 await reserveChat(f.env.DB,12,f.time);
 await ask(f,12,"/start "+code);
 for(const id of [11,12])assert.match(await ask(f,id,"/bonuses"),/Итого · \+5/);
});
test("economy local activity tracks distinct UTC days and returns without text",async t=>{
 const f=fixture(t);
 for(const offset of [0,0,2,7])assert.equal(await reserveChat(f.env.DB,11,f.time+offset*day),true);
 const s=await ask(f,11,"/activity",f.time+7*day);
 assert.match(s,/Активных дней · 3/);
 assert.match(s,/учёта · 4/);
 assert.match(s,/2 дня · да/);
 assert.match(s,/7 дней · да/);
 assert.doesNotMatch(await ask(f,12,"/activity"),/учёта · 4/);
});