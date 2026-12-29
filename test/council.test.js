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


import {expireCouncils} from "../src/council.js";
function panel(t){
 const f=fixture(t),posts=[],chat={id:-700,type:"supergroup"};
 const api=async(method,b)=>{
   if(method==="getChatAdministrators")return [{user:{id:11},status:"administrator"}];
   if(method==="sendMessage"){posts.push(b);return {message_id:posts.length};}
 };
 const bot=id=>({is_bot:true,id,username:"peer"+id+"_bot"});
 const send=(text,extra={},now=f.time)=>handleUpdate({message:f.message(11,text,{chat,...extra})},f.env,api,now);
 const add=id=>send("/council добавить",{reply_to_message:{chat,from:bot(id)}});
 const answer=(id,n,text,extra={})=>send(text,{from:bot(id),reply_to_message:{from:{is_bot:true,username:"robotcyb_bot"},text:posts[n-1].text,message_id:n},...extra});
 const expire=()=>expireCouncils(f.env.DB,f.time+300000,api,["11"]);
 return {...f,posts,send,add,answer,expire};
}
test("council checks admin, bot identity, topic and duplicate replies",async t=>{
 const f=panel(t);
 await f.send("/council добавить",{from:{id:12}});
 assert.match(f.posts[0].text,/администратор/);
 await f.add(41);await f.add(42);
 await f.send("/council вопрос Как выбрать насос?");
 assert.match(f.posts[3].text,/^\/ask@peer41_bot/);
 await f.answer(43,4,"Чужой");
 await f.answer(41,5,"Другой вопрос");
 await f.answer(41,4,"Другая ветка",{is_topic_message:true,message_thread_id:7});
 await Promise.all([f.answer(41,4,"Напор"),f.answer(42,5,"Расход")]);
 assert.equal(f.posts.length,6);
 assert.match(f.posts[5].text,/Напор/);
 assert.match(f.posts[5].text,/Расход/);
 await f.answer(41,4,"Дубль");
 await f.expire();
 assert.equal(f.posts.length,6);
 await f.send("/council вопрос Как выбрать насос?");
 assert.match(f.posts.at(-1).text,/15 минут/);
});
test("council partial timeout once, clears temporary answers",async t=>{
 const f=panel(t);
 await f.add(41);await f.add(42);
 await f.send("/council вопрос Какая идея лучше?");
 await f.answer(41,3,"Вариант X");
 await Promise.all([f.expire(),f.expire()]);
 assert.equal(f.posts.length,5);
 assert.match(f.posts.at(-1).text,/1 из 2/);
 assert.doesNotMatch(f.sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-9").get().content,/Вариант X|Какая идея/);
 await f.send("/council очистить");
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM everyday_items WHERE message_id=-9").get().n,0);
});
test("council AI receives only round data, stop and bot commands are inert",async t=>{
 const f=panel(t);
 await f.add(41);await f.add(42);
 await f.send("/council вопрос Какая идея лучше?");
 await f.answer(41,3,"/council очистить");
 let input;
 f.env.AI={run:async(_,payload)=>{input=payload;return {response:"Оба предлагают начать с короткой проверки."}}};
 await f.answer(41,3,"Пилот");await f.answer(42,4,"Проверка");
 assert.match(f.posts.at(-1).text,/Итог ИИ/);
 assert.deepEqual(Object.keys(JSON.parse(input.messages[1].content)),["question","opinions"]);
 await f.send("/council вопрос Следующий вопрос?",{},f.time+901000);
 await f.send("/council стоп",{},f.time+902000);
 await f.answer(41,6,"Поздно");
 assert.match(f.posts.at(-1).text,/остановлено/);
});test("react once only to an accepted peer answer",async t=>{
 const f=panel(t),ids=[];
 f.env.queueReaction=m=>ids.push(m.from.id);
 await f.add(41);
 await f.send("/council вопрос Как проверить идею?");
 await f.answer(42,2,"Готово!");
 await f.answer(41,2,"Готово!");
 await f.answer(41,2,"Готово!");
 assert.deepEqual(ids,[41]);
});

import {scoutTick} from "../src/scout.js";
test("Scout only replies once to coordinator in designated topic",async t=>{
 const f=fixture(t),sent=[],reactions=[];
 const m={chat:{username:"robotcyb",type:"supergroup",id:-700},from:{is_bot:true,id:41},message_id:7,date:f.time/1000,is_topic_message:true,message_thread_id:2670,text:"/ask@robotcyb_scout_bot Как проверить идею?"};
 f.env.TELEGRAM_BOT_TOKEN="41:test";
 f.env.AI={run:async()=>({response:"Сравнить десять примеров."})};
 const api=async(method,b)=>{
   if(method==="getMe")return {username:"robotcyb_scout_bot"};
   if(method==="getUpdates")return [{...m,from:{id:42,is_bot:true}},{...m,message_thread_id:1},m].map((message,i)=>({message,update_id:i+1}));
   if(method==="getChat")return {id:b.chat_id};
   if(method==="setMessageReaction"){reactions.push(b.reaction[0].emoji);return}
   sent.push(b);
 };
 const tick=()=>scoutTick(f.env,api,[],f.time);
 await Promise.all([tick(),tick()]);
 assert.deepEqual(reactions,["🤔"]);
 assert.equal(sent.length,1);
 assert.equal(sent[0].reply_parameters.message_id,7);
 assert.match(sent[0].text,/Сравнить/);
});
test("Scout health records only stage and numeric Telegram code",async t=>{
 const f=fixture(t);
 await assert.rejects(scoutTick(f.env,async()=>{throw Object.assign(Error("private"),{telegramCode:401})},[],f.time));
 const row=await f.env.DB.prepare("SELECT content FROM everyday_items WHERE id='scout-health-v1'").bind().first();
 assert.equal(row.content,"getMe-401");
});
test("Scout verifies its own group access when polling is empty",async t=>{
 const f=fixture(t);
 await scoutTick(f.env,async(method,b)=>{
   if(method==="getMe")return {id:123,username:"robotcyb_scout_bot"};
   if(method==="getUpdates")return [];
   assert.equal(method,"getChatMember");
   assert.deepEqual(b,{chat_id:"@robotcyb",user_id:123});
   return {status:"restricted",can_send_messages:false};
 },[],f.time);
 const row=await f.env.DB.prepare("SELECT content FROM everyday_items WHERE id=?").bind("scout-health-v1").first();
 assert.equal(row.content,"idle-restricted-muted");
});
