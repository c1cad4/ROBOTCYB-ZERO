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



import {checkWatches} from "../src/watch.js";
import {pageURL} from "../src/radar.js";
import {marketReply} from "../src/market.js";
function setup(t,fetcher){
 const f=fixture(t),out=[];
 const prior=global.fetch;
 global.fetch=fetcher;
 t.after(()=>global.fetch=prior);
 return {...f,out,ask:async(text,extra)=>(await f.sendMessage(11,text,extra)).at(-1).body,
 check:n=>checkWatches(f.env.DB,f.time+3600000*n,async(_,b)=>out.push(b),["11"])};
}
test("radar weather crosses once and rearms",async t=>{
 let temp=-10;
 const f=setup(t,async url=>Response.json(String(url).includes("geocoding")?{results:[{latitude:44,longitude:136,name:"Пластун"}]}:{current:{temperature_2m:temp},current_units:{temperature_2m:"°C"}}));
 assert.match((await f.ask("Следи за температурой Пластун ниже -15")).text,/сейчас -10/);
 temp=-16;await Promise.all([f.check(1),f.check(1)]);
 temp=-19;await f.check(2);
 assert.equal(f.out.length,1);
 temp=-15;await f.check(3);
 temp=-17;await f.check(4);
 assert.equal(f.out.length,2);
});
test("radar page allowlist, note draft and substantive text changes",async t=>{
 for(const s of ["https://robotcyb.ai.example.org/","https://robotcyb.ai/?q=x","https://example.com@robotcyb.ai/","http://robotcyb.ai/"])assert.throws(()=>pageURL(s));
 let js=1,body="Это проверка текста страницы проекта с открытой документацией.";
 const f=setup(t,async()=>new Response("<title>Проект</title><body><script>"+js+"</script>"+body+"</body>"));
 const page=await f.ask("Прочитай страницу https://robotcyb.ai/");
 assert.match(page.text,/проверка текста/);
 const note=await f.ask("/save",{reply_to_message:{chat:{id:11},from:{is_bot:true},text:page.text}});
 assert.match(note.reply_markup.inline_keyboard[0][0].callback_data,/saveitem/);
 assert.match((await f.ask("Следи за страницей https://robotcyb.ai/")).text,/Сравниваю текст/);
 js++;await f.check(1);assert.equal(f.out.length,0);
 body+=" Дополнение.";await f.check(2);await f.check(3);
 assert.equal(f.out.length,1);
});
test("radar public projects and ETH mapping",async t=>{
 const f=setup(t,async url=>Response.json(String(url).includes("api.github.com")?{items:[{full_name:"demo/agent",pushed_at:"2026-12-17"}]}:{ethereum:{usd:3100,usd_24h_change:1}}));
 assert.match((await f.ask("Найди проекты агентов: python")).text,/demo\/agent/);
 assert.match(await marketReply("Покажи ETH за сутки",f.env),/ETH/);
});
test("radar no invented sources when offline",async t=>{
 const f=setup(t,async()=>{throw Error("offline")});
 assert.match((await f.ask("Поиск по источникам: пчёлы")).text,/0 из 3/);
});