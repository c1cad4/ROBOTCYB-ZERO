import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import check from "../pilot/room-check/worker.js";

function setup(t,entry=check){
  const sql=new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  for(const file of ["migrations/0004_everyday.sql","pilot/agent-room/schema.sql"])
    sql.exec(readFileSync(new URL("../"+file,import.meta.url),"utf8"));
  const db={prepare(query){
    const stmt=sql.prepare(query);
    return {first:()=>stmt.get(),bind:(...args)=>({first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})})};
  }};
  const names=["robotcyb_bot","robotcyb_scout_bot","robotcyb_bob_bot"];
  const bots=Object.fromEntries(names.map((n,i)=>[n,i+1]));
  const group={id:-123,type:"group",title:"robotcyb agent"};
  const user=id=>({is_bot:true,id,username:names[id-1]});
  const env={DB:{prepare:()=>({first:()=>null})},AGENT_ROOM_DB:db,
    AGENT_ROOM_CONFIG:JSON.stringify({chat:group.id,owner:11,people:[11,12],bots}),
    AGENT_ROOM_NETWORK:"on",AGENT_ROOM_REACTIONS:"on",PILOT_USER_IDS:"11",TELEGRAM_WEBHOOK_SECRET:"fixture",
    AGENT_ROOM_PREVIEW_KEY:"preview",AGENT_ROOM_PREVIEW_UNTIL:String(Date.now()+60000),
    TELEGRAM_BOT_TOKEN:"1:fake",SCOUT_BOT_TOKEN:"2:fake",BOB_PILOT_TOKEN:"3:fake",
    AI:{run(){assert.fail("No inference allowed")}}};
  const sends=[],reactions=[],options={};
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const [,n,method]=/^https:\/\/api\.telegram\.org\/bot([123]):fake\/(\w+)$/.exec(url);
    if(opts.redirect!==undefined||method==="sendMessage"||method==="setMessageReaction")assert.equal(opts.redirect,"manual");
    const id=Number(n),body=JSON.parse(opts.body);
    if(body.chat_id!=null)assert.equal(body.chat_id,group.id);
    const ok=result=>Response.json({ok:true,result});
    switch(method){
      case "getMe":return ok(user(id));
      case "getChatMember":return ok({user:user(id),status:"member"});
      case "getWebhookInfo":return ok({url:id===1?"https://robotcyb-zero-staging.dmitry-suh.workers.dev/telegram":""});
      case "getChat":return ok(group);
      case "getChatAdministrators":return ok([{status:"creator",user:{id:11,is_bot:false}}]);
      case "sendMessage":
        sends.push({id,...body});
        if(options.fail)throw Error("lost receipt");
        if(options.change)group.username="opened";
        return ok({chat:group,from:user(id),message_id:100+sends.length});
      case "setMessageReaction":
        reactions.push([id,body.message_id,body.reaction[0].emoji]);
        return ok(!options.deny);
      default:assert.fail(method);
    }
  });
  const post=(key="preview",host="abc12345-robotcyb-zero-staging",suffix="",body)=>entry.fetch(
    new Request("https://"+host+".dmitry-suh.workers.dev/__room_check_once"+suffix,
      {method:"POST",body,headers:{"X-Agent-Room-Preview":key}}),env);
  const status=()=>JSON.parse(sql.prepare("SELECT content FROM everyday_items").get().content).status;
  return {post,env,group,sends,reactions,status,options,sql};
}
test("one closed preview claim across concurrent deliveries, three distinct agents and reactions",async t=>{
  const f=setup(t);
  const responses=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await responses.find(r=>r.ok).json(),{messages:3,reactions:3});
  assert.deepEqual(f.sends.map(m=>m.id),[1,2,3]);
  assert.ok(f.sends.every(m=>m.chat_id===-123&&m.disable_notification&&m.protect_content));
  assert.match(f.sends[2].text,/77 яиц/);
  assert.deepEqual(f.reactions,[[2,101,"🤔"],[3,102,"🔥"],[1,103,"🎉"]]);
  assert.equal(f.status(),"confirmed");
});
test("no normal ingress, schedule, arbitrary destination, public chat or expired access",async t=>{
  const f=setup(t);
  assert.equal(check.scheduled,undefined);
  assert.equal((await f.post("bad")).status,404);
  assert.equal((await f.post("preview","robotcyb-zero-staging")).status,404);
  assert.equal((await f.post(undefined,undefined,"?chat=-999")).status,404);
  f.group.username="public";
  assert.equal((await f.post()).status,503);
  delete f.group.username;
  f.env.AGENT_ROOM_PREVIEW_UNTIL="1";
  assert.equal((await f.post()).status,404);
  assert.equal(f.sends.length,0);
});
for(const policy of ["fail","change","deny"])test("closed preview never repeats after "+policy,async t=>{
  const f=setup(t);
  f.options[policy]=true;
  assert.equal((await f.post()).status,502);
  delete f.group.username;
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,policy==="deny"?3:1);
  assert.equal(f.status(),policy==="deny"?"partial":"unknown");
});

test("zero-byte POST streams are empty but a caller payload is rejected",async t=>{
  const f=setup(t);
  assert.equal((await f.post(undefined,undefined,undefined,"x")).status,404);
  assert.equal(f.sends.length,0);
  assert.equal((await f.post(undefined,undefined,undefined,"")).status,200);
  assert.equal(f.sends.length,3);
});

function oldRecord(t){
  const f=setup(t);
  f.sql.exec(`INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at)
    VALUES('closed-room-rc1-20261228',-123,-29,'note','closed-room-rc1-20261228','{"status":"unknown","receipts":[],"reactions":[]}','saved',1)`);
  return f;
}
function legacyRuntime(t){
  const Native=globalThis.Request;
  globalThis.Request=class extends Native {
    constructor(url,init){
      if(init?.redirect==="error")throw new TypeError("Invalid redirect value");
      super(url,init);
    }
  };
  t.after(()=>{globalThis.Request=Native});
}
test("unknown transport on a compatible runtime cannot be reclaimed",async t=>{
  const f=oldRecord(t);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,0);
});
test("legacy runtime pre-network failure can transition only once",async t=>{
  const f=oldRecord(t);
  legacyRuntime(t);
  const runs=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(runs.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.sends.length,3);
});
test("even on old Workers a real ambiguous transport is never retried",async t=>{
  const f=oldRecord(t);
  legacyRuntime(t);
  f.options.fail=true;
  assert.equal((await f.post()).status,502);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,1);
});
test("weekly sources reject redirects on legacy Workers without following them",async t=>{
  const {agentNews}=await import("../src/agent-news.js");
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls.push(init.redirect);
    return Response.redirect("https://example.invalid/",302);
  });
  assert.equal(await agentNews({mode:"дайджест"},Date.UTC(2026,11,27,9)),null);
  assert.deepEqual(calls,["manual","manual","manual"]);
});

import reactionsOnly from "../pilot/room-check/reactions.js";
function seedReview(f,patch={}){
  const payload={transport:2,stage:"reaction",status:"partial",receipts:[101,102,103],reactions:[],...patch};
  const key="closed-room-rc1-20261228";
  f.sql.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,-123,-29,'note',?,?,'saved',?)")
    .run(key,key,JSON.stringify(payload),Date.now());
}
test("reaction-only preview uses existing receipts exactly once and never sends",async t=>{
  const f=setup(t,reactionsOnly);
  assert.equal((await f.post()).status,409);
  seedReview(f);
  const responses=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.sends.length,0);
  assert.deepEqual(f.reactions,[[2,101,"🤔"],[3,102,"🔥"],[1,103,"🎉"]]);
  assert.equal(f.status(),"confirmed");
});
test("disabled reactions and malformed receipts cannot trigger new messages",async t=>{
  const f=setup(t,reactionsOnly);
  seedReview(f,{receipts:[101,101,103]});
  assert.equal((await f.post()).status,409);
  f.sql.exec("DELETE FROM everyday_items");
  seedReview(f);
  f.group.available_reactions=[];
  const response=await f.post();
  assert.deepEqual((await response.json()).review,["disabled","disabled","disabled"]);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length+f.reactions.length,0);
});

import addressed from "../pilot/room-check/addressed.js";
test("directed visibility probes address only the intended peers and cannot invoke models",async t=>{
  const f=setup(t,addressed);
  const r=await f.post();
  assert.equal(r.status,200);
  assert.deepEqual(f.sends.map(x=>x.text.split(" ")[0]),["/probe@robotcyb_scout_bot","/probe@robotcyb_bob_bot","/probe@robotcyb_bot","/probe@robotcyb_guard_bot"]);
  assert.deepEqual(f.reactions,[[2,101,"🤔"],[3,102,"🔥"],[1,103,"🎉"]]);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,4);
});
