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


function space(t){
 const f=fixture(t),posts=[];
 const api=async(method,b)=>{
   if(method==="getChatAdministrators")return [{user:{id:11},status:"creator"}];
   if(method==="sendMessage")posts.push(b);
 };
 async function send(arg,id=11,extra={}){
   const n=posts.length;
   await handleUpdate({message:f.message(id,"/team@robotcyb_bot "+arg,{chat:{id:-41,type:"supergroup"},is_topic_message:true,message_thread_id:17,from:{id,first_name:"Имя"+id},...extra})},f.env,api,f.time);
   return posts[n]?.text||"";
 }
 return {...f,send,posts};
}
test("team board pilot, administrator, group and topic isolation",async t=>{
 const f=space(t);
 assert.match(await f.send("создать Дом",12),/администратор/);
 assert.match(await f.send("создать Дом"),/создана/);
 await f.send("покупка Яблоки",12);
 assert.match(await f.send("покупки"),/Яблоки/);
 assert.equal(await f.send("покупки",13),"");
 assert.equal(await f.send("покупка Копия",11,{forward_origin:{type:"hidden_user"}}),"");
 assert.doesNotMatch(await f.send("дела",11,{message_thread_id:18}),/Яблоки/);
 assert.doesNotMatch(await f.send("дела",11,{chat:{id:-42,type:"supergroup"}}),/Яблоки/);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM everyday_items WHERE owner_id>0").get().n,0);
});
test("team dates, delegation and archive",async t=>{
 const f=space(t);
 await f.send("создать Пасека");
 await f.send("задача Рамки");
 await f.send("решение Доставка в пятницу");
 assert.match(await f.send("найти достав"),/пятницу/);
 assert.match(await f.send("назначить 1",11,{reply_to_message:{chat:{id:-41},is_topic_message:true,message_thread_id:17,from:{id:12,first_name:"Иван"}}}),/Иван/);
 assert.match(await f.send("мои",12),/Рамки/);
 assert.match(await f.send("срок 1 31.02.2027 10:00",12),/будущий/);
 await f.send("срок 1 завтра 12-40",12);
 assert.match(await f.send("календарь"),/2026-12-12 12:40/);
 await f.send("готово 1",12);
 assert.doesNotMatch(await f.send("календарь"),/Рамки/);
 assert.match(await f.send("архив"),/Рамки/);
 assert.match(await f.send("очистить Пасека",12),/администратор/);
 assert.match(await f.send("очистить Пасека"),/удалена/);
});
test("team duplicate delivery, concurrent claims and owner permissions",async t=>{
 const f=space(t);
 await f.send("создать Команда");
 await f.send("задача Насос",11,{message_id:500});
 await f.send("задача Насос",11,{message_id:500});
 assert.equal((await f.send("дела")).match(/Насос/g).length,1);
 assert.match(await f.send("готово 1",12),/исполнитель/);
 await Promise.all([f.send("взять 1",11),f.send("взять 1",12)]);
 const board=await f.send("дела");
 assert.equal(board.match(/Имя\d+/g).length,1);
 assert.match(await f.send("удалить 1",12),/автор/);
});