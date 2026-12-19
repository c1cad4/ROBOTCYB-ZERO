import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const originalTimer = globalThis.setTimeout;
globalThis.setTimeout = (...args) => originalTimer(...args).unref();
const {default:worker} = await import("../pilot/delivery/bundle.js");
const key="a".repeat(64), groupId=-55, ownerId=11, token="12345:fixture_no_network";
let groupSend=0, reminderSend=0, fault=null;
function setup(){
  const s=new DatabaseSync(":memory:");
  for(const name of ["migrations/0004_everyday.sql","migrations/0006_reminder_settings.sql","pilot/delivery/schema.sql"])
    s.exec(readFileSync(name,"utf8"));
  s.prepare("INSERT INTO delivery_pilot_run(id,auth_sha256,group_id,expires_at) VALUES(?,?,?,?)")
    .run("robotcyb-delivery-test-20261220",createHash("sha256").update(key).digest("hex"),groupId,Date.now()+900000);
  return {BOB_PILOT_TOKEN:token,DELIVERY_PILOT_DB:{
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
assert.equal((await rq(env,"/status","GET","f".repeat(64))).status,404);
assert.equal((await rq({...env, DB:env.DELIVERY_PILOT_DB, DELIVERY_PILOT_DB:undefined})).status,404);
assert.equal((await (await rq(env)).json()).state,"ready");
assert.deepEqual([groupSend,reminderSend],[0,0]);
const calls=await Promise.all([rq(env,"/run","POST"),rq(env,"/run","POST")]);
assert.ok((await Promise.all(calls.map(r=>r.json()))).some(value=>value.state==="passed"));
assert.deepEqual([groupSend,reminderSend],[1,1]);
assert.equal((await (await rq(env,"/run","POST")).json()).state,"finished");
assert.equal((await (await rq(env)).json()).reminder,52);
assert.deepEqual([groupSend,reminderSend],[1,1]);
fault="lost";
const other=setup();
assert.equal((await (await rq(other,"/run","POST")).json()).state,"needs_reconciliation");
assert.equal((await (await rq(other,"/run","POST")).json()).news,null);
assert.deepEqual([groupSend,reminderSend],[2,2]);
globalThis.setTimeout = originalTimer;
console.log("Pilot: wrong binding and key blocked, no-send preflight, concurrent request suppressed, both receipts, loss does not retry.");
