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


import {expireDirectory} from "../src/directory.js";
function setup(t){
 const f=fixture(t),posts=[];
 let username="FarmClub",verified=true;
 const api=async(method,b)=>{
   if(method==="getChatAdministrators")return [{user:{id:11},status:"creator"}];
   if(method==="getChat")return {id:b.chat_id,type:"supergroup",username};
   if(method==="getChatMember")return {status:verified?"member":"left",user:{id:44,is_bot:true,username:"FarmBot"}};
   if(method==="sendMessage")posts.push(b.text);
 };
 const send=async(text,id=-20,extra={})=>{
  const n=posts.length;
  await handleUpdate({message:f.message(11,text,{chat:{id,type:id===11?"private":"supergroup"},...extra})},f.env,api,f.time);
  return posts[n]||"";
 };
 return {...f,send,rename(){username="OtherGroup"},leave(){verified=false}};
}
test("directory consent, verified address and opt-out",async t=>{
 const f=setup(t);
 assert.match(await f.send("/directory опубликовать ферма",-20,{from:{id:12}}),/администратор/);
 assert.match(await f.send("Найди группы ферма",11),/нет подтверждённых/);
 assert.match(await f.send("/directory опубликовать ферма, ии"),/30 дней/);
 assert.match(await f.send("Найди группы пасека",11),/FarmClub/);
 assert.doesNotMatch(await f.send("Найди группы код",11),/FarmClub/);
 f.rename();
 assert.doesNotMatch(await f.send("Найди группы ферма",11),/FarmClub|OtherGroup/);
 await f.send("/directory скрыть");
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE message_id=-10").get().n,0);
});
test("directory agent membership rechecked, non-self referral counted once, expiry",async t=>{
 const f=setup(t);
 await f.send("/directory агент ии",-20,{reply_to_message:{chat:{id:-20},from:{id:44,is_bot:true,username:"FarmBot"}}});
 assert.match(await f.send("Найди агентов ИИ",11),/FarmBot/);
 f.leave();
 assert.doesNotMatch(await f.send("Найди агентов ИИ",11),/FarmBot/);
 const token=(await f.send("/directory статистика")).split("startgroup=")[1];
 assert.ok(token);
 for(const chat of [-20,-21,-21])await f.send("/start@robotcyb_bot "+token,chat);
 assert.match(await f.send("/directory статистика"),/— 1\./);
 await expireDirectory(f.env.DB,f.time+31*86400000);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE message_id IN (-10,-11)").get().n,0);
});