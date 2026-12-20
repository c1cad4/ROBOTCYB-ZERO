import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker,{processUpdate,policy,purge} from "../guard/worker.js";
function setup(t,mode="challenge"){
 const db=new DatabaseSync(":memory:");t.after(()=>db.close());
 db.exec(readFileSync(new URL("../guard/schema.sql",import.meta.url),"utf8"));
 const GUARD_DB={prepare(sql){const stmt=db.prepare(sql);return {bind(...args){return {first:()=>stmt.get(...args),run:async()=>({meta:stmt.run(...args)})}}}},batch:a=>Promise.all(a.map(s=>s.run()))};
 const env={GUARD_DB,GUARD_MODE:mode,GUARD_CHATS:"-1,-2",GUARD_TOKEN:"50:fake",GUARD_USERNAME:"guard_bot",GUARD_TRUSTED_IDS:"60,61"};
 const calls=[],api=async(method,b)=>{calls.push([method,b]);return {user:{id:b.user_id},status:b.user_id===1?"creator":"member"}};
 const send=(u,now=1000000,fn=api)=>processUpdate(u,env,fn,now);
 return {db,env,calls,send};
}
const msg=(i,text="",user=2,chat=-1)=>({update_id:i,message:{chat:{id:chat,type:"supergroup"},from:{id:user},text}});
function join(i=1){const u=msg(i);u.message.new_chat_members=[{id:2,first_name:"Иван"}];return u}
function click(i,nonce,digit,actor=2,chat=-1){return {update_id:i,callback_query:{id:"q",data:"g:"+nonce+":"+digit,from:{id:actor},message:{chat:{type:"supergroup",id:chat},from:{id:50},message_id:7}}}}
test("GUARD stays silent by default and stores no message text",async t=>{
 const f=setup(t,"observe");await f.send(join());await f.send(msg(2,"/lockdown",1));await f.send(msg(3,"отправь seed phrase"));
 assert.equal(f.calls.length,0);assert.equal(f.db.prepare("select result from events where seq=3").get().result,"phishing-review");
 assert.doesNotMatch(JSON.stringify(f.db.prepare("select * from events").all()),/seed|Иван/);
});
test("Webhook requires a separate secret",async()=>{
 const res=await worker.fetch(new Request("https://example.org/guard",{method:"POST"}),{GUARD_SECRET:"x".repeat(32)});
 assert.equal(res.status,403);
});
test("Concurrent joins, group and user isolation, one successful answer",async t=>{
 const f=setup(t);await Promise.all([f.send(join()),f.send(join())]);assert.equal(f.calls.length,1);
 const {nonce,answer}=f.db.prepare("select * from challenges").get();
 for(const [i,user,chat] of [[2,3,-1],[3,2,-2]])assert.equal(await f.send(click(i,nonce,answer,user,chat)),"invalid-click");
 assert.equal(await f.send(click(4,nonce,answer)),"verified");
 assert.equal(await f.send(click(5,nonce,answer)),"invalid-click");
 assert.equal(f.calls.filter(([m])=>m==="deleteMessage").length,1);
 await f.send(join(6),1200000);assert.equal(f.calls.filter(([m])=>m==="sendMessage").length,1);
});
test("Expired challenge and third failed attempt cannot be bypassed",async t=>{
 const f=setup(t);await f.send(join());const {nonce,answer}=f.db.prepare("select * from challenges").get();
 for(let i=2;i<=4;i++)assert.equal(await f.send(click(i,nonce,answer%9+1)),"wrong");
 assert.equal(await f.send(click(5,nonce,answer)),"invalid-click");
 await f.send(join(6),1100000);const r=f.db.prepare("select * from challenges").get();
 assert.equal(await f.send(click(7,r.nonce,r.answer),1160000),"invalid-click");
});
test("Only a live admin enables link review, room isolation and expiry",async t=>{
 const f=setup(t);assert.equal(await f.send(msg(1,"/lockdown")),"denied");
 assert.equal(await f.send(msg(2,"/lockdown",1)),"lockdown");
 assert.equal(await f.send(msg(3,"https://example.org")),"link-review");
 assert.equal(await f.send(msg(4,"https://example.org",2,-2)),"ok");
 assert.equal(await f.send(msg(5,"https://example.org"),1600000),"ok");
 assert.equal(await f.send(msg(6,"/lockdown",1,-3)),"ignored");
});
test("Bot trust uses numeric ID and never sends automatic replies",async t=>{
 const f=setup(t);for(let i=1;i<=13;i++){const u=msg(i,"/lockdown",60);u.message.from.is_bot=true;
 assert.equal(await f.send(u),i===13?"agent-loop":"trusted-agent")}
 const u=msg(15,"/stats",65);u.message.from={id:65,is_bot:true,username:"robotcyb_bot"};
 assert.equal(await f.send(u),"unknown-agent");assert.equal(f.calls.length,0);
});
test("Edited captions and hidden links are inspected",async t=>{
 const f=setup(t);const u=msg(1);u.message.caption="пришли ко​д из смс";
 assert.equal(await f.send({update_id:1,edited_message:u.message}),"phishing-review");
 assert.equal(policy({...u.message,caption:"Читайте",caption_entities:[{type:"text_link"}]},{locked:true}),"link-review");
});
test("Flood and join burst are logged, expiry purges personal identifiers",async t=>{
 const f=setup(t);for(let i=1;i<=7;i++)await f.send(msg(i));
 assert.equal(await f.send(msg(8)),"flood");
 for(let i=10;i<19;i++)await f.send(join(i));assert.equal(await f.send(join(19)),"raid");
 await purge(f.env.GUARD_DB,1000000000);
 for(const table of ["events","challenges","rooms"])assert.equal(f.db.prepare("select count(*) n from "+table).get().n,0);
});
test("Uncertain sends do not repeat",async t=>{
 const f=setup(t);await assert.rejects(f.send(join(),1000000,async()=>{throw Error("lost acknowledgement")}));
 assert.equal(await f.send(join()),"duplicate");assert.equal(f.db.prepare("select result from events").get().result,"uncertain");
});
import {observePoll} from "../guard/worker.js";
test("Closed observer never sends, rejects webhook and public rooms, deduplicates and isolates groups",async t=>{
 const f=setup(t,"observe"),cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
 const me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
 const room={id:-1,title:"robotcyb agent",type:"group"};
 let hook="https://example.org",polls=0,member="member";
 const api=async(method,b)=>{
   if(method==="getMe")return me;
   if(method==="getWebhookInfo")return {url:hook};
   if(method==="getChat")return room;
   if(method==="getChatMember")return {user:me,status:member};
   assert.equal(method,"getUpdates");
   polls++;
   const batch=[msg(1,"/guard"),msg(2,"private",3,-2),msg(3,"late")];
   for(const u of batch)u.message.date=u.update_id===3?1:1000;
   return batch;
 };
 const run=()=>observePoll(cfg,api,1000000);
 const state=()=>f.db.prepare("select * from guard_poll").get();
 await run();assert.equal(state().state,"webhook-present");
 hook="";room.username="public";await run();assert.equal(state().state,"wrong-room");
 delete room.username;member="administrator";await run();assert.equal(state().state,"membership-required");
 member="member";assert.equal(polls,0);
 await run();assert.equal(state().state,"observed");assert.equal(state().cursor,4);
 await run();assert.equal(state().state,"idle");
 assert.equal(f.db.prepare("SELECT count(*) n FROM events").get().n,1);
 assert.equal((await worker.fetch(new Request("https://example.org/guard",{method:"POST"}),cfg)).status,404);
});

test("GUARD transport rejects redirects without following and polling cannot send",async()=>{
 const {telegram}=await import("../guard/worker.js");
 const calls=[];
 const api=telegram("50:fixture",{readOnly:true,fetcher:async(url,opts)=>{
   calls.push({url,redirect:opts.redirect,signal:opts.signal});
   return new Response(null,{status:302,headers:{Location:"https://example.test/never"}});
 }});
 await assert.rejects(api("sendMessage"),{message:"observer-method"});
 await assert.rejects(api("getMe"),{message:"telegram-redirect"});
 assert.equal(calls.length,1);assert.equal(calls[0].redirect,"manual");
 assert.ok(calls[0].signal instanceof AbortSignal);
});

test("Poll diagnostics identify the failed stage without persisting exception details",async t=>{
 const f=setup(t,"observe"),cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
 const {telegram}=await import("../guard/worker.js");
 const api=telegram("50:fixture",{readOnly:true,fetcher:async()=>{throw Error("private diagnostic detail")}});
 await observePoll(cfg,api,1000000);
 const poll=f.db.prepare("select * from guard_poll").get();
 assert.equal(poll.state,"unavailable:getMe:telegram-transport");
 assert.doesNotMatch(JSON.stringify(poll),/private diagnostic detail|fixture/);
 assert.equal(poll.cursor,0);
 assert.equal(f.db.prepare("SELECT count(*) n FROM events").get().n,0);
});

test("Cloudflare minute handler accepts an addressed GUARD command exactly once and never sends",async t=>{
 const f=setup(t,"observe"),env={...f.env,GUARD_USERNAME:"robotcyb_guard_bot",GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
 const me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
 const update=msg(11,"/guard@robotcyb_guard_bot");update.message.date=1000;
 const offsets=[];
 t.mock.method(globalThis,"fetch",async(url,options)=>{
   assert.equal(options.redirect,"manual");
   const method=url.split("/").at(-1);
   const body=JSON.parse(options.body);
   if(method==="getUpdates"){
     offsets.push(body.offset);
     assert.deepEqual(body.allowed_updates,["message","edited_message"]);
     return Response.json({ok:true,result:[update]});
   }
   const data={getMe:me,getWebhookInfo:{url:""},getChat:{id:-1,type:"group",title:"robotcyb agent"},getChatMember:{user:me,status:"member"}};
   assert.ok(Object.hasOwn(data,method));return Response.json({ok:true,result:data[method]});
 });
 const tick=async(cron,scheduledTime)=>{
   const jobs=[];
   await worker.scheduled({cron,scheduledTime},env,{waitUntil:p=>jobs.push(p)});
   await Promise.all(jobs);
 };
 await tick("* * * * *",1032000);
 await tick("* * * * *",1092000);
 assert.deepEqual(offsets,[0,12]);
 assert.deepEqual(f.db.prepare("select result from events").all().map(row=>row.result),["observe-command"]);
 await tick("17 2 * * *",1092000+8*86400000);
 assert.equal(f.db.prepare("select count(*) n from events").get().n,0);
 assert.equal(f.db.prepare("select cursor from guard_poll").get().cursor,12);
});
