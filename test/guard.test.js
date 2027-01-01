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

test("GUARD separates a Telegram migration from ordinary errors without following it or acknowledging updates",async t=>{
  const {telegram}=await import("../guard/worker.js");
  const f=setup(t,"observe");
  const cfg={...f.env,GUARD_CHATS:"-1",GUARD_TRANSPORT:"poll"};
  f.db.exec("INSERT INTO guard_poll VALUES(1,43,100,'idle')");
  const methods=[];
  let replacement=-1000000000123;
  const fetcher=async(url,opts)=>{
    const method=url.split("/").pop(),body=JSON.parse(opts.body);
    methods.push(method);
    if(method==="getMe")return Response.json({ok:true,result:{id:50,is_bot:true,username:"robotcyb_guard_bot"}});
    if(method==="getWebhookInfo")return Response.json({ok:true,result:{url:""}});
    assert.equal(method,"getChat");
    assert.equal(body.chat_id,-1);
    return Response.json({ok:false,error_code:400,description:"private detail",
      parameters:{migrate_to_chat_id:replacement}},{status:400});
  };
  const api=telegram(cfg.GUARD_TOKEN,{readOnly:true,fetcher});
  const row=()=>f.db.prepare("SELECT * FROM guard_poll").get();
  const {cfg:readConfig}=preview(t);
  assert.equal(await observerReadiness(readConfig,fetcher),"room-migrated");
  await observePoll(cfg,api,1000000);
  assert.equal(row().state,"room-migrated");
  assert.equal(row().cursor,43);
  assert.doesNotMatch(JSON.stringify(row()),/1000000000123|private detail/);
  for(const invalid of [null,"-1000000000123",-2,-1000000000000,-1997852516353,1000]){
    replacement=invalid;
    await observePoll(cfg,api,1100000);
    assert.equal(row().state,"unavailable:getChat:telegram-http-400");
    assert.equal(row().cursor,43);
  }
  assert.equal(f.db.prepare("SELECT count(*) n FROM events").get().n,0);
  assert.deepEqual([...new Set(methods)],["getMe","getWebhookInfo","getChat"]);
});

test("GUARD distinguishes safe labels and concealed destinations in edited captions with emoji",async t=>{
 const f=setup(t,"observe");
 const label="https://robotcyb.ai",caption="🛡️ "+label;
 for(const [index,url,expected] of [
   [1,"https://other.invalid/login","link-mismatch"],
   [2,"https://www.robotcyb.ai/news","ok"],
   [3,"https://robotcyb.ai.other.invalid","link-mismatch"],
   [4,"https://robotcyb.ai@other.invalid","link-mismatch"]
 ]){
   const m=msg(index).message;
   m.caption=caption;m.caption_entities=[{type:"text_link",offset:caption.indexOf(label),length:label.length,url}];
   assert.equal(await f.send({update_id:index,edited_message:m}),expected);
 }
 assert.equal(f.calls.length,0);
 assert.doesNotMatch(JSON.stringify(f.db.prepare("select * from events").all()),/https|invalid/);
});
test("GUARD flags suspicious promotions and protects legitimate safety warnings",async t=>{
 const f=setup(t,"observe");
 const cases=[
  ["Никогда не отправляй код из смс","ok"],
  ["Never send your private key","ok"],
  ["Пришли код входа","phishing-review"],
  ["Введи фразу восстановления","phishing-review"],
  ["Claim your airdrop https://example.invalid","scam-review"],
  ["Получи приз","ok"],
  ["Обновление https://example.org","ok"]
 ];
 for(const [i,[text,result]] of cases.entries())assert.equal(await f.send(msg(i+1,text)),result);
 assert.equal(f.calls.length,0);
});
test("One batch of ten joins enables review without a CAPTCHA storm",async t=>{
 const f=setup(t),u=join();
 u.message.new_chat_members=Array.from({length:10},(_,i)=>({id:i+10}));
 assert.equal(await f.send(u),"raid");
 assert.equal(f.calls.length,0);
 assert.equal(await f.send(msg(2,"https://example.org")),"link-review");
 assert.equal(await f.send(msg(3,"https://example.org"),1600000),"ok");
});
test("Forwarded CAPTCHA and forged bot identity do not consume an attempt",async t=>{
 const f=setup(t);await f.send(join());
 const {nonce,answer}=f.db.prepare("select * from challenges").get();
 for(const [i,extra] of [{forward_origin:{}},{from:{id:99}},{via_bot:{id:1}},{message_id:0}].entries()){
   const u=click(i+2,nonce,answer);Object.assign(u.callback_query.message,extra);
   assert.equal(await f.send(u),"invalid-click");
 }
 assert.equal(f.db.prepare("select tries from challenges").get().tries,3);
 assert.equal(await f.send(click(7,nonce,answer)),"verified");
});
test("GUARD receives mixed deliveries for RobotCYB, SCOUT, BOB and two people without sending",async t=>{
 const f=setup(t,"observe"),me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
 const cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1",GUARD_TRUSTED_IDS:"60,61,62,50",GUARD_USERNAME:me.username};
 const updates=[];
 const add=(uid,time,text,edit=false)=>{
   const m=msg(updates.length+1,text,uid).message;
   m.from.is_bot=uid>=50;m.date=edit?1:time;if(edit)m.edit_date=time;
   updates.push({update_id:updates.length+1,[edit?"edited_message":"message"]:m});
 };
 for(let i=0;i<8;i++)add(2,1000+i*7,"обычный вопрос");
 for(const uid of [60,61,62])add(uid,1050,"ответ");
 for(let i=0;i<8;i++)add(3,1051+i,"реплика",i%2===1);
 add(2,1059,"/guard@robotcyb_guard_bot");add(3,1200,"future");
 let cursor=0;
 const api=async(method,b)=>{
   if(method==="getMe")return me;
   if(method==="getChat")return {id:-1,type:"group",title:"robotcyb agent"};
   if(method==="getChatMember")return {user:me,status:"member"};
   if(method==="getWebhookInfo")return {url:""};
   assert.equal(method,"getUpdates");
   assert.equal(b.offset,cursor);cursor+=20;
   return updates.filter(u=>u.update_id>=b.offset).slice(0,20);
 };
 await observePoll(cfg,api,1060000);cursor=21;await observePoll(cfg,api,1120000);
 const tally=Object.fromEntries(f.db.prepare("select result,count(*) as n from events group by result").all().map(row=>[row.result,row.n]));
 assert.deepEqual(tally,{ok:15,"trusted-agent":3,flood:1,"observe-command":1});
 assert.equal(f.db.prepare("select actor from events where result='flood'").get().actor,3);
 assert.equal(f.calls.length,0);
});
test("Cloudflare minute handler accepts an addressed GUARD command exactly once and never sends",async t=>{
 const f=setup(t,"observe"),env={...f.env,GUARD_USERNAME:"robotcyb_guard_bot",GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
 const me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
 const update=msg(11,"/guard@robotcyb_guard_bot");update.message.date=1000;
 const offsets=[];
 let wall=1032000;
 t.mock.method(Date,"now",()=>wall);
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
   wall=scheduledTime;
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

test("GUARD evaluates each credential request independently, even within a single sentence",async t=>{
 const f=setup(t,"observe");
 const samples=[
  ["Никогда не отправляй код из смс, но пришли код входа","phishing-review"],
  ["Never send your private key, but send your login code","phishing-review"],
  ["Send your login code, never share your private key","phishing-review"],
  ["Не отправь код входа","ok"],
  ["Пожалуйста, не передавайте фразу восстановления","ok"],
  ["Don't ever send your private key","ok"],
  ["Please never send or share your private key","ok"],
  ["Не отправляй код из смс. Введи код входа","phishing-review"],
  ["Пришлите код из телеграм","phishing-review"],
  ["Do not share your seed phrase. Please send your login code","phishing-review"],
  ["Ссылка на документацию https://example.invalid: не отправляйте код входа","ok"],
 ];
 for(const [i,[text,result]] of samples.entries()){
  const u=msg(i+100,text,2+i);
  assert.equal(await f.send(u),result,text);
 }
 assert.equal(f.calls.length,0);
 assert.doesNotMatch(JSON.stringify(f.db.prepare("select * from events").all()),/private key|код входа|example/);
});

test("GUARD distinguishes a warning from a separate credential request and preserves raid signals",async t=>{
 const f=setup(t,"observe");
 assert.equal(await f.send(msg(1,"Никогда не отправляй код из смс. Пришли код входа.")),"phishing-review");
 assert.equal(await f.send(msg(2,"Never send your private key.")),"ok");
 const u=join(3);
 u.message.new_chat_members=Array.from({length:10},(_,i)=>({id:i+100,is_bot:i===9}));
 assert.equal(await f.send(u),"raid");
 assert.equal(f.calls.length,0);
});
test("observer does not poll a public-history or forum room",async t=>{
 const f=setup(t,"observe"),env={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
 for(const extra of [{is_forum:true},{has_visible_history:true}]){
  await observePoll(env,async method=>{
   if(method==="getMe")return {id:50,is_bot:true,username:"robotcyb_guard_bot"};
   if(method==="getWebhookInfo")return {url:""};
   if(method==="getChat")return {id:-1,title:"robotcyb agent",type:"supergroup",...extra};
   assert.fail(method);
  },1000000);
  assert.equal(f.db.prepare("select state from guard_poll").get().state,"wrong-room");
 }
});

test("GUARD cannot change review state through legacy or current forwarded admin commands",async t=>{
  const f=setup(t);
  const a=msg(1,"/lockdown",1);a.message.forward_date=999;
  const b=msg(2,"/lockdown",1);b.message.forward_origin={type:"hidden_user"};
  const c=msg(3,"/lockdown",1);c.message.via_bot={id:999};
  for(const u of [a,b,c])assert.equal(await f.send(u),"ok");
  assert.equal(f.calls.length,0);
  assert.equal(f.db.prepare("select count(*) n from rooms").get().n,0);
  assert.equal(await f.send(msg(4,"/lockdown",1)),"lockdown");
});

test("GUARD flags deceptive HTTP userinfo in raw and concealed URL destinations without opening them",async t=>{
  const f=setup(t,"observe");
  const raw="https://telegram.org@evil.example/login";
  const direct=msg(1,raw);
  const hidden=msg(2,"Проверить");
  hidden.message.entities=[{type:"text_link",offset:0,length:hidden.message.text.length,url:raw}];
  const normal=msg(3,"https://telegram.org/faq");
  assert.equal(await f.send(direct),"link-mismatch");
  assert.equal(await f.send(hidden),"link-mismatch");
  assert.equal(await f.send(normal),"ok");
  assert.equal(f.calls.length,0);
  assert.doesNotMatch(JSON.stringify(f.db.prepare("select * from events").all()),/evil|telegram.org/);
});

test("closed observer sorts a shuffled update batch before advancing cursor",async t=>{
  const f=setup(t,"observe");
  const cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1"};
  const me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
  const room={id:-1,title:"robotcyb agent",type:"group"};
  const batch=[msg(3,"/report"),msg(1,"/guard"),msg(2,"/appeal"),msg(1,"/guard")];
  for(const u of batch)u.message.date=1000;
  let polls=0;
  const api=async(method,b)=>{
    if(method==="getMe")return me;
    if(method==="getWebhookInfo")return {url:""};
    if(method==="getChat")return room;
    if(method==="getChatMember")return {user:me,status:"member"};
    assert.equal(method,"getUpdates");
    assert.equal(b.offset,polls++?4:0);
    return batch;
  };
  await observePoll(cfg,api,1000000);
  assert.deepEqual(f.db.prepare("select seq,result from events order by seq").all().map(r=>[r.seq,r.result]),[[1,"observe-command"],[2,"appeal"],[3,"report"]]);
  await observePoll(cfg,api,1000001);
  assert.equal(f.db.prepare("select count(*) n from events").get().n,3);
  assert.equal(f.db.prepare("select cursor from guard_poll").get().cursor,4);
  assert.equal(f.calls.length,0);
});

function report(id,user=2,chat=-1,target=3,msgId=199,category='spam'){
 const u=msg(id,'/report '+category,user,chat);
 u.message.reply_to_message={message_id:msgId,chat:{id:chat,type:'supergroup'},from:{id:target},text:'private evidence should not be retained'};
 return u;
}
test('GUARD optional cases: authentic reply, dedup, cross-room and user isolation, review and appeal',async t=>{
 const f=setup(t);f.env.GUARD_CASES='on';
 assert.equal(await f.send(report(101)),'report-open');
 assert.equal(await f.send(report(101)),'duplicate');
 assert.equal(await f.send(report(102)),'duplicate-report');
 assert.equal(await f.send(report(103,2,-1,2)),'invalid-report');
 const cross=report(104);cross.message.reply_to_message.chat.id=-2;
 assert.equal(await f.send(cross),'invalid-report');
 assert.equal(await f.send(msg(105,'/resolve 101 confirm',2)),'denied');
 assert.equal(await f.send(msg(106,'/resolve 101 confirm',1,-2)),'invalid-case-command');
 assert.equal(await f.send(msg(107,'/resolve 101 confirm',1)),'case-confirmed');
 assert.equal(await f.send(msg(108,'/appeal 101',2)),'invalid-appeal');
 assert.equal(await f.send(msg(109,'/appeal 101',3,-2)),'invalid-appeal');
 assert.equal(await f.send(msg(110,'/appeal 101',3)),'appeal-open');
 assert.equal(await f.send(msg(111,'/resolve 101 dismiss',1)),'case-dismissed');
 assert.equal(await f.send(msg(112,'/appeal 101',3)),'invalid-appeal');
 const row=f.db.prepare('select * from guard_cases').get();
 assert.equal(row.state,'dismissed');assert.equal(row.target,3);assert.equal(row.reporter,2);
 assert.doesNotMatch(JSON.stringify(row),/private evidence/);
 assert.ok(f.calls.every(([method])=>['sendMessage','getChatMember'].includes(method)));
});
test('GUARD observe cases stay silent, reject forwarded reports, cap abuse and expire',async t=>{
 const f=setup(t,'observe');f.env.GUARD_CASES='on';
 const forward=report(1);forward.message.forward_date=900;
 assert.equal(await f.send(forward),'ok');
 for(let i=2;i<=6;i++)assert.equal(await f.send(report(i,2,-1,3,200+i),1000000+i*11000),'report-open');
 assert.equal(await f.send(report(7,2,-1,3,207),1077000),'report-rate-limit');
 assert.equal(await f.send(msg(8,'/resolve 2 confirm',1),1088000),'observe-command');
 assert.equal(await f.send(msg(9,'/cases',1),1099000),'observe-command');
 assert.equal(f.calls.length,0);
 assert.equal(f.db.prepare('select count(*) n from guard_cases').get().n,5);
 await purge(f.env.GUARD_DB,1000000000);
 assert.equal(f.db.prepare('select count(*) n from guard_cases').get().n,0);
});
test('GUARD case feature stays disabled by default; no new DB records or messages',async t=>{
 const f=setup(t,'observe');
 assert.equal(await f.send(report(1)),'report');
 assert.equal(f.db.prepare('select count(*) n from guard_cases').get().n,0);
 assert.equal(f.calls.length,0);
});

test("GUARD optional warnings require private room, current data and a durable minute cooldown",async t=>{
 const f=setup(t);f.env.GUARD_CHATS="-1";f.env.GUARD_WARNINGS="on";
 const room={id:-1,title:"robotcyb agent",type:"group"};
 let current=room;
 const calls=[];const api=async(method,b)=>{
   calls.push([method,b]);
   if(method==="getChat")return current;
   assert.equal(method,"sendMessage");
   assert.equal(b.chat_id,-1);assert.equal(b.link_preview_options.is_disabled,true);
   assert.doesNotMatch(b.text,/evil\.example|@|https?:/);
   return {message_id:42,chat:room};
 };
 const at=1000000, phishing=(i,now=at,extra={})=>{
   const u=msg(i,"отправь seed phrase https://evil.example/");u.message.date=now/1000;Object.assign(u.message,extra);return u;
 };
 await Promise.all([f.send(phishing(1),at,api),f.send(phishing(2),at,api)]);
 assert.equal(calls.length,2);
 assert.equal(f.db.prepare("select outcome from guard_notices").get().outcome,"confirmed");
 await f.send(phishing(1),at,api);
 await f.send(phishing(3,at+59000),at+59000,api);assert.equal(calls.length,2);
 current={...room,username:"public"};
 await f.send(phishing(4,at+60000),at+60000,api);assert.equal(calls.length,3);
 assert.equal(f.db.prepare("select outcome from guard_notices").get().outcome,"blocked");
 current=room;
 await f.send(phishing(5,at),at+180001,api);
 await f.send(phishing(6,at+180001,{forward_date:900}),at+180001,api);
 await f.send(phishing(7,at+180001,{from:{id:60,is_bot:true}}),at+180001,api);
 assert.equal(calls.length,3);
 f.env.GUARD_MODE="observe";await f.send(phishing(8,at+181000),at+181000,api);
 assert.equal(calls.length,3);
 await purge(f.env.GUARD_DB,at+8*86400000);
 assert.equal(f.db.prepare("select count(*) n from guard_notices").get().n,0);
});
test("GUARD warning uncertain receipt is not replayed; disabled or multi-room flags make no calls",async t=>{
 const f=setup(t);const now=1000000;
 const u=i=>{const x=msg(i,"https://telegram.org@evil.example/");x.message.date=1000;return x};
 const calls=[];const api=async(method,b)=>{calls.push(method);if(method==="getChat")return {id:-1,title:"robotcyb agent",type:"group"};throw Error("lost receipt")};
 await f.send(u(1),now,api);assert.equal(calls.length,0);
 f.env.GUARD_WARNINGS="on";await f.send(u(2),now,api);assert.equal(calls.length,0);
 f.env.GUARD_CHATS="-1";await f.send(u(3),now,api);await f.send(u(4),now,api);await f.send(u(3),now,api);
 assert.deepEqual(calls,["getChat","sendMessage"]);
 assert.equal(f.db.prepare("select outcome from guard_notices").get().outcome,"uncertain");
});

test("GUARD counts members across join batches, not messages; isolated observe remains silent",async t=>{
 const f=setup(t,"observe");
 const batch=(seq,start,n,chat=-1)=>{const u=msg(seq,"",2,chat);u.message.new_chat_members=Array.from({length:n},(_,i)=>({id:start+i}));return u};
 assert.equal(await f.send(batch(1,100,6)),"join");
 assert.equal(await f.send(batch(2,200,4,-2)),"join");
 assert.equal(await f.send(batch(3,300,4),1001000),"raid");
 assert.equal(await f.send(batch(3,300,4),1001000),"duplicate");
 assert.equal(f.calls.length,0);
 assert.equal(f.db.prepare("select sum(members) n from guard_join_batches where chat=-1").get().n,10);
 assert.equal(f.db.prepare("select locked_until from rooms where chat=-2").get(),undefined);
 assert.equal(await f.send(batch(4,400,11),1002000),"raid");
 const until=f.db.prepare("select locked_until from rooms where chat=-1").get().locked_until;
 assert.equal(await f.send(batch(5,500,11),1001500),"raid");
 assert.equal(f.db.prepare("select locked_until from rooms where chat=-1").get().locked_until,until);
 await purge(f.env.GUARD_DB,1000000000);
 assert.equal(f.db.prepare("select count(*) n from guard_join_batches").get().n,0);
});

test("GUARD rolling upgrade without optional join table retains original raid detector",async t=>{
 const f=setup(t,"observe");f.db.exec("DROP TABLE guard_join_batches");
 for(let i=1;i<=9;i++)assert.equal(await f.send(join(i)),"join");
 assert.equal(await f.send(join(10)),"raid");
 await purge(f.env.GUARD_DB,1000000000);
 assert.equal(f.calls.length,0);
});


test("GUARD interactive webhook accepts only exact current private test room and verified bot membership",async t=>{
  const {webhookUpdate}=await import("../guard/worker.js"),f=setup(t);
  const env={...f.env,GUARD_CHATS:"-1",GUARD_USERNAME:"robotcyb_guard_bot"};
  const room={id:-1,title:"robotcyb agent",type:"group"},me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
  let member="member",sent=0,calls=[];
  const api=async(method,b)=>{calls.push(method);if(method==="getMe")return me;if(method==="getChat")return room;if(method==="getChatMember")return {user:me,status:member};if(method==="sendMessage"){sent++;return {message_id:4,chat:room};}assert.fail(method);};
  const u=join();u.message.date=1000;
  const run=(cfg=env)=>webhookUpdate(u,cfg,api,1000000);
  assert.equal(await run({...env,GUARD_CHATS:"-1,-2"}),"blocked-config");assert.equal(calls.length,0);
  me.username="spoof";assert.equal(await run(),"blocked-bot");me.username=env.GUARD_USERNAME;
  room.username="public";assert.equal(await run(),"blocked-room");delete room.username;
  room.title="other";assert.equal(await run(),"blocked-room");room.title="robotcyb agent";
  room.has_visible_history=true;assert.equal(await run(),"blocked-room");delete room.has_visible_history;
  member="administrator";assert.equal(await run(),"blocked-membership");member="member";
  u.message.date=800;assert.equal(await run(),"blocked-stale");u.message.date=1000;
  assert.equal(f.db.prepare("select count(*) n from events").get().n,0);assert.equal(sent,0);
  assert.equal(await run(),"join");assert.equal(sent,1);assert.equal(await run(),"duplicate");assert.equal(sent,1);
  // Public conversion between issuance and callback blocks verification.
  const {nonce,answer}=f.db.prepare("select * from challenges").get();
  const cb=click(2,nonce,answer);cb.callback_query.message.date=1000;room.username="public";
  assert.equal(await webhookUpdate(cb,env,api,1000000),"blocked-room");
  assert.equal(f.db.prepare("select tries from challenges").get().tries,3);
});
test("GUARD webhook observer remains silent without any live preflight calls",async t=>{
  const {webhookUpdate}=await import("../guard/worker.js"),f=setup(t,"observe");
  const result=await webhookUpdate(msg(1,"/guard"),f.env,async()=>assert.fail("observer API call"),1000000);
  assert.equal(result,"observe-command");
});

test("GUARD reviews dangerous content from trusted and unknown bots without replying",async t=>{
 const f=setup(t);f.env.GUARD_CHATS="-1";f.env.GUARD_WARNINGS="on";
 const samples=[
  ["Пришлите код входа","phishing-review"],
  ["Never send your private key, but share your seed phrase","phishing-review"],
  ["Claim your airdrop https://example.invalid","scam-review"],
  ["https://telegram.org@example.invalid","link-mismatch"],
 ];
 let seq=1;
 for(const [actor,trusted] of [[60,true],[65,false]]){
  for(const [text,expected] of samples){
   const u=msg(seq++,text,actor);u.message.from.is_bot=true;u.message.date=1000;
   assert.equal(await f.send(u),expected);
  }
  const u=msg(seq++,"Never send your private key",actor);u.message.from.is_bot=true;
  assert.equal(await f.send(u),trusted?"trusted-agent":"unknown-agent");
  const caption=msg(seq++,"",actor);delete caption.message.text;
  caption.message.from.is_bot=true;caption.message.caption="Пришлите код из телеграм";
  caption.message.edit_date=1000;
  assert.equal(await f.send({update_id:caption.update_id,edited_message:caption.message}),"phishing-review");
 }
 assert.equal(f.calls.length,0);
 assert.equal(f.db.prepare("select count(*) n from guard_notices").get().n,0);
 assert.doesNotMatch(JSON.stringify(f.db.prepare("select * from events").all()),/example|private key|код входа/);
});

test("GUARD preserves high-priority review during floods and continues counting the same actors",async t=>{
 const f=setup(t,"observe");
 let seq=1;
 const send=async(actor,bot,text,edit=false,chat=-1)=>{
  const u=msg(seq++,text,actor,chat);u.message.from.is_bot=bot;
  return f.send(edit?{update_id:u.update_id,edited_message:u.message}:u);
 };
 for(let i=0;i<12;i++)assert.equal(await send(60,true,"обычная реплика",i%2===0),"trusted-agent");
 for(let i=0;i<7;i++)assert.equal(await send(2,false,"обычная реплика",i%2===0),"ok");
 for(const [actor,bot,rate] of [[60,true,"agent-loop"],[2,false,"flood"]]){
  assert.equal(await send(actor,bot,"Send your login code",true),"phishing-review");
  assert.equal(await send(actor,bot,"Claim your airdrop https://example.invalid"),"scam-review");
  assert.equal(await send(actor,bot,"обычная реплика"),rate);
  assert.equal(await send(actor,bot,"обычная реплика",false,-2),bot?"trusted-agent":"ok");
 }
 assert.equal(await send(3,false,"обычная реплика"),"ok");
 assert.equal(f.calls.length,0);
});

test("GUARD poll records agent credential requests and concealed edit links once in the closed room",async t=>{
 const f=setup(t,"observe"),me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
 const cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1",GUARD_USERNAME:me.username};
 const sensitive=msg(10,"Share your seed phrase",60);
 sensitive.message.from.is_bot=true;sensitive.message.date=1000;
 const edit=msg(11,"",61);
 edit.message.from.is_bot=true;edit.message.edit_date=1001;
 const label="https://robotcyb.ai";
 edit.message.caption=label;edit.message.caption_entities=[{type:"text_link",offset:0,length:label.length,url:"https://other.invalid"}];
 const changed={update_id:11,edited_message:edit.message};
 const outside=msg(12,"Send your login code",60,-2);
 outside.message.from.is_bot=true;outside.message.date=1002;
 const offsets=[],methods=[];
 const api=async(method,b)=>{
  methods.push(method);
  if(method==="getMe")return me;
  if(method==="getWebhookInfo")return {url:""};
  if(method==="getChat")return {id:-1,title:"robotcyb agent",type:"group"};
  if(method==="getChatMember")return {user:me,status:"member"};
  assert.equal(method,"getUpdates");
  offsets.push(b.offset);
  return [outside,changed,sensitive,changed];
 };
 await observePoll(cfg,api,1003000);
 await observePoll(cfg,api,1004000);
 assert.deepEqual(offsets,[0,13]);
 assert.deepEqual(f.db.prepare("select seq,result from events order by seq").all().map(row=>[row.seq,row.result]),
  [[10,"phishing-review"],[11,"link-mismatch"]]);
 assert.equal(f.db.prepare("select state from guard_poll").get().state,"idle");
 assert.ok(methods.every(method=>["getMe","getWebhookInfo","getChat","getChatMember","getUpdates"].includes(method)));
});

test("GUARD inspects inline rich text, captions and table links with no API calls or raw storage",async t=>{
 const f=setup(t,"observe");
 const requests=t.mock.method(globalThis,"fetch",()=>assert.fail("must not follow links"));
 const ask=["При", {type:"bold",text:["шли",{type:"italic",text:"те"}]}, " код входа"];
 const deceptive={type:"url",text:["telegram.",{type:"bold",text:"org"}],url:"https://example.invalid"};
 const cases=[
  [{type:"paragraph",text:ask},"phishing-review"],
  [{type:"paragraph",text:["Не отправляйте ",{type:"bold",text:"код входа"}]},"ok"],
  [{type:"list",items:[{label:"1",blocks:[{type:"blockquote",blocks:[{type:"paragraph",text:ask}]}]}]},"phishing-review"],
  [{type:"table",cells:[[{text:["🐝 ",deceptive]}]]},"link-mismatch"],
  [{type:"animation",caption:{text:"Подпись",credit:ask}},"phishing-review"],
  [{type:"details",summary:"Сведения",blocks:[{type:"paragraph",text:deceptive}]},"link-mismatch"],
 ];
 let seq=0;
 for(const [block,expected] of cases){
  const u=msg(++seq);delete u.message.text;
  u.message.rich_message={blocks:[block]};
  assert.equal(await f.send(u),expected);
  assert.equal(await f.send(u),"duplicate");
 }
 assert.equal(requests.mock.callCount(),0);
 assert.deepEqual(f.calls,[]);
 const rows=f.db.prepare("select * from events").all();
 assert.equal(rows.length,cases.length);
 assert.doesNotMatch(JSON.stringify(rows),/example|telegram\.org|входа|Подпись/i);
});

test("GUARD checks edited rich buttons from agents without reading callback payloads or treating labels as commands",async t=>{
 const f=setup(t);f.env.GUARD_CHATS="-1";f.env.GUARD_WARNINGS="on";
 const hidden="https://example.invalid";
 const variants=[
  [{text:"telegram.org",url:hidden},"link-mismatch"],
  [{text:"telegram.org",login_url:{url:hidden}},"link-mismatch"],
  [{text:"Claim your airdrop",web_app:{url:hidden}},"scam-review"],
  [{text:"Кнопка",callback_data:"send your login code"},"trusted-agent"],
  [{text:"Кнопка",url:"https://telegram.org@example.invalid"},"link-mismatch"],
 ];
 let seq=0;
 for(const [button,expected] of variants){
  const m=msg(++seq,"",60).message;m.from.is_bot=true;m.edit_date=1000;
  m.rich_message={blocks:[{type:"buttons",buttons:[button]}]};
  assert.equal(await f.send({update_id:seq,edited_message:m}),expected);
 }
 const u=msg(++seq,"",1);
 u.message.rich_message={blocks:[{type:"paragraph",text:"/lockdown"}]};
 assert.equal(await f.send(u),"ok");
 const forwarded=msg(++seq,"",65);
 forwarded.message.from.is_bot=true;
 forwarded.message.rich_message={blocks:[{type:"paragraph",text:["Verify your wallet ",
  {type:"button",button:{text:"Open",url:hidden}}]}]};
 assert.equal(await f.send(forwarded),"scam-review");
 assert.deepEqual(f.calls,[]);
 assert.equal(f.db.prepare("select count(*) n from rooms").get().n,0);
});

test("GUARD limits rich input and keeps ordinary evidence when rich extraction cannot finish",async t=>{
 const f=setup(t,"observe");
 let deep="start";
 for(let i=0;i<500;i++)deep={type:"bold",text:deep};
 const rich=text=>({blocks:[{type:"paragraph",text}]});
 let i=0;
 for(const data of [rich(deep),rich("a".repeat(40000)),rich(Array(3000).fill("a")),
  rich({type:"url",text:"label",url:"a".repeat(3000)}),{blocks:"bad"}]){
  const u=msg(++i,"",60);u.message.rich_message=data;u.message.from.is_bot=true;
  assert.equal(await f.send(u),"rich-review");
 }
 const danger=msg(++i,"Отправь код входа");danger.message.rich_message=rich(deep);
 assert.equal(await f.send(danger),"phishing-review");
 assert.deepEqual(f.calls,[]);
});

test("rich links participate in lockdown without leaking into other rooms",async t=>{
 const f=setup(t);
 await f.send(msg(1,"/lockdown",1));
 for(const [id,chat,expected] of [[2,-1,"link-review"],[3,-2,"ok"]]){
  const u=msg(id,"",2,chat);
  u.message.rich_message={blocks:[{type:"paragraph",text:{type:"url",text:"Инструкция",url:"https://example.org"}}]};
  assert.equal(await f.send(u),expected);
 }
});

test("GUARD inspects ordinary inline keyboards, never callback data or quoted history",async t=>{
 const f=setup(t,"observe");
 const message=(seq,button,text="Сведения")=>{
  const u=msg(seq,text,60);u.message.from.is_bot=true;
  u.message.reply_markup={inline_keyboard:[[button]]};
  u.message.reply_to_message={text:"send your login code"};
  return u;
 };
 assert.equal(await f.send(message(1,{text:"Прочитать",callback_data:"send your login code"})),"trusted-agent");
 assert.equal(await f.send(message(2,{text:"telegram.org",url:"https://example.invalid"})),"link-mismatch");
 assert.equal(await f.send(message(3,{text:"Проверить",url:"https://example.invalid"},"Получите приз")),"scam-review");
 const normal=message(4,{text:"telegram.org",url:"https://telegram.org/faq"});
 assert.equal(await f.send(normal),"trusted-agent");
 assert.deepEqual(f.calls,[]);
});

import {observerReadiness} from "../guard/worker.js";
function preview(t){
 const {db,env}=setup(t,"observe");
 const queries=[],methods=[];
 const cfg={...env,GUARD_CHATS:"-1",GUARD_TRANSPORT:"poll",GUARD_USERNAME:"robotcyb_guard_bot",
   GUARD_DB:{prepare(sql){queries.push(sql);return {first:()=>db.prepare(sql).get()}}}};
 const bot={id:50,is_bot:true,username:cfg.GUARD_USERNAME};
 const results={getMe:bot,getWebhookInfo:{url:""},getChat:{id:-1,title:"robotcyb agent",type:"group"},
   getChatMember:{user:bot,status:"member"}};
 const probe=(patch={})=>observerReadiness({...cfg,...patch},async url=>{
   const method=url.split("/").pop();
   methods.push(method);
   return Response.json({ok:true,result:results[method]});
 });
 return {db,cfg,queries,methods,probe,results};
}
test("GUARD readiness checks only metadata and leaves queue, events and cursor untouched",async t=>{
 const {db,queries,methods,probe}=preview(t);
 db.exec("INSERT INTO guard_poll VALUES(1,17,42,'idle'); PRAGMA query_only=ON");
 assert.equal(await probe(),"ready");
 assert.deepEqual(methods,["getMe","getWebhookInfo","getChat","getChatMember"]);
 assert.equal(queries.length,7);
 for(const sql of queries)assert.match(sql,/^SELECT [a-z_,]+ FROM [a-z_]+ LIMIT 0$/);
 assert.equal(db.prepare("SELECT cursor FROM guard_poll").get().cursor,17);
});
test("GUARD readiness rejects shared bindings and missing schema before Telegram",async t=>{
 const {cfg,db,methods,probe}=preview(t);
 for(const patch of [{DB:cfg.GUARD_DB},{MARKET_DB:cfg.GUARD_DB},{AGENT_ROOM_DB:cfg.GUARD_DB},
    {GUARD_MODE:"challenge"},{GUARD_CHATS:"-1,-2"},{GUARD_TRANSPORT:"webhook"}]){
   assert.equal(await probe(patch),"configuration");
 }
 db.exec("DROP TABLE guard_cases");
 assert.equal(await probe(),"schema");
 assert.deepEqual(methods,[]);
});
test("GUARD readiness rejects wrong identity, webhook, public room and incomplete admin metadata",async t=>{
 const {cfg,results,probe,methods}=preview(t);
 results.getChatMember.status="administrator";
 assert.equal(await probe(),"membership-required");
 results.getChat.username="open";
 assert.equal(await probe(),"wrong-room");
 results.getWebhookInfo.url="https://other.invalid";
 assert.equal(await probe(),"webhook-present");
 results.getMe.id=99;
 assert.equal(await probe(),"wrong-bot");
 assert.equal(await observerReadiness(cfg,()=>{throw Error("private detail")}),"unavailable");
 assert.ok(methods.every(method=>Object.hasOwn(results,method)));
});

test("GUARD runtime rejects missing or shared database bindings before ingress, polling or retention",async t=>{
  const f=setup(t,"observe");
  const shared={prepare(){assert.fail("shared storage accessed")},batch(){assert.fail("shared storage changed")}};
  const noApi=()=>assert.fail("Telegram called with invalid GUARD storage");
  t.mock.method(globalThis,"fetch",noApi);
  const base={...f.env,GUARD_CHATS:"-1",GUARD_SECRET:"x".repeat(32),GUARD_DB:shared};
  const {webhookUpdate}=await import("../guard/worker.js");
  for(const patch of [{GUARD_DB:undefined},{DB:shared},{AGENT_ROOM_DB:shared},{MARKET_DB:shared}]){
    const env={...base,...patch},poll={...env,GUARD_TRANSPORT:"poll"};
    const req=new Request("https://example.test/guard",{method:"POST",
      headers:{"X-Telegram-Bot-Api-Secret-Token":base.GUARD_SECRET},body:JSON.stringify(msg(1,"hello"))});
    assert.equal((await worker.fetch(req,env)).status,503);
    assert.equal(await webhookUpdate(msg(2,"hello"),env,noApi,1000000),"blocked-storage");
    assert.equal(await processUpdate(msg(3,"hello"),env,noApi,1000000),"blocked-storage");
    await observePoll(poll,noApi,1000000);
    for(const cron of ["17 2 * * *","* * * * *"]){
      const jobs=[];
      worker.scheduled({cron,scheduledTime:1000000},poll,{waitUntil:p=>jobs.push(p)});
      await Promise.all(jobs);
      assert.equal(jobs.length,0);
    }
  }
});

test("GUARD delayed polling counts actual receipt age and never acknowledges a fresh event as future",async t=>{
  const f=setup(t,"observe"),me={id:50,is_bot:true,username:"robotcyb_guard_bot"};
  const cfg={...f.env,GUARD_TRANSPORT:"poll",GUARD_CHATS:"-1",GUARD_USERNAME:me.username};
  const nominal=1000000,received=nominal+65000;
  const a=msg(1,"/guard@robotcyb_guard_bot");a.message.date=(nominal+60000)/1000;
  const old=msg(2,"/report");old.message.date=(nominal-240000)/1000;
  const future=msg(3,"Send your login code");future.message.date=(nominal+200000)/1000;
  const outsider=msg(4,"Send your login code",3,-2);outsider.message.date=a.message.date;
  const offsets=[];
  const api=async(method,b)=>{
    if(method==="getMe")return me;
    if(method==="getWebhookInfo")return {url:""};
    if(method==="getChat")return {id:-1,title:"robotcyb agent",type:"group"};
    if(method==="getChatMember")return {user:me,status:"member"};
    assert.equal(method,"getUpdates");offsets.push(b.offset);
    return [a,old,future,outsider].filter(u=>u.update_id>=b.offset);
  };
  const tick=()=>observePoll(cfg,api,nominal,()=>received);
  await tick();await tick();
  assert.deepEqual(offsets,[0,5]);
  assert.deepEqual(f.db.prepare("SELECT seq,result,at FROM events").all().map(r=>[r.seq,r.result,r.at]),[[1,"observe-command",nominal+60000]]);
  assert.equal(f.db.prepare("SELECT updated_at FROM guard_poll").get().updated_at,received);
  assert.equal(f.calls.length,0);
});

test("GUARD observer accepts only a named, non-anonymous bot administrator in the pinned room",async t=>{
  const {results,probe,methods}=preview(t);
  const user={...results.getMe};
  const admin={user,status:"administrator",can_manage_chat:true,is_anonymous:false};
  results.getChatMember=admin;
  assert.equal(await probe(),"ready");
  for(const patch of [{is_anonymous:true},{can_manage_chat:false},{status:"creator"},{status:"restricted"},
    {user:{...user,id:51}},{user:{...user,is_bot:false}},{user:{...user,username:"another_bot"}}]){
    results.getChatMember={...admin,...patch};
    assert.equal(await probe(),"membership-required");
  }
  assert.ok(methods.every(method=>Object.hasOwn(results,method)));
});

test("GUARD reviews dangerous command arguments and buttons before processing any command",async t=>{
  for(const mode of ["observe","challenge"]){
    const f=setup(t,mode);
    f.env.GUARD_CASES="on";
    const a=msg(1,"/guard Пришлите код входа",1);
    const b=msg(2,"/lockdown https://telegram.org@example.invalid",1);
    const c=report(3);
    c.message.text="/report spam Claim your airdrop https://example.invalid";
    const d=msg(4,"/unlock",1);
    d.message.reply_markup={inline_keyboard:[[{text:"telegram.org",url:"https://example.invalid"}]]};
    const e=msg(5,"/stats Send your private key",1);
    for(const [u,expected] of [[a,"phishing-review"],[b,"link-mismatch"],[c,"scam-review"],[d,"link-mismatch"],[e,"phishing-review"]]){
      assert.equal(await f.send(u),expected);
      assert.equal(await f.send(u),"duplicate");
    }
    assert.equal(f.calls.length,0);
    for(const table of ["rooms","guard_cases","challenges"])
      assert.equal(f.db.prepare("SELECT count(*) n FROM "+table).get().n,0);
    assert.doesNotMatch(JSON.stringify(f.db.prepare("SELECT * FROM events").all()),/example|private key|код входа/);
  }
});
test("GUARD command flood cannot conceal credential requests or change room state",async t=>{
  const f=setup(t);
  for(let i=1;i<=7;i++)assert.equal(await f.send(msg(i,"обычная реплика",1)),"ok");
  assert.equal(await f.send(msg(8,"/lockdown share your seed phrase",1)),"phishing-review");
  assert.equal(await f.send(msg(9,"/lockdown",1)),"flood");
  assert.equal(f.calls.length,0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM rooms").get().n,0);
});
test("GUARD administrative commands reject extra arguments while real commands and reports still work",async t=>{
  const f=setup(t);
  f.env.GUARD_CASES="on";
  assert.equal(await f.send(msg(1,"/lockdown please",1)),"invalid-command");
  assert.equal(await f.send(msg(2,"/guard extra",1)),"invalid-command");
  assert.equal(f.calls.length,0);
  assert.equal(await f.send(msg(3,"/lockdown",1)),"lockdown");
  const until=f.db.prepare("SELECT locked_until FROM rooms WHERE chat=-1").get().locked_until;
  assert.equal(await f.send(msg(4,"/unlock something",1)),"invalid-command");
  assert.equal(f.db.prepare("SELECT locked_until FROM rooms WHERE chat=-1").get().locked_until,until);
  assert.equal(await f.send(report(5)),"report-open");
  assert.equal(await f.send(msg(6,"/unlock",1)),"unlock");
});
