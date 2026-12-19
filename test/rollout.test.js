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
test("PRO preference can be changed and erased, with no charge",async t=>{
  const f=fixture(t);
  const card=(await f.sendMessage(11,"/pro")).at(-1).body;
  assert.match(card.text,/Платежи отключены/);
  const store=personalityStore(f.env.DB);
  for(const key of ["media","agents"]){
    await f.click(11,"hub:vote:"+key);
    assert.equal((await store.read(11)).proChoice,key);
    assert.equal((await store.read(12)).proChoice,undefined);
  }
  await f.click(11,"hub:no");
  assert.equal((await store.read(11)).proChoice,undefined);
  assert.equal((await store.read(11)).proInterest,0);
});
test("concurrent invites issue one stable link without disclosing owner",async t=>{
  const f=fixture(t),{hub}=await import("../src/growth.js");
  const links=await Promise.all([1,2,3].map(()=>hub("invite",f.env.DB,11,async s=>s.split("\n")[0],f.time,"ru")));
  assert.equal(new Set(links).size,1);
  assert.match(links[0],/^https:\/\/t\.me\/robotcyb_bot\?start=ref_[a-f0-9]{32}$/);
});
test("agent preview leaves delivery schedule and seen set untouched",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Минимум 10 кг овес");
  await f.sendMessage(11,"Автоконтроль в 11:00");
  const panel=(await f.sendMessage(11,"/rules")).at(-1).body;
  const choose=re=>panel.reply_markup.inline_keyboard.flat().find(b=>re.test(b.text)).callback_data;
  await f.click(11,choose(/Дефицит/));
  const read=()=>f.sqlite.prepare("SELECT content,due_at FROM everyday_items WHERE message_id=-1 AND owner_id=11").get();
  const before=read();
  const preview=(await f.click(11,choose(/пример/))).at(-1).body;
  assert.match(preview.text,/Черновик/);
  assert.deepEqual(read(),before);
  assert.doesNotMatch((await f.click(12,"auto:preview")).at(-1).body.text,/овес/);
});
for(const limited of [false,true])test("real scheduler drains bounded waves, limited="+limited,async t=>{
  const f=fixture(t),sent=[];
  f.env.PUBLIC_PRIVATE_ACCESS="true";
  const insert=f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES (?,?,1,'reminder','Напоминание','проверка','saved',?,?)");
  for(let i=1;i<=45;i++)insert.run(String(i),i,f.time-2000,f.time-1000);
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const chat_id=JSON.parse(opts.body).chat_id;
    sent.push(chat_id);
    return limited ? Response.json({ok:false,error_code:429,parameters:{retry_after:180}},{status:429})
      : Response.json({ok:true,result:{message_id:sent.length,chat:{id:chat_id}}});
  });
  let pending;
  worker.scheduled({cron:"* * * * *",scheduledTime:f.time},f.env,{waitUntil(task){pending=task;}});
  await pending;
  assert.equal(sent.length,limited?20:40);
  assert.equal(new Set(sent).size,sent.length);
});
