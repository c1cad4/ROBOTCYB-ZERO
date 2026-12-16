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
import {mediaUpdate} from "../src/media-jobs.js";
test("forecast reply re-reads current private stock and clarifies multiple items",async t=>{
  const f=fixture(t);
  const send=async(q,d=0,extras={})=>(await f.sendMessage(11,q,extras,f.time+d*86400000)).at(-1).body.text;
  await send("Приход 10 кг комбикорм",-4);
  for(const d of [-2,-1,0])await send("Списать 2 кг комбикорм",d);
  const text=await send("Корма хватит до завтра?");
  const prior={from:{is_bot:true},chat:{id:11},text};
  const reply=()=>send("А до воскресенья?",0,{reply_to_message:prior});
  assert.match(await reply(),/впритык/);
  await send("Приход 4 кг комбикорм");
  assert.match(await reply(),/Останется около 4 кг/);
  prior.text+="\nовес · кг — 15";
  assert.match(await reply(),/Уточни товар/);
  prior.text=text;
  await f.click(11,"personal:pause");
  assert.match(await reply(),/на паузе/);
});
test("image document survives the media queue only for a same-chat comparison",async t=>{
  const f=fixture(t),jobs=mediaJobs(f.env.DB);
  const prior={document:{file_id:"first",mime_type:"image/png"},chat:{id:11}};
  for(const chat of [11,12]){
    prior.chat.id=chat;
    const message=f.message(11,undefined,{reply_to_message:prior,photo:[{file_id:"second"}],caption:"Сравни фото"});
    await jobs.enqueue(message,"document",f.time);
    const job=await jobs.claim(11,message.message_id,f.time);
    const payload=JSON.parse(job.payload);
    assert.equal(payload.reply_to_message.document?.file_id,chat===11?"first":undefined);
    await jobs.finish(job,"done");
    const q=mediaUpdate({message:f.message(11,"Кто это?",{reply_to_message:prior})},["11"]);
    assert.equal(q?.message.document?.file_id,chat===11?"first":undefined);
  }
});
test("voice queue preserves only forecast labels from the same chat",async t=>{
  const f=fixture(t),jobs=mediaJobs(f.env.DB);
  const m=f.message(11,undefined,{voice:{file_id:"v"},reply_to_message:{chat:{id:11},from:{is_bot:true},text:"Прогноз запасов · Asia/Vladivostok\nкорм · кг — 1\nлишнее"}});
  await jobs.enqueue(m,"voice",f.time);
  const job=await jobs.claim(11,m.message_id,f.time);
  assert.match(job.payload,/корм/);
  assert.doesNotMatch(job.payload,/лишнее/);
});
test("agent controls are idempotent and do not silently enable delivery",async t=>{
  const f=fixture(t),send=async text=>(await f.sendMessage(11,text)).at(-1).body.text;
  const cfg=()=>JSON.parse(f.sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-1 AND owner_id=11").get()?.content??"null");
  await send("Включи заявки при нехватке");
  assert.equal(cfg(),null);
  await send("Автоконтроль в 11:00");
  for(let i=0;i<2;i++)await send("Циб, включи заявки при нехватке");
  assert.equal(cfg().rules.stock,true);
  await send("Поставь агентов на паузу");
  assert.equal(cfg().pausedUntil,f.time+86400000);
  await send("Возобнови автоконтроль");
  assert.equal(cfg().pausedUntil,undefined);
  await send("Отключи заявки при нехватке");
  assert.equal(cfg().rules.stock,false);
  assert.match(await send("Покажи пример сводки"),/Предпросмотр/);
});

test("real Telegram photo metadata does not turn a generation follow-up into inspection",async t=>{
  const f=fixture(t),jobs=mediaJobs(f.env.DB);
  f.env.AI={run:async model=>model.endsWith("schnell")?{image:"/9j/2Q=="}:{response:"French bulldog on a sofa"}};
  const prior={chat:{id:11},from:{is_bot:true},photo:[{file_id:"dog"}],caption:"🎨 французский бульдог"};
  const m=f.message(11,"Теперь пусть он будет на диване",{reply_to_message:prior});
  await jobs.enqueue(m,"document",f.time);
  const job=await jobs.claim(11,m.message_id,f.time);
  const sent=[];
  await handleUpdate({message:JSON.parse(job.payload)},f.env,async method=>sent.push(method),f.time);
  assert.deepEqual(sent,["sendPhoto"]);
  prior.chat.id=12;
  const other=f.message(11,"Теперь пусть он будет на диване",{reply_to_message:prior});
  await jobs.enqueue(other,"document",f.time);
  assert.doesNotMatch((await jobs.claim(11,other.message_id,f.time)).payload,/dog|бульдог/);
});
