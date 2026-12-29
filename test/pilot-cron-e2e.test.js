import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const originalTimer = globalThis.setTimeout;
globalThis.setTimeout = (...args) => originalTimer(...args).unref();
const {default:worker} = await import("../pilot/cron/bundle.js");
const key="a".repeat(64), groupId=-55, ownerId=11, token="12345:fixture_no_network";
let groupSend=0, reminderSend=0, fault=null;
const minute = Date.UTC(2026, 11, 19, 17, 18);
const cron = "18 17 19 12 *";
const realNow = Date.now;
let clock = minute - 60000;
Date.now = () => clock;
function setup(){
  const s=new DatabaseSync(":memory:");
  for(const name of ["migrations/0004_everyday.sql","migrations/0006_reminder_settings.sql","pilot/cron/schema.sql"])
    s.exec(readFileSync(name,"utf8"));
  s.prepare("INSERT INTO delivery_pilot_run(id,auth_sha256,group_id,scheduled_at,cron_spec,expires_at) VALUES(?,?,?,?,?,?)")
    .run("robotcyb-cron-test-20261220",createHash("sha256").update(key).digest("hex"),groupId,minute,cron,minute+180000);
  return {BOB_PILOT_TOKEN:token,CRON_PILOT_DB:{
    prepare(sql){
      const q=s.prepare(sql);
      return {first:async()=>q.get(),bind(...args){const run=()=>({meta:q.run(...args)});return {first:async()=>q.get(...args),
        all:async()=>({results:q.all(...args)}),run,doRun:run}}};
    },
    batch(rows){s.exec("BEGIN");try{const results=rows.map(row=>row.doRun());s.exec("COMMIT");return results;}
      catch(e){s.exec("ROLLBACK");throw e;}},
  }};
}
globalThis.fetch=async (input, config) => {
  const url=String(input), prefix="https://api.telegram.org/bot"+token+"/";
  assert.ok(url.startsWith(prefix));
  assert.equal(config.redirect,"manual");
  assert.ok(config.signal instanceof AbortSignal);
  const body=JSON.parse(config.body),name=url.slice(prefix.length), chatId=body.chat_id;
  const chat=chatId===groupId?{id:groupId,type:"supergroup",title:"robotcyb agent"}:{id:ownerId,type:"private",username:"robot_cyb"};
  const user={id:ownerId,is_bot:false,username:"robot_cyb"};
  if(name==="getMe")return Response.json({ok:true,result:{id:12345,username:"robotcyb_bob_bot",is_bot:true}});
  if(name==="getChat")return Response.json({ok:true,result:chat});
  if(name==="getChatAdministrators")return Response.json({ok:true,result:[{status:"creator",user}]});
  if(name==="getChatMember")return Response.json({ok:true,result:{status:"member",user:{id:12345,is_bot:true}}});
  assert.equal(name,"sendMessage");
  if(chatId===groupId){groupSend++;assert.match(body.text,/ТЕСТ/);}
  else {assert.equal(chatId,ownerId);reminderSend++;assert.match(body.text,/ТЕСТ/);}
  if(fault==="lost"&&chatId===groupId)throw Error("lost after delivery");
  return Response.json({ok:true,result:{message_id:chatId===groupId?51:52,chat}});
};
const rq=(env,path="/status",method="GET",k=key)=>worker.fetch(new Request("https://pilot.invalid"+path,
  {method,headers:{"X-RobotCYB-Test-Key":k}}),env);
const env=setup();
const event={cron,scheduledTime:minute};
assert.equal((await rq(env,"/status","GET","f".repeat(64))).status,404);
assert.equal((await rq(env,"/run","POST")).status,404);
assert.equal((await rq({...env, DB:env.CRON_PILOT_DB, CRON_PILOT_DB:undefined})).status,404);
assert.equal((await (await rq(env)).json()).state,"ready");
await worker.scheduled(event,env);
assert.deepEqual([groupSend,reminderSend],[0,0],"not before the slot");
clock=minute;
await worker.scheduled({...event,cron:"* * * * *"},env);
await worker.scheduled({...event,scheduledTime:minute-60000},env);
assert.deepEqual([groupSend,reminderSend],[0,0],"wrong trigger or minute is closed");
const late=setup();
clock=minute+180000;
await worker.scheduled(event,late);
assert.deepEqual([groupSend,reminderSend],[0,0],"expired slot is closed");
clock=minute;
await Promise.all([worker.scheduled(event,env),worker.scheduled(event,env)]);
const result=await rq(env);
assert.deepEqual(await result.json(),{state:"finished",news:51,reminder:52,never_repeated:true});
await worker.scheduled(event,env);
assert.deepEqual([groupSend,reminderSend],[1,1]);
const seen=await env.CRON_PILOT_DB.prepare("SELECT trigger_seen,trigger_status FROM delivery_pilot_run").first();
assert.deepEqual({...seen},{trigger_seen:minute,trigger_status:"passed"});
fault="lost";
const other=setup();
await worker.scheduled(event,other);
await worker.scheduled(event,other);
const unknown=await other.CRON_PILOT_DB.prepare("SELECT news_receipt,reminder_receipt,trigger_status FROM delivery_pilot_run").first();
assert.deepEqual({...unknown},{news_receipt:null,reminder_receipt:52,trigger_status:"needs_reconciliation"});
assert.deepEqual([groupSend,reminderSend],[2,2],"an ambiguous send is not repeated");
for(const handler of [worker,(await import("../pilot/cron/worker.js")).default]){
  const shifted=setup(),before=[groupSend,reminderSend];
  fault=null;
  clock=minute+32000;
  for(const ms of [-1,32001,NaN,60000]){
    await handler.scheduled({...event,scheduledTime:minute+ms},shifted);
  }
  clock=minute+61000;
  await handler.scheduled({...event,scheduledTime:minute+60000},shifted);
  assert.deepEqual([groupSend,reminderSend],before);
  await Promise.all([32000,32000].map(ms=>handler.scheduled({...event,scheduledTime:minute+ms},shifted)));
  assert.deepEqual([groupSend,reminderSend],before.map(n=>n+1));
  assert.equal((await shifted.CRON_PILOT_DB.prepare("SELECT trigger_status FROM delivery_pilot_run").first()).trigger_status,"passed");
}
console.log("Cron: HTTP cannot send, wrong/early/late slots closed, exact scheduled slot delivers once, unknown never repeats.");

Date.now=realNow;
globalThis.setTimeout=originalTimer;
