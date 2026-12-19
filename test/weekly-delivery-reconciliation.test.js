import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deliverWeekly, personalityStore, weeklyStatus } from "../src/personality.js";
import worker from "../src/worker.js";

const sunday = Date.UTC(2026, 11, 20, 9);
const zone = "Asia/Vladivostok";
const owner = 42;

async function fixture(t, history = true) {
  const temp = mkdtempSync(join(tmpdir(), "robotcyb-weekly-test-"));
  const file = join(temp, "weekly.sqlite");
  let sql;
  const env = {
    PILOT_USER_IDS: String(owner),
    TELEGRAM_BOT_TOKEN: "mock-token",
    TELEGRAM_WEBHOOK_SECRET: "mock-secret",
    AI: {run: async () => ({response: "Вымышленная тестовая история."})},
    DB: {prepare(query) { return {bind(...args) {
      const prepared = sql.prepare(query);
      return {
        all: async () => ({results: prepared.all(...args)}),
        first: async () => prepared.get(...args),
        run: async () => ({meta: prepared.run(...args)}),
      };
    }}; }, async batch(seq) { return Promise.all(seq.map(p=>p.run())); }},
  };
  const open = () => { sql?.close(); sql = new DatabaseSync(file); };
  open();
  t.after(() => {sql.close(); rmSync(temp, {recursive:true, force:true});});
  for (const name of ["0001_cases","0002_deletion_requests","0003_dialogs","0004_everyday","0005_media_jobs","0006_reminder_settings","0007_subscriptions","0008_social_news_attempts","0009_weekly_delivery_attempts"]) {
    sql.exec(readFileSync(new URL("../migrations/"+name+".sql", import.meta.url), "utf8"));
  }
  const store = personalityStore(env.DB);
  await store.set(owner,"weekly",1,sunday-120_000);
  if (history) await store.remember(owner,1,"Synthetic only",sunday-60_000);
  return {env, store, reopen:open,
    query: (query,...args) => sql.prepare(query).get(...args),
    execute: (query,...args) => sql.prepare(query).run(...args),
    tick: (api, offset = 0) => deliverWeekly(env,sunday+offset*60_000,api,[String(owner)],zone),
    status: () => weeklyStatus(env.DB,owner,sunday+31*60_000,zone,t=>t),
  };
}

test("weekly positive ID lasts across restart and accounts erase their receipts", async t => {
  const f = await fixture(t);
  let sends = 0;
  const api = async () => {sends++; return {message_id:71, date:sunday/1000+3};};
  await f.tick(api,-1);
  assert.equal(sends,0);
  await Promise.all([f.tick(api),f.tick(api)]);
  f.reopen();
  await f.tick(api,20);
  assert.equal(sends,1);
  assert.equal(f.query("SELECT telegram_message_id AS n FROM weekly_delivery_attempts").n,71);
  assert.match(await f.status(), /Telegram принял выпуск/u);
  f.execute("DELETE FROM everyday_items WHERE owner_id=? AND message_id=0",owner);
  assert.equal(f.query("SELECT count(*) AS n FROM weekly_delivery_attempts").n,0);
});

for (const [label, api] of [
  ["missing Telegram ID", async () => ({date:sunday/1000})],
  ["accepted but response lost", async () => {throw Error("transport timeout after acceptance");}],
]) {
  test("weekly " + label + " is unknown and never retried", async t => {
    const f = await fixture(t);
    let sends = 0;
    const wrapped = async () => {sends++; return api();};
    await f.tick(wrapped);
    f.reopen();
    await f.tick(wrapped,20);
    assert.equal(sends,1);
    assert.equal(f.query("SELECT state FROM weekly_delivery_attempts").state,"unknown");
    assert.equal((await f.store.read(owner)).weeklyAccepted,undefined);
    assert.match(await f.status(),/не подтверждён/u);
    assert.doesNotMatch(await f.status(),/Telegram принял выпуск/u);
  });
}

test("weekly receipt database failure leaves durable started and no retry", async t => {
  const f = await fixture(t);
  f.execute("CREATE TRIGGER fail_weekly_receipt BEFORE UPDATE ON weekly_delivery_attempts BEGIN SELECT RAISE(FAIL,'disk fault'); END");
  let sends = 0;
  const api = async () => {sends++; return {message_id:93};};
  await f.tick(api);
  f.reopen();
  await f.tick(api,20);
  assert.equal(sends,1);
  assert.equal(f.query("SELECT state FROM weekly_delivery_attempts").state,"started");
  assert.match(await f.status(),/не подтверждён/u);
});

test("weekly changes to consent during AI cannot reserve or send", async t => {
  const f = await fixture(t);
  f.env.AI.run = async () => {
    await f.store.set(owner,"weekly",0,sunday+1000);
    await f.store.set(owner,"weekly",1,sunday+2000);
    return {response:"Старая история"};
  };
  let sends = 0;
  await f.tick(async () => {sends++;});
  assert.equal(sends,0);
  assert.equal(f.query("SELECT count(*) AS n FROM weekly_delivery_attempts").n,0);
});

test("weekly scheduled Telegram wrapper preserves live response ID (mock transport)", async t => {
  const f = await fixture(t);
  t.mock.method(globalThis,"fetch",async (url, opts) => {
    assert.match(String(url),/^https:\/\/api\.telegram\.org\/botmock-token\/sendMessage$/u);
    assert.match(JSON.parse(opts.body).text,/вымышленная развилка/u);
    return Response.json({ok:true,result:{message_id:537,date:sunday/1000+1}});
  });
  let work;
  worker.scheduled({cron:"* * * * *",scheduledTime:sunday},f.env,{waitUntil(p){work=p;}});
  await work;
  assert.equal(f.query("SELECT telegram_message_id AS n FROM weekly_delivery_attempts").n,537);
  assert.match(await f.status(),/Telegram принял выпуск/u);
});

test("weekly keeps a structured 429 retry cutoff even if its profile lease is lost", async t => {
  const f = await fixture(t);
  let sends = 0;
  const api = async () => {
    if (++sends === 1) throw Object.assign(Error("rate-limited"), {telegramCode:429,retryAfter:1800});
    return {message_id:74,date:(sunday+1_800_000)/1000};
  };
  await f.tick(api);
  f.reopen();
  f.execute("UPDATE everyday_items SET lease_until=NULL WHERE owner_id=? AND message_id=0",owner);
  await f.tick(api,10);
  assert.equal(sends,1);
  assert.equal(f.query("SELECT retry_at FROM weekly_delivery_attempts").retry_at,sunday+1_800_000);
  f.execute("UPDATE everyday_items SET lease_until=NULL WHERE owner_id=? AND message_id=0",owner);
  await f.tick(api,30);
  assert.equal(sends,2);
  assert.equal(f.query("SELECT telegram_message_id AS n FROM weekly_delivery_attempts").n,74);
});
