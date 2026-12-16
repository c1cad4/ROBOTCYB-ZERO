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
test("saved decisions and open work are isolated and actionable",async t=>{
 const f=fixture(t);
 const draft=(await f.sendMessage(11,"Проект Пасека: Решили купить рамки; нужно позвонить Ивану")).at(-1).body;
 const save=draft.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith("sec:save:"));
 await f.click(11,save.callback_data);
 const query="Что мы решили по проекту Пасека?";
 const result=(await f.sendMessage(11,query)).at(-1).body;
 assert.match(result.text,/купить рамки/);
 assert.doesNotMatch(result.text,/Ивану/);
 assert.match(result.reply_markup.inline_keyboard[0][0].callback_data,/^sec:open:/);
 assert.doesNotMatch((await f.sendMessage(12,query)).at(-1).body.text,/купить рамки/);
 const reply={reply_to_message:{...result,from:{is_bot:true},chat:{id:11,type:"private"}}};
 assert.match((await f.sendMessage(11,"А что осталось?",reply)).at(-1).body.text,/Ивану/);
 reply.reply_to_message.chat.id=12;
 assert.doesNotMatch((await f.sendMessage(12,"А что осталось?",reply)).at(-1).body.text,/Ивану/);
 const open=(await f.sendMessage(11,"Что осталось по проекту Пасека")).at(-1).body.text;
 assert.match(open,/Ивану/);
 assert.doesNotMatch(open,/рамки/);
 await personalityStore(f.env.DB).set(11,"memoryPaused",1,f.time);
 assert.match((await f.sendMessage(11,query)).at(-1).body.text,/на паузе/);
});
test("table highlights missing cells without changing source",async()=>{
 let file;
 await sendTable('[["Корм","Цена"],["Овёс","?"],["","42"]]',11,(_,body)=>file=body,assert.fail);
 assert.match(file.caption,/B2, A3/);
 assert.match(await file.document.text(),/Овёс/);
});
test("100 queued files, overflow, repeated claims and chat in parallel",async t=>{
 const f=fixture(t),q=mediaJobs(f.env.DB);
 const messages=Array.from({length:120},(_,i)=>f.message(100+i%40,undefined,{voice:{file_id:"v"+i,duration:2}}));
 const [states,chat]=await Promise.all([Promise.all(messages.map(m=>q.enqueue(m,"voice",f.time))),f.sendMessage(11,"Говори как друг")]);
 assert.match(chat.at(-1).body.text,/Друг/);
 assert.equal(states.filter(x=>x==="queued").length,100);
 assert.equal(states.filter(x=>x==="busy").length,20);
 assert.equal(await q.enqueue(messages[0],"voice",f.time),"duplicate");
 const ready=await q.ready(f.time);
 assert.equal(new Set(ready.map(r=>r.owner_id)).size,4);
 const claims=await Promise.all(Array.from({length:16},()=>q.claim(ready[0].owner_id,ready[0].message_id,f.time)));
 assert.equal(claims.filter(Boolean).length,1);
});
test("reader keeps text on device, overdue filter and retry timing",async t=>{
 const f=fixture(t);
 const link=(await f.sendMessage(11,"Читай вслух")).at(-1).body.text.split("\n").at(-1);
 const response=await worker.fetch(new Request(link),f.env);
 assert.equal(response.status,200);
 assert.match(response.headers.get("content-security-policy"),/connect-src 'none'/);
 const html=await response.text();
 assert.match(html,/localService/);
 assert.doesNotMatch(html,/localStorage|fetch\(/);
 assert.match((await f.sendMessage(11,"Кто задерживает ответ?")).at(-1).body.text,/Просроченных ожиданий нет/);
 const q=mediaJobs(f.env.DB),m=f.message(11,undefined,{voice:{file_id:"v",duration:3}});
 await q.enqueue(m,"voice",f.time);
 const item=await q.claim(11,m.message_id,f.time);
 await q.retry(item,f.time,180);
 assert.equal((await q.ready(f.time+179999)).length,0);
 assert.equal((await q.ready(f.time+180000))[0].ready_at,f.time+180000);
});