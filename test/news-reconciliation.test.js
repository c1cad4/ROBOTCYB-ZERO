import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deliverSocial, nextSlot, socialCommand } from "../src/social.js";

const migration=name=>readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8");
const ledger="0008_social_news_attempts.sql";
const hour=3600000, start=Date.UTC(2026,11,19,21), morning=start+hour;
const lunch=morning+5*hour, evening=lunch+6*hour;
const chat=-55,user=11,thread=42;
const repo="openai/openai-agents-python";
const title="RobotCYB · Сообщество 1";

function fixture(t,{migrate=true}={}){
  const dir=mkdtempSync(join(tmpdir(),"robotcyb-news-test-"));
  const file=join(dir,"test.db");
  let sqlite=new DatabaseSync(file);
  sqlite.exec(migration("0004_everyday.sql"));
  if(migrate)sqlite.exec(migration(ledger));
  t.after(()=>{sqlite.close();rmSync(dir,{recursive:true,force:true});});
  let release,kind="ok",isAdmin=true,lookups=0,afterFetch;
  const posts=[];
  const api=async(method,body)=>{
    if(method==="getChatAdministrators"){
      lookups++;
      return isAdmin?[{user:{id:user},status:"creator"}]:[];
    }
    assert.equal(method,"sendMessage");
    const isNews=body.text.startsWith("🟢 RobotCYB · ии");
    if(isNews&&kind==="reject")throw Error("Telegram did not accept message");
    posts.push(body);
    if(isNews&&kind==="lost")throw Error("Accepted but Telegram response was lost");
    if(isNews&&kind==="no-id")return {};
    return {message_id:posts.length};
  };
  t.mock.method(globalThis,"fetch",async url=>{
    if(url!=="https://api.github.com/repos/"+repo+"/releases/latest"||!release)return new Response(null,{status:404});
    if(afterFetch)await afterFetch();
    return Response.json(release);
  });
  const DB={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {
    first:async()=>stmt.get(...args),
    all:async()=>({results:stmt.all(...args)}),
    run:async()=>({meta:stmt.run(...args)}),
  };}};}};
  const cmd=(time,text="/social новости ии")=>socialCommand({chat:{id:chat},from:{id:user},
    is_topic_message:true,message_thread_id:thread,text},{DB},api,"robotcyb_bot",time);
  const tick=time=>deliverSocial(DB,time,api,[String(user)],null);
  return {
    api,cmd,tick,
    restart(){sqlite.close();sqlite=new DatabaseSync(file);},
    get sqlite(){return sqlite;},get lookups(){return lookups;},
    news:()=>posts.filter(p=>p.text.startsWith("🟢 RobotCYB · ии")),
    status:id=>sqlite.prepare("SELECT state,telegram_message_id FROM social_news_attempts WHERE chat_id=? AND release_id=?").get(chat,id),
    setRelease(id=101,published=start,extra={}){release={id,tag_name:"v"+id,published_at:new Date(published).toISOString(),
      html_url:"https://github.com/"+repo+"/releases/tag/v"+id,...extra};},
    fault(fault){kind=fault;}, revoke(){isAdmin=false;}, onFetch(fn){afterFetch=fn;},
  };
}

test("Vladivostok schedule and one send across three competing workers",async t=>{
  const f=fixture(t);
  assert.deepEqual([start,morning,lunch,evening].map(at=>nextSlot(at,"новости")),[morning,lunch,evening,morning+24*hour]);
  await f.cmd(start);
  f.setRelease();
  await f.tick(morning-1);
  assert.equal(f.news().length,0);
  await Promise.all([f.tick(morning),f.tick(morning),f.tick(morning)]);
  assert.equal(f.news().length,1);
  assert.equal(f.news()[0].message_thread_id,thread);
  assert.equal(f.status(101).state,"confirmed");
  assert.ok(f.status(101).telegram_message_id>0);
  f.restart();
  await f.tick(lunch);
  await f.tick(evening);
  assert.equal(f.news().length,1);
});

for (const fault of ["lost","no-id","reject"]) test("No blind retry after an unconfirmed send: "+fault,async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  f.fault(fault);
  await f.tick(morning);
  assert.equal(f.status(101).state,"unknown");
  assert.equal(f.status(101).telegram_message_id,null);
  f.restart();
  f.fault("ok");
  await f.tick(lunch);
  assert.equal(f.news().length,fault==="reject"?0:1);
  // A genuinely new release can still be sent.
  f.setRelease(102,lunch);
  await f.tick(evening);
  assert.equal(f.status(102).state,"confirmed");
});

test("If receipt storage fails after send, restart must not resend",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  f.sqlite.exec(`CREATE TRIGGER reject_receipt BEFORE UPDATE ON social_news_attempts
    BEGIN SELECT RAISE(FAIL,'injected receipt write failure'); END`);
  await f.tick(morning);
  assert.equal(f.status(101).state,"started");
  assert.equal(f.news().length,1);
  f.restart();
  f.sqlite.exec("DROP TRIGGER reject_receipt");
  await f.tick(lunch);
  assert.equal(f.news().length,1);
});

test("Changing settings or turning news off and on preserves history",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  await f.tick(morning);
  await f.cmd(morning+hour);
  await f.tick(lunch);
  assert.equal(f.news().length,1);
  await f.cmd(lunch+hour,"/social стоп");
  await f.cmd(lunch+2*hour);
  f.restart();
  await f.tick(evening);
  assert.equal(f.news().length,1);
});

test("Existing successful releases are backfilled during migration",async t=>{
  const f=fixture(t,{migrate:false});
  await f.cmd(start);
  f.sqlite.prepare("UPDATE everyday_items SET content=json_set(content,'$.seen',json('[101]')) WHERE title=?").run(title);
  f.sqlite.exec(migration(ledger));
  f.sqlite.exec(migration(ledger));
  assert.equal(f.status(101).state,"confirmed");
  f.setRelease();
  await f.cmd(start+1);
  await f.tick(morning);
  assert.equal(f.news().length,0);
});

test("No Telegram send if storage is unavailable or before its migration",async t=>{
  const f=fixture(t,{migrate:false});
  await f.cmd(start);
  f.setRelease();
  await f.tick(morning);
  assert.equal(f.news().length,0);
  f.sqlite.exec(migration(ledger));
  f.sqlite.exec(`CREATE TRIGGER reject_claim BEFORE INSERT ON social_news_attempts
    BEGIN SELECT RAISE(FAIL,'injected reservation write failure'); END`);
  await f.tick(lunch);
  assert.equal(f.news().length,0);
});

test("No send when there is no eligible release or the slot is stale",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease(101,start-80*hour);
  await f.tick(morning);
  f.setRelease(102,start,{prerelease:true});
  await f.tick(lunch);
  f.setRelease();
  await f.tick(evening+15*60000);
  assert.equal(f.news().length,0);
});

test("Revoked access while fetching news prevents sending",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  f.onFetch(()=>f.revoke());
  await f.tick(morning);
  assert.equal(f.news().length,0);
  assert.ok(f.lookups>=3);
  assert.equal(f.status(101),undefined);
});

test("Changing settings while fetching news prevents the old job from sending",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  f.onFetch(()=>f.cmd(morning,"/social стоп"));
  await f.tick(morning);
  assert.equal(f.news().length,0);
  assert.equal(f.status(101),undefined);
});

test("Two unanswered posts pause the schedule",async t=>{
  const f=fixture(t);
  await f.cmd(start);
  f.setRelease();
  await f.tick(morning);
  f.setRelease(102,morning);
  await f.tick(lunch);
  f.setRelease(103,lunch);
  await f.tick(evening);
  assert.equal(f.news().length,2);
  assert.equal(f.sqlite.prepare("SELECT due_at FROM everyday_items WHERE title=?").get(title).due_at,null);
});
