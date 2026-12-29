import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import check from "../pilot/room-check/worker.js";
import councilCheck from "../pilot/room-check/council.js";
import bobLink from "../pilot/room-check/bob-link.js";

const groupRights=["change_info","send_welcome_messages","delete_messages","restrict_members","invite_users",
  "pin_messages","manage_video_chats","manage_tags","promote_members"].map(key=>"can_"+key);
const admin={status:"administrator",can_manage_chat:true,is_anonymous:false,
  ...Object.fromEntries(groupRights.map(key=>[key,true]))};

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
  const upgraded=entry===councilCheck||entry===bobLink;
  const group={id:upgraded?-1000000000123:-123,type:upgraded?"supergroup":"group",title:"robotcyb agent"};
  const user=id=>({is_bot:true,id,username:names[id-1]});
  const env={DB:{prepare:()=>({first:()=>null})},AGENT_ROOM_DB:db,
    AGENT_ROOM_CONFIG:JSON.stringify({chat:group.id,owner:11,people:[11,12],bots}),
    AGENT_ROOM_NETWORK:"on",AGENT_ROOM_REACTIONS:"on",PILOT_USER_IDS:"11",TELEGRAM_WEBHOOK_SECRET:"fixture",
    AGENT_ROOM_PREVIEW_KEY:"preview",AGENT_ROOM_PREVIEW_UNTIL:String(Date.now()+60000),
    TELEGRAM_BOT_TOKEN:"1:fake",SCOUT_BOT_TOKEN:"2:fake",BOB_PILOT_TOKEN:"3:fake",
    AI:{run(){assert.fail("No inference allowed")}}};
  const sends=[],reactions=[],options={};
  if(upgraded){
    options.membership={...admin};
    options.roster=[user(1),user(2),user(3),{id:4,is_bot:true,username:"robotcyb_guard_bot"}].map(user=>({...admin,user}));
  }
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const [,n,method]=/^https:\/\/api\.telegram\.org\/bot([123]):fake\/(\w+)$/.exec(url);
    if(opts.redirect!==undefined||method==="sendMessage"||method==="setMessageReaction")assert.equal(opts.redirect,"manual");
    const id=Number(n),body=JSON.parse(opts.body);
    if(body.chat_id!=null)assert.equal(body.chat_id,group.id);
    if(method===options.moved)return Response.json({ok:false,error_code:400,
      description:"do not expose this response",parameters:{migrate_to_chat_id:-1000000000123}},{status:400});
    const ok=result=>Response.json({ok:true,result});
    switch(method){
      case "getMe":return ok(user(id));
      case "getChatMember":return ok({user:user(id),status:"member",...options.membership});
      case "getWebhookInfo":return ok({url:id===1?"https://robotcyb-zero-staging.dmitry-suh.workers.dev/telegram":""});
      case "getChat":return ok(group);
      case "getChatAdministrators":return ok([{status:"creator",user:{id:options.owner??11,is_bot:false}},
        ...(body.return_bots===true?options.roster??[]:[])]);
      case "setMySettings":
        (options.settings??=[]).push([id,body,opts.redirect]);
        if(options.denySetting)return Response.json({ok:false,description:url},{status:403});
        if(options.changedAfterSetting)group.username="opened";
        return ok(true);
      case "sendMessage":
        sends.push({id,...body});
        if(options.fail)throw Error("lost receipt");
        if(options.change)group.username="opened";
        return ok({chat:options.wrongChat?{id:-999}:group,from:user(options.wrongSender?99:id),message_id:options.repeatId?101:100+sends.length});
      case "setMessageReaction":
        reactions.push([id,body.message_id,body.reaction[0].emoji]);
        if(options.invisible)return Response.json({ok:false,description:"message to react not found"},{status:400});
        return ok(!options.deny);
      default:assert.fail(method);
    }
  });
  const post=(key="preview",host="abc12345-robotcyb-zero-staging",suffix="",body)=>entry.fetch(
    new Request("https://"+host+".dmitry-suh.workers.dev/__room_check_once"+suffix,
      {method:"POST",body,headers:{"X-Agent-Room-Preview":key}}),env);
  const status=()=>JSON.parse(sql.prepare("SELECT content FROM everyday_items").get().content).status;
  const ready=async(key="preview")=>entry.fetch(new Request(
    "https://abc12345-robotcyb-zero-staging.dmitry-suh.workers.dev/__agent_room_preview_ready",
    {headers:{"X-Agent-Room-Preview":key}}),env);
  return {post,ready,env,group,sends,reactions,status,options,sql};
}

function missingBobReaction(t,changes={}){
  const f=setup(t,bobLink),key="closed-farm-council-v1";
  const content=JSON.stringify({status:"partial",stage:"reaction",transport:2,receipts:[71,72,73],
    reactions:[0,2],review:["confirmed","not_visible","confirmed"],...changes});
  f.sql.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,-32,'note',?,?,'saved',?)")
    .run(key,f.group.id,key,content,Date.now());
  const saved=id=>f.sql.prepare("SELECT content FROM everyday_items WHERE id=?").get(id)?.content;
  return {...f,untouched:()=>saved(key)===content,followup:()=>JSON.parse(saved("closed-bob-link-v1")??"null")};
}
test("BOB enables only its own communication mode, sends one inert probe, and RobotCYB reacts once",async t=>{
  const f=missingBobReaction(t);
  assert.equal(bobLink.scheduled,undefined);
  assert.equal((await f.ready()).status,204);
  assert.equal(f.options.settings,undefined);
  const both=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await both.find(r=>r.ok).json(),{setting:true,http:200,messages:1,reactions:1,stage:"complete"});
  assert.equal((await f.post()).status,409);
  assert.deepEqual(f.options.settings,[[3,{can_communicate_with_bots:true},"manual"]]);
  assert.equal(f.sends.length,1);
  const m=f.sends[0];
  assert.equal(m.id,3);assert.equal(m.chat_id,f.group.id);assert.ok(m.disable_notification&&m.protect_content);
  assert.match(m.text,/^\/probe@robotcyb_bot /u);
  assert.deepEqual(f.reactions,[[1,101,"🔥"]]);
  assert.equal(f.followup().status,"confirmed");assert.equal(f.followup().receipt,101);
  assert.ok(f.untouched());
});
test("BOB linkage rejects a changed room, missing rights, wrong prior evidence, unverified caller or shared storage",async t=>{
  const f=missingBobReaction(t);
  assert.equal((await f.post("wrong")).status,404);
  assert.equal((await f.post(undefined,undefined,"","custom")).status,404);
  assert.equal((await f.post(undefined,"robotcyb-zero-staging")).status,404);
  f.group.type="group";assert.equal((await f.post()).status,409);f.group.type="supergroup";
  f.options.roster[3].can_pin_messages=false;assert.equal((await f.post()).status,409);
  f.options.roster[3].can_pin_messages=true;
  f.options.owner=999;assert.equal((await f.post()).status,503);delete f.options.owner;
  f.env.GUARD_DB=f.env.AGENT_ROOM_DB;assert.equal((await f.post()).status,503);delete f.env.GUARD_DB;
  f.env.BOB_PILOT_TOKEN=f.env.TELEGRAM_BOT_TOKEN;assert.equal((await f.post()).status,503);
  assert.equal(f.options.settings,undefined);assert.equal(f.followup(),null);
  assert.equal(f.sends.length+f.reactions.length,0);
});
for(const change of [{status:"confirmed"},{reactions:[1,2]},{receipts:[1,2,2]},
  {review:["confirmed","unknown","confirmed"]}])test("BOB linkage requires the exact missing middle reaction "+JSON.stringify(change),async t=>{
  const f=missingBobReaction(t,change);
  assert.equal((await f.post()).status,409);
  assert.equal(f.options.settings,undefined);assert.equal(f.followup(),null);
});
for(const failure of ["denySetting","changedAfterSetting","fail","wrongSender","invisible","deny"])
  test("BOB linkage stops without replay on "+failure,async t=>{
    const f=missingBobReaction(t);
    f.options[failure]=true;
    const res=await f.post();
    assert.equal(res.status,502);
    const summary=await res.json();
    assert.doesNotMatch(JSON.stringify(summary),/fake|telegram|1000000000123/);
    assert.equal(summary.setting,failure!=="denySetting");
    if(failure==="invisible")assert.equal(summary.stage,"not_visible");
    if(failure==="changedAfterSetting")delete f.group.username;
    assert.equal((await f.post()).status,409);
    assert.equal(f.options.settings.length,1);
    assert.equal(f.sends.length,["denySetting","changedAfterSetting"].includes(failure)?0:1);
    assert.equal(f.reactions.length,["invisible","deny"].includes(failure)?1:0);
    assert.ok(f.untouched());
  });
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

import tools from "../pilot/room-check/tools.js";
test("six tool checks in three silent messages, one claim, no model, reaction or scheduled work",async t=>{
  const f=setup(t,tools);
  assert.equal(tools.scheduled,undefined);
  assert.equal((await f.post("bad")).status,404);
  assert.equal((await f.post(undefined,undefined,"?chat=-999")).status,404);
  assert.equal((await f.post(undefined,undefined,"","message")).status,404);
  assert.equal(f.sends.length,0);
  const responses=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await responses.find(r=>r.ok).json(),{messages:3,checks:6});
  assert.deepEqual(f.sends.map(m=>m.id),[2,3,1]);
  assert.ok(f.sends.every(m=>m.chat_id===-123&&m.disable_notification&&m.protect_content));
  const lines=f.sends.flatMap(m=>m.text.split("\n").slice(1));
  assert.equal(new Set(lines.map(l=>l.split(" · ")[0])).size,6);
  assert.deepEqual(lines.map(l=>l.split(" — ")[1]),["400","15","1","0","НЕТ","НЕТ"]);
  assert.equal(f.reactions.length,0);
  assert.equal(f.status(),"confirmed");
});
for(const failure of ["change","fail","wrongSender","wrongChat","repeatId"])test("tool round stops on "+failure+" without repeating",async t=>{
  const f=setup(t,tools);
  f.options[failure]=true;
  assert.equal((await f.post()).status,502);
  delete f.group.username;
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,failure==="repeatId"?2:1);
  assert.equal(f.status(),"unknown");
});

test("quote warmup runs only on the authenticated preview with an isolated market binding",async t=>{
  const {default:worker}=await import("../src/worker.js");
  const f=setup(t),sql=new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
  const db={prepare(query){
    const stmt=sql.prepare(query);
    return {first:()=>stmt.get(),bind:(...a)=>({run:()=>({meta:stmt.run(...a)}),first:()=>stmt.get(...a),all:()=>({results:stmt.all(...a)})})};
  }};
  const env={...f.env,MARKET_DB:db,AGENT_ROOM_MARKET_REQUIRED:"on"};
  const post=({key="preview",prefix="1234abcd-",method="POST",patch={},query=""}={})=>worker.fetch(new Request(
    "https://"+prefix+"robotcyb-zero-staging.dmitry-suh.workers.dev/__agent_room_preview_quotes"+query,
    {method,headers:{"X-Agent-Room-Preview":key}}),{...env,...patch});
  for(const input of [{key:""},{prefix:""},{method:"GET"},{query:"?price=1"},{patch:{AGENT_ROOM_PREVIEW_UNTIL:"1"}}]){
    assert.equal((await post(input)).status,404);
  }
  for(const patch of [{MARKET_DB:f.env.AGENT_ROOM_DB},{AGENT_ROOM_MARKET_REQUIRED:"off"},{MARKET_DB:f.env.DB}]){
    assert.equal((await post({patch})).status,503);
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM project_quote_health").get().n,0);
  const telegram=globalThis.fetch;
  const robot=["8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump","5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ"];
  const farm=["9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump","4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii"];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(new URL(url).hostname==="api.telegram.org")return telegram(url,opts);
    assert.equal(new URL(url).hostname,"api.geckoterminal.com");
    const [mint,address]=url.includes(farm[0])?farm:robot;
    const item={attributes:{address,base_token_price_usd:"0.02",reserve_in_usd:50},
      relationships:{base_token:{data:{id:"solana_"+mint}}}};
    return Response.json({data:mint===farm[0]?[item]:item});
  });
  const response=await post();
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{direct:2,backup:0,updated:2,fresh:2,displayed:2,groupReaders:0,groupAdmins:0});
  assert.equal((await (await post()).json()).updated,0);
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});

test("closed farm council computes the correct reports with named admins and one durable send batch",async t=>{
  const f=setup(t,councilCheck);
  assert.equal(councilCheck.scheduled,undefined);
  f.options.membership={status:"administrator",can_manage_chat:true,is_anonymous:false};
  const results=await Promise.all([f.post(),f.post()]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  assert.deepEqual(f.sends.map(x=>x.id),[2,3,1]);
  assert.ok(f.sends.every(m=>m.chat_id===f.group.id&&m.disable_notification&&m.protect_content));
  assert.match(f.sends[0].text,/Дни с нулём: 2. Дни без данных: 4/);
  assert.match(f.sends[1].text,/70 яиц за 6 из 7 дней/);
  assert.match(f.sends[2].text,/^\/probe@robotcyb_guard_bot .*Итог: 70 яиц/);
  assert.deepEqual(f.reactions.map(([bot,id])=>[bot,id]),[[3,101],[1,102],[2,103]]);
  assert.equal(f.status(),"confirmed");
});

test("authenticated preview limits Telegram concurrency and retries one timed-out read",async t=>{
  const f=setup(t,councilCheck),fetcher=globalThis.fetch;
  let active=0,peak=0,reads=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    peak=Math.max(peak,++active);
    try{
      await Promise.resolve();
      if(url.endsWith("/getChatMember")&&++reads===1)throw new DOMException("private","TimeoutError");
      return await fetcher(url,init);
    }finally{active--}
  });
  assert.equal((await f.post()).status,200);
  assert.ok(peak<=3);
  assert.equal(reads,4);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,3);
  assert.equal(f.reactions.length,3);
});
test("the timeout budget is shared across identity and roster and never consumes a claim on failure",async t=>{
  const f=setup(t,councilCheck),fetcher=globalThis.fetch;
  let identity=0,roster=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if((url.endsWith("/getMe")&&++identity===1)||(url.endsWith("/getChatAdministrators")&&++roster))
      throw new DOMException(url,"TimeoutError");
    return fetcher(url,init);
  });
  const result=await f.post();
  assert.equal(result.status,503);
  assert.equal(result.headers.get("X-Agent-Room-Stage"),"roster-timeout");
  assert.equal(await result.text(),"");
  assert.doesNotMatch(JSON.stringify([...result.headers]),/telegram|fake|bot[123]/);
  assert.deepEqual([identity,roster],[4,1]);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal((await f.post("unauthorized")).headers.has("X-Agent-Room-Stage"),false);
});
test("a Telegram rate limit before claiming is not retried or exposed",async t=>{
  const f=setup(t,councilCheck),fetcher=globalThis.fetch;
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(!url.endsWith("/getChatAdministrators"))return fetcher(url,init);
    calls++;
    return Response.json({ok:false,error_code:429,description:url,parameters:{retry_after:1}},{status:429});
  });
  const result=await f.post();
  assert.equal(result.status,503);
  assert.equal(result.headers.get("X-Agent-Room-Stage"),"roster");
  assert.equal(calls,1);
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});
for(const method of ["sendMessage","setMessageReaction"])test("a timeout cannot replay "+method+" after a council claim",async t=>{
  const f=setup(t,councilCheck),fetcher=globalThis.fetch;
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(url.endsWith("/"+method)&&++calls===1)throw new DOMException("no receipt","TimeoutError");
    return fetcher(url,init);
  });
  assert.equal((await f.post()).status,502);
  assert.equal((await f.post()).status,409);
  assert.equal(calls,method==="sendMessage"?1:3);
  assert.equal(f.status(),method==="sendMessage"?"unknown":"partial");
});
test("read-only authenticated preview counts the four named admins and every visible right separately",async t=>{
  const f=setup(t,councilCheck);
  const denied=await f.ready("wrong");
  assert.equal(denied.status,404);
  assert.equal(denied.headers.has("X-Agent-Room-Admins"),false);
  const summary=async(n,all)=>{
    const response=await f.ready();
    assert.equal(response.status,204);
    assert.equal(response.headers.get("X-Agent-Room-Type"),"supergroup");
    assert.equal(response.headers.get("X-Agent-Room-Admins"),String(n));
    assert.equal(response.headers.get("X-Agent-Room-Full"),String(all));
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    assert.equal(await response.text(),"");
    assert.doesNotMatch(JSON.stringify([...response.headers]),/robotcyb|1000000000123|:fake/);
  };
  await summary(4,4);
  const guard=f.options.roster[3];
  for(const right of groupRights){
    guard[right]=false;await summary(4,3);
    delete guard[right];await summary(4,3);
    guard[right]=true;
  }
  guard.is_anonymous=true;await summary(3,3);
  guard.is_anonymous=false;
  f.options.owner=77;
  const wrongOwner=await f.ready();
  assert.equal(wrongOwner.status,503);
  assert.equal(wrongOwner.headers.has("X-Agent-Room-Admins"),false);
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM everyday_items").get().n,0);
});
test("a migrated basic group never consumes a council claim or exposes the replacement ID",async t=>{
  const f=setup(t,councilCheck);
  f.group.type="group";
  f.group.id=-123;
  f.env.AGENT_ROOM_CONFIG=JSON.stringify({...JSON.parse(f.env.AGENT_ROOM_CONFIG),chat:f.group.id});
  assert.equal((await f.post()).status,409);
  for(const method of ["getChat","getChatAdministrators","getChatMember"]){
    f.options.moved=method;
    const response=await f.ready();
    assert.equal(response.status,409);
    assert.equal(await response.text(),"");
    assert.doesNotMatch(JSON.stringify([...response.headers]),/1000000000123|fake|response/);
    assert.equal((await f.post()).status,409);
  }
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM everyday_items").get().n,0);
});
test("wrong identities, missing GUARD or anonymous admins cannot spend the one-shot council claim",async t=>{
  const f=setup(t,councilCheck);
  const [main,scout,bob,guard]=f.options.roster;
  for(const roster of [[main,scout,bob],[main,scout,bob,{...guard,is_anonymous:true}],
    [main,scout,bob,guard,guard],[main,scout,bob,{...guard,user:{...guard.user,id:1}}],
    [main,scout,bob,{...guard,user:{...guard.user,is_bot:false}}],
    [main,scout,{...bob,user:{...bob.user,id:99}},guard]]){
    f.options.roster=roster;
    assert.equal((await f.post()).status,409);
  }
  assert.equal(f.sends.length+f.reactions.length,0);
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM everyday_items").get().n,0);
});
test("anonymous admin, arbitrary input and public room block the farm council before claiming",async t=>{
  const f=setup(t,councilCheck);
  f.options.membership={status:"administrator",can_manage_chat:true,is_anonymous:true};
  assert.equal((await f.post()).status,503);
  delete f.options.membership;
  assert.equal((await f.post(undefined,undefined,"","force")).status,404);
  f.group.username="public";
  assert.equal((await f.post()).status,503);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
  assert.equal(f.sends.length,0);
});
for(const failure of ["fail","deny","wrongSender"])test("farm council preserves failed "+failure+" without replay",async t=>{
  const f=setup(t,councilCheck);
  f.options[failure]=true;
  const result=await f.post();
  assert.equal(result.status,502);
  if(failure==="deny")assert.deepEqual((await result.json()).review,["unknown","unknown","unknown"]);
  assert.equal((await f.post()).status,409);
  assert.equal(f.sends.length,failure==="deny"?3:1);
});
