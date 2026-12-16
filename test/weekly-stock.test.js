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
import {deliverAgents} from "../src/agents.js";
const day=86400000;
test("local stock horizon handles speech, inflection, insufficient and stale history",async t=>{
  const f=fixture(t);
  const send=async(q,d=0,id=11)=>(await f.sendMessage(id,q,{},f.time+d*day)).at(-1).body.text;
  await send("Приход 10 кг комбикорм",-4);
  await send("Списать 2 кг комбикорм",-2);
  assert.match(await send("Хватит ли комбикорма до завтра?"),/3 разных дня/);
  await send("Списать 2 кг комбикорм",-1);
  await send("Списать 2 кг комбикорм");
  assert.match(await send("Циб, чё там с кормом нам хватит до пятницы?"),/Докупить 10 кг/);
  assert.match(await send("Корма хватит до завтра?"),/Останется около 2 кг/);
  assert.match(await send("Корма хватит до послезавтра?"),/впритык/);
  assert.match(await send("Корма хватит до завтра?",8),/Нет списаний/);
  assert.match(await send("Корма хватит до завтра?",0,12),/Нет данных/);
  await f.click(11,"personal:pause");
  assert.match(await send("Корма хватит до завтра?"),/паузе/);
});
test("weekly costs: local boundary, explicit opt-in, no other subscriptions, one delivery and cleanup",async t=>{
  const f=fixture(t),monday=f.time+3*day-3600000;
  const send=async(q,at=f.time,id=11)=>(await f.sendMessage(id,q,{},at)).at(-1).body.text;
  await send("Расход 100 корм",f.time-7*day);
  await send("Расход 200 корм",f.time);
  await send("Расход 51 доставка",monday-9*3600000-1);
  await send("Расход 300 лишнее",monday-9*3600000);
  await send("Расход 999 личное",f.time,12);
  await send("Минимум 10 кг корм");
  const calls=[];
  const tick=()=>deliverAgents(f.env.DB,monday,async(_,b)=>calls.push(b),["11","12"]);
  await tick();
  assert.equal(calls.length,0);
  const panel=await send("Каждый понедельник анализируй расходы хозяйства");
  assert.match(panel,/только недельный отчёт/);
  assert.match(panel,/14.12.2026, 09:00/);
  await Promise.all([tick(),tick()]);
  assert.equal(calls.length,1);
  assert.match(calls[0].text,/251 ₽/);
  assert.match(calls[0].text,/Больше на 151/);
  assert.doesNotMatch(calls[0].text,/корм|999|лишнее/);
  assert.match(await send("/agentlog",monday),/отправлено/);
  assert.match(await send("/weekcost",monday),/251 ₽/);
  assert.match(await send("Отключи расходы по понедельникам",monday),/Автоконтроль выключен/);
});
test("weekly costs do not replace a daily agent or follow a forwarded instruction",async t=>{
  const f=fixture(t);
  await f.sendMessage(11,"Каждый понедельник присылай расходы",{forward_origin:{type:"user"}});
  const read=()=>f.sqlite.prepare("SELECT content,due_at FROM everyday_items WHERE message_id=-1 AND owner_id=11").get();
  assert.equal(read(),undefined);
  await f.sendMessage(11,"Автоконтроль в 11:30");
  const before=read();
  await f.sendMessage(11,"Каждый понедельник присылай расходы");
  assert.equal(read().due_at,before.due_at);
  await f.sendMessage(11,"Отключи расходы по понедельникам");
  assert.deepEqual(JSON.parse(read().content).types,JSON.parse(before.content).types);
  assert.equal(JSON.parse(read().content).costs,false);
});

test("Monday purchases and expense toggles stay independent and stale clicks do nothing",async t=>{
  const f=fixture(t);
  const card=(await f.sendMessage(11,"Автоконтроль в 10:30")).at(-1).body;
  const action=(b,r)=>b.reply_markup.inline_keyboard.flat().find(x=>r.test(x.text)).callback_data;
  const read=()=>JSON.parse(f.sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-1 AND owner_id=11").get().content);
  const cost=action(card,/Расходы за неделю/);
  const next=(await f.click(11,cost)).at(-1).body;
  await f.click(11,cost);
  assert.equal(read().costs,true);
  assert.ok(!read().weekly);
  const last=(await f.click(11,action(next,/Закупка по понедельникам/))).at(-1).body;
  assert.equal(read().weekly,true);
  await f.click(11,action(last,/Расходы за неделю/));
  assert.equal(read().costs,false);
  assert.equal(read().weekly,true);
});
