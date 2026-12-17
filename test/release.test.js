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

import {reserveChat} from "../src/growth.js";
const day=86400000;
const ask=async(f,id,text,now=f.time)=>(await f.sendMessage(id,text,{},now)).at(-1).body.text;

import {backup} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {everydayStore} from "../src/everyday.js";
import {commitMedia} from "../src/media-jobs.js";
import {chatCompletion} from "../src/chat-provider.js";

for(const size of [100,1000,10000])test("release mixed synthetic users "+size,async t=>{
 const f=fixture(t),db=f.env.DB,items=everydayStore(db),q=mediaJobs(db);
 const now=f.time,latencies=[];
 const seed=f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,1,'reminder','Тест','Насос','saved',?,?)");
 const start=performance.now();
 let claimed=0;
 for(let base=0;base<size;base+=100){
   const users=Array.from({length:100},(_,i)=>1000+base+i);
   seed.run("r"+base,users[0],now,now);
   const work=users.map(async id=>{
      const ts=performance.now();
      assert.equal(await reserveChat(db,id,now),true);
      const profile=await personalityStore(db).read(id);
      assert.equal(profile.usage.total,1);
      latencies.push(performance.now()-ts);
   });
   const scheduling=(async()=>{
     const due=await items.due(now,null);
     assert.equal(due.length,1);
     const locks=await Promise.all([items.claim(due[0].id,now),items.claim(due[0].id,now)]);
     assert.equal(locks.filter(Boolean).length,1);
     claimed++;
   })();
   const queue=q.enqueue(f.message(users[0],undefined,{voice:{file_id:"test",duration:1}}),"voice",now);
   await Promise.all([...work,scheduling,queue]);
 }
 const ms=performance.now()-start;
 latencies.sort((a,b)=>a-b);
 assert.equal(claimed,size/100);
 assert.equal((await q.pressure(now)).active,size/100);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE message_id=0").get().n,size);
 console.info("release_bench",JSON.stringify({size,window:100,ms:Math.round(ms),p95_ms:Math.ceil(latencies[Math.ceil(size*.95)-1]),claimed}));
});
test("release restores isolated snapshot and verifies integrity",async t=>{
 const f=fixture(t),db=f.env.DB,folder=mkdtempSync(join(tmpdir(),"robotcyb-ci-"));
 const file=join(folder,"snapshot.sqlite");
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const p=personalityStore(db);
 await p.set(11,"style","friend",f.time);
 await p.set(12,"style","sage",f.time);
 const q=mediaJobs(db);
 const m=f.message(11,undefined,{voice:{file_id:"fixture",duration:2}});
 await q.enqueue(m,"voice",f.time);
 await backup(f.sqlite,file);
 f.sqlite.exec("DELETE FROM everyday_items; DELETE FROM media_jobs");
 const restored=new DatabaseSync(file,{readOnly:true});
 try{
   assert.equal(restored.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
   assert.equal(restored.prepare("PRAGMA foreign_key_check").all().length,0);
   const rows=restored.prepare("SELECT owner_id,json_extract(content,'$.style') AS style FROM everyday_items ORDER BY owner_id").all();
   assert.deepEqual(rows.map(r=>[r.owner_id,r.style]),[[11,"friend"],[12,"sage"]]);
   assert.equal(restored.prepare("SELECT count(*) n FROM media_jobs WHERE owner_id=11 AND state='pending'").get().n,1);
 }finally{restored.close();}
});
test("release transient media commit failure retries only database write",async t=>{
 const f=fixture(t),q=mediaJobs(f.env.DB),m=f.message(11,undefined,{voice:{file_id:"fixture"}});
 await q.enqueue(m,"voice",f.time);
 const job=await q.claim(11,m.message_id,f.time);
 let calls=0;
 await commitMedia({finish:async(...args)=>{if(++calls===1)throw Error("temporary");return q.finish(...args)}},job,"done");
 assert.equal(calls,2);
 assert.equal(await q.claim(11,m.message_id,f.time+600000),undefined);
 assert.equal((await q.exportAll(11))[0].state,"done");
});
test("release model breaker isolates temporary outages and respects 429",async()=>{
 let primary=0,secondary=0;
 const ai={run:async name=>{if(name.includes("3.1")){primary++;throw {status:503}}secondary++;return {response:"ok"}}};
 for(let i=0;i<4;i++)assert.equal((await chatCompletion(ai,{})).response,"ok");
 assert.deepEqual([primary,secondary],[3,4]);
 let attempts=0;
 await assert.rejects(chatCompletion({run:async()=>{attempts++;throw {statusCode:429}}},{}));
 assert.equal(attempts,1);
});