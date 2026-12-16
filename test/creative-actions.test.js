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
import {deliverAgents} from "../src/agents.js";
import {draftKind} from "../src/brief-actions.js";
test("voice studio uses explicit reply, preserves file and refuses unrelated chats",async t=>{
  const f=fixture(t),jobs=mediaJobs(f.env.DB);
  const old={chat:{id:11},voice:{file_id:"sample",duration:20}};
  const m=f.message(11,"Сделай из этого пост",{reply_to_message:old});
  const result=mediaUpdate({message:m},["11"]);
  assert.equal(result.kind,"voice");
  await jobs.enqueue(result.message,result.kind,f.time);
  const payload=JSON.parse((await jobs.claim(11,m.message_id,f.time)).payload);
  assert.equal(payload.voice.file_id,"sample");
  assert.equal(draftKind(payload.caption),"пост");
  old.chat.id=12;
  assert.equal(mediaUpdate({message:m},["11"]),null);
  assert.equal(draftKind("Сделай план съёмки"),"план съемки");
});
test("studio preserves numbers in supplier drafts",async t=>{
  const f=fixture(t);
  f.env.AI={run:async()=>({response:"Закажите 500 мешков"})};
  const r=await f.sendMessage(11,"Письмо поставщику",{reply_to_message:{chat:{id:11},text:"Уточнить стоимость 4 мешков"}});
  assert.match(r.at(-1).body.text,/4 мешков/);
  assert.doesNotMatch(r.at(-1).body.text,/500/);
});
test("group only extracts selected quote, respects topic, does not call AI",async t=>{
  const f=fixture(t),out=[];
  const message=f.message(11,"@robotcyb_bot Кто что делает?",{chat:{id:-42,type:"supergroup"},is_topic_message:true,message_thread_id:7,
    entities:[{type:"mention",offset:0,length:"@robotcyb_bot".length}],
    quote:{text:"Решили заказать корм; Иван привезёт завтра; Цену не согласовали."},
    reply_to_message:{text:"Лишний текст"}});
  await handleUpdate({message},f.env,async(_,b)=>out.push(b),f.time);
  assert.equal(out[0].message_thread_id,7);
  assert.match(out[0].text,/Иван привезёт завтра/);
  assert.match(out[0].text,/Открытые вопросы\n• Цену/);
  assert.doesNotMatch(out[0].text,/Лишний/);
});
test("late promise alerts immediately, drafts later once and never contacts the supplier",async t=>{
  const f=fixture(t),send=async text=>(await f.sendMessage(11,text)).at(-1).body;
  await send("Автоконтроль в 11:00");
  const pending=await send("/watch сегодня в 10:02 пришлю цену на комбикорм");
  await f.click(11,pending.reply_markup.inline_keyboard.flat().find(b=>/контроль/.test(b.text)).callback_data);
  assert.match((await send("Готовь черновик через два дня после срока")).text,/через 2 сут/);
  const calls=[];
  for(let i=0;i<4;i++)await deliverAgents(f.env.DB,f.time+3600000+i*86400000,async(_,b)=>calls.push(b),["11"]);
  assert.deepEqual(calls.map(b=>b.chat_id),[11,11]);
  assert.match(calls[0].text,/комбикорм/);
  assert.doesNotMatch(calls[0].text,/Черновик/);
  assert.match(calls[1].text,/Когда получится/);
});
