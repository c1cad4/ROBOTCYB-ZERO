import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {agentRoomConfig, classifyAgentRequest, handleRoomAsk, pollBob, MAIN, SCOUT, BOB} from "../src/agent-room.js";
import {sharedChat} from "../src/shared-chat.js";
import {scoutTick} from "../src/scout.js";
const now=Date.UTC(2026,11,19,10);
const room={id:-123,title:"robotcyb agent",type:"group"};
const botIds={[MAIN]:101,[SCOUT]:102,[BOB]:103};
const cfg={chat:room.id,owner:11,people:[11,12],bots:botIds};
const bot=name=>({id:botIds[name],is_bot:true,username:name});
const human=id=>({id,is_bot:false});
const message=(from,text,options={})=>({from,text,chat:room,date:now/1000,message_id:7,...options});
function setup(t,{durable=false}={}){
  const dir=durable?mkdtempSync(join(tmpdir(),"robotcyb-council-")):null;
  const path=dir?join(dir,"room.sqlite"):":memory:";
  let sql=new DatabaseSync(path);
  t.after(()=>{sql.close();if(dir)rmSync(dir,{recursive:true,force:true});});
  for(const name of ["0004_everyday.sql"])
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  sql.exec(readFileSync(new URL("../pilot/agent-room/schema.sql",import.meta.url),"utf8"));
  const stage={prepare(query){const s=sql.prepare(query);return {first:async()=>s.get(),bind(...args){return {first:async()=>s.get(...args),all:async()=>({results:s.all(...args)}),run:async()=>({meta:s.run(...args)})}}}}};
  const env={DB:{prepare(){assert.fail("pilot accessed primary database")}},AGENT_ROOM_CONFIG:JSON.stringify(cfg),AGENT_ROOM_DB:stage};
  let chat=room,owner=11,fail=false,botName=BOB,hook="",updates=[];
  const posts=[],calls=[];
  const api=async(method,body)=>{
    calls.push([method,body]);
    if(method==="getChat")return chat;
    if(method==="getChatAdministrators")return [{status:"creator",user:human(owner)}];
    if(method==="getMe")return bot(botName);
    if(method==="getWebhookInfo")return {url:hook};
    if(method==="getUpdates")return updates.filter(x=>x.update_id>=body.offset);
    if(method==="getChatMember")return {status:"member"};
    if(method==="sendMessage"){
      posts.push(body);
      if(fail)throw Error("accepted but response lost");
      return {message_id:500+posts.length,chat:room};
    }
    assert.fail(method);
  };
  return {env,stage,get sql(){return sql;},restart(){assert.ok(durable);sql.close();sql=new DatabaseSync(path);},
    posts,calls,api,changeChat:c=>chat=c,changeOwner:id=>owner=id,loseResponse:()=>fail=true,
    changeBot:n=>botName=n,changeWebhook:h=>hook=h,setUpdates:u=>updates=u};
}
test("pilot off by default, malformed and shared binding fail closed",t=>{
  const f=setup(t);
  for(const bad of [undefined,"{}",JSON.stringify({...cfg,people:[12]}),JSON.stringify({...cfg,people:[11,11]}),JSON.stringify({...cfg,bots:{...botIds,[SCOUT]:101}}),JSON.stringify({...cfg,chat:8})])
    assert.equal(agentRoomConfig({...f.env,AGENT_ROOM_CONFIG:bad}),null);
  assert.equal(agentRoomConfig({...f.env,AGENT_ROOM_DB:f.env.DB}),null);
  assert.deepEqual(agentRoomConfig(f.env),cfg);
});
test("all six directed bot pairs can reply once in isolated scope",async t=>{
  const f=setup(t);let i=0;
  for(const sender of [MAIN,SCOUT,BOB])for(const target of [MAIN,SCOUT,BOB]){
    if(sender===target)continue;
    const m=message(bot(sender),"/ask@"+target+" Как посчитать запас корма?",{message_id:40+i++});
    await Promise.all([handleRoomAsk(m,f.env,f.api,target,now,async()=>"/ask@robotcyb_bot Ответ https://false.invalid/x"),handleRoomAsk(m,f.env,f.api,target,now,async()=>"Дубль")]);
  }
  assert.equal(f.posts.length,6);
  assert.equal(new Set(f.posts.map(x=>x.reply_parameters.message_id)).size,6);
  assert.ok(f.posts.every(x=>x.chat_id===room.id&&!/[@/]|false.invalid/.test(x.text)));
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM agent_room_attempts WHERE state='confirmed'").get().n,6);
});
test("discussion is explicit; guesses, spoofing, forwards, stale messages and loops do not respond",async t=>{
  const f=setup(t);const text="/ask@"+BOB+" Дай краткое мнение";
  const bad=[
    message(human(99),text),message(bot(BOB),text),message({...bot(SCOUT),id:909},text),
    message({...bot(SCOUT),username:MAIN},text),message(bot(SCOUT),"Просто реплика без команды"),
    message(bot(SCOUT),text,{reply_to_message:{from:bot(BOB)}}),message(bot(SCOUT),text,{forward_origin:{}}),
    message(bot(SCOUT),text,{sender_chat:room}),message(bot(SCOUT),text,{via_bot:bot(MAIN)}),
    message(human(11),text,{date:now/1000-250}),message(human(11),text,{date:now/1000+100}),
    message(human(11),text,{chat:{...room,username:"public"}}),message(human(11),text,{chat:{...room,id:-9}}),
    message(human(11),text,{is_topic_message:true,message_thread_id:17}),
    message(human(11),"/ask@"+SCOUT+" Соседняя команда"),
  ];
  for(const m of bad)assert.equal(await handleRoomAsk(m,f.env,f.api,BOB,now),false);
  assert.equal(f.calls.length,0);
});
test("both real roles are permitted to talk to a bot; a mention or reply cannot broadcast",t=>{
  const name=BOB,mention="@"+name, m=message(human(11),"Скажи "+mention+" три слова",{entities:[{type:"mention",offset:6,length:mention.length}]});
  for(const id of [11,12])assert.equal(classifyAgentRequest({...m,from:human(id)},cfg,name,now).q,"Скажи три слова");
  assert.equal(classifyAgentRequest({...m,entities:[...m.entities,...m.entities]},cfg,name,now),null);
  assert.deepEqual(classifyAgentRequest(message(human(12),"Что дальше?",{reply_to_message:message(bot(name),"План")} ),cfg,name,now),
    {q:"Что дальше?",context:"План"});
});
test("public or transferred room is blocked; permissions rechecked just before the reply",async t=>{
  const f=setup(t);const m=message(human(11),"/ask@"+BOB+" Сделай черновик");
  f.changeOwner(55);
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=>assert.fail("wrong owner"));
  f.changeOwner(11);
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=>{f.changeChat({...room,active_usernames:["now-public"]});return "ответ";});
  assert.equal(f.posts.length,0);
});
test("lost answer is unknown and does not send twice",async t=>{
  const f=setup(t);const m=message(human(11),"/ask@"+BOB+" Делай черновик");
  f.loseResponse();
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=>"Ответ");
  await handleRoomAsk(m,{...f.env},f.api,BOB,now+1000,async()=>"Повтор");
  assert.equal(f.posts.length,1);
  assert.equal(f.sql.prepare("SELECT state FROM agent_room_attempts").get().state,"unknown");
});
test("incoming burst is bounded per recipient",async t=>{
  const f=setup(t);
  for(let i=1;i<=12;i++)await handleRoomAsk(message(human(11),"/ask@"+SCOUT+" Короткий вопрос",{message_id:i}),f.env,f.api,SCOUT,now,async()=>"Один ответ");
  assert.equal(f.posts.length,8);
});
test("owner can use council without the global allowlist; ordinary account receives denial",async t=>{
  const f=setup(t),run=(m)=>sharedChat({message:m},f.env,f.api,[],now);
  await run(message(human(12),"/council@robotcyb_bot"));
  assert.match(f.posts[0].text,/администратор/);
  await run(message(human(11),"/council@robotcyb_bot",{message_id:8}));
  assert.match(f.posts[1].text,/robotcyb_scout_bot, robotcyb_bob_bot/);
  await run(message(human(11),"/council@robotcyb_bot вопрос Где проверить релиз?",{message_id:9}));
  const orders=f.posts.slice(2);
  assert.deepEqual(orders.map(x=>x.text.split(" ")[0]),["/ask@"+SCOUT,"/ask@"+BOB]);
  const answer=(name,id,i,text)=>run(message(bot(name),text,{message_id:i,reply_to_message:message(bot(MAIN),orders[id-503].text,{message_id:id})}));
  await answer(SCOUT,503,15,"Проверить у автора SDK");
  await answer(SCOUT,503,15,"Переписанный результат");
  await answer(BOB,504,16,"Черновик готов");
  assert.equal(f.posts.length,5);
  assert.match(f.posts.at(-1).text,/Ответили 2 из 2/);
  assert.match(f.posts.at(-1).text,/Черновик готов/);
  assert.doesNotMatch(f.posts.at(-1).text,/Переписанный/);
});
test("BOB polls only if identity matches and there is no competing webhook",async t=>{
  const f=setup(t);
  f.setUpdates([{update_id:41,message:message(bot(SCOUT),"/ask@"+BOB+" Дай короткий черновик")}]);
  f.changeWebhook("https://example.com");
  await pollBob(f.env,f.api,now);
  assert.ok(!f.calls.some(c=>c[0]==="getUpdates"));
  f.changeWebhook("");
  await pollBob(f.env,f.api,now);
  await pollBob(f.env,f.api,now);
  assert.equal(f.posts.length,1);
  assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get().next_update,42);
});
test("SCOUT uses its existing consumer for a real BOB command and preserves legacy scope",async t=>{
  const f=setup(t);
  f.changeBot(SCOUT);
  f.setUpdates([{update_id:14,message:message(bot(BOB),"/ask@"+SCOUT+" Проверь тему")}]);
  const env={...f.env,DB:f.stage,AGENT_ROOM_DB:{...f.stage},TELEGRAM_BOT_TOKEN:"101:synthetic"};
  await scoutTick(env,f.api,[],now);
  await scoutTick(env,f.api,[],now);
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].reply_parameters.message_id,7);
});
test("SCOUT retries isolated pre-claim transport failure and orders updates without duplicates",async t=>{
  const f=setup(t);
  f.changeBot(SCOUT);
  const a={update_id:14,message:message(bot(BOB),"/ask@"+SCOUT+" Проверь тему",{message_id:7})};
  const b={update_id:15,message:message(human(12),"/ask@"+SCOUT+" Второй вопрос",{message_id:8})};
  f.setUpdates([b,a,a]);
  const env={...f.env,DB:f.stage,AGENT_ROOM_DB:{...f.stage},TELEGRAM_BOT_TOKEN:"101:synthetic"};
  let fail=true;
  const api=async(method,body)=>{
    if(method==="getChat"&&fail)throw Error("temporary transport failure");
    return f.api(method,body);
  };
  await assert.rejects(scoutTick(env,api,[],now),/temporary transport failure/);
  assert.equal(f.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-offset-v1'").get(),undefined);
  assert.equal(f.posts.length,0);
  fail=false;
  await scoutTick(env,api,[],now);
  await scoutTick(env,api,[],now);
  assert.deepEqual(f.posts.map(x=>x.reply_parameters.message_id),[7,8]);
  assert.equal(f.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-offset-v1'").get().content,"16");
});
for(const lost of [false,true])test("SCOUT restart after failed cursor write, receipt "+(lost?"unknown":"confirmed"),async t=>{
  const f=setup(t,{durable:true}),primary=setup(t,{durable:true});
  f.changeBot(SCOUT);
  f.setUpdates([{update_id:74,message:message(bot(BOB),"/ask@"+SCOUT+" Проверь тему",{message_id:70})}]);
  if(lost)f.loseResponse();
  let fault=true;
  const env={...f.env,TELEGRAM_BOT_TOKEN:"101:fixture",DB:{prepare(sql){
    if(fault&&sql.includes("VALUES(?,0,-101,")){fault=false;throw Error("cursor write failure");}
    return primary.stage.prepare(sql);
  }}};
  const cursor=()=>primary.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-offset-v1'").get()?.content;
  await assert.rejects(scoutTick(env,f.api,[],now),/cursor write failure/);
  assert.equal(cursor(),undefined);
  assert.equal(f.posts.length,1);
  f.restart();primary.restart();
  await Promise.all(Array.from({length:5},()=>scoutTick(env,f.api,[],now+1000)));
  assert.equal(cursor(),"75");
  assert.equal(f.posts.length,1);
  assert.deepEqual(f.sql.prepare("SELECT state FROM agent_room_attempts WHERE receiver=?").all(SCOUT).map(r=>r.state),[lost?"unknown":"confirmed"]);
});

test("a reserved room cannot route SCOUT to the public topic if the binding is absent",async t=>{
  const f=setup(t);
  f.changeBot(SCOUT);
  const topic={chat:{...room,type:"supergroup",username:"robotcyb"},is_topic_message:true,message_thread_id:2670};
  f.setUpdates([{update_id:75,message:message(human(11),"/ask@"+SCOUT+" Проверь тему",topic)}]);
  const env={...f.env,DB:f.stage,AGENT_ROOM_DB:undefined,TELEGRAM_BOT_TOKEN:"101:fixture"};
  await scoutTick(env,f.api,["11"],now);
  assert.deepEqual(f.calls.map(([method])=>method),["getMe","getUpdates"]);
  assert.equal(f.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-offset-v1'").get().content,"76");
});
test("Telegram webhook entry rejects unauthenticated calls and accepts both verified roles",async t=>{
  const f=setup(t);
  const {default:worker}=await import("../src/worker.js");
  const env={...f.env,TELEGRAM_WEBHOOK_SECRET:"fixture-webhook-secret",TELEGRAM_BOT_TOKEN:"101:fixture",PILOT_USER_IDS:"91"};
  t.mock.method(globalThis,"fetch",async (address,init)=>{
    assert.match(String(address),/^https:\/\/api\.telegram\.org\/bot101:fixture\//);
    const method=String(address).split("/").at(-1);
    return Response.json({ok:true,result:await f.api(method,JSON.parse(init.body))});
  });
  const call=(i,auth=true)=>worker.fetch(new Request("https://pilot.invalid/telegram",{
    method:"POST",headers:auth?{"X-Telegram-Bot-Api-Secret-Token":"fixture-webhook-secret"}:{},
    body:JSON.stringify({update_id:i,message:message(human(i===1?11:12),"/ask@robotcyb_bot Тест вопроса",{date:Math.floor(Date.now()/1000),message_id:i})}),
  }),env);
  assert.equal((await call(1,false)).status,403);
  assert.equal((await call(1)).status,200);
  assert.equal((await call(2)).status,200);
  assert.equal(f.posts.length,2);
  assert.deepEqual(f.posts.map(x=>x.reply_parameters.message_id),[1,2]);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM agent_room_attempts WHERE state='confirmed'").get().n,2);
});
test("SCOUT relays to BOB when the direct Telegram pair is unavailable; one 2/2 summary",async t=>{
  const f=setup(t);
  const {recordRelayedCouncil}=await import("../src/council.js");
  const relayed=[];
  const scoutApi=async(method,body)=>{
    if(method==="sendMessage")relayed.push(body);
    return f.api(method,body);
  };
  const run=m=>sharedChat({message:m},f.env,f.api,[],now,scoutApi);
  await run(message(human(11),"/council@robotcyb_bot вопрос Как проверить датчик температуры?",{message_id:11}));
  assert.equal(relayed.length,1);
  assert.match(relayed[0].text,/^\/ask@robotcyb_bob_bot .* \[room-round:[a-f0-9]{32}\]$/u);
  const m=message(bot(SCOUT),relayed[0].text,{message_id:999});
  const data=classifyAgentRequest(m,cfg,BOB,now);
  assert.equal(data.q,"Как проверить датчик температуры?");
  assert.equal(data.council,true);
  const scout=classifyAgentRequest(message(bot(MAIN),f.posts[0].text),cfg,SCOUT,now);
  assert.deepEqual(scout,{q:data.q,context:"",council:true});
  assert.equal(classifyAgentRequest(message(human(11),f.posts[0].text),cfg,SCOUT,now).council,undefined);
  assert.ok(data.relay);
  assert.equal(await recordRelayedCouncil(f.stage,null,f.api,cfg,data,"Нет квитанции",777,now),false);
  await run(message(bot(SCOUT),"Сверить эталонный термометр",{message_id:32,
    reply_to_message:message(bot(MAIN),f.posts[0].text,{message_id:501})}));
  const observe=(p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now);
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=> "Черновик: один замер вместе с эталоном",cfg,observe);
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=> "Повтор",cfg,observe);
  assert.equal(f.posts.length,4);
  assert.match(f.posts[2].text,/^BOB/);
  assert.match(f.posts[3].text,/Доставлено: 2 из 2. Роли: 0 из 2/);
  assert.doesNotMatch(f.posts[3].text,/Черновик: один замер/);
  assert.match(f.posts[3].text,/Не хватает подтверждённых данных/);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM everyday_items WHERE message_id=-9 AND due_at IS NOT NULL").get().n,0);
});

test("isolated council sends different model instructions and leaves a single safe decision",async t=>{
  const f=setup(t), calls=[];
  const wrong="Исследуйте спрос в интернет-магазине. После 500 заказов расширяйтесь.";
  const env={...f.env,AI:{async run(_model,input){
    calls.push(input.messages[0].content);
    if(input.messages[0].content.includes("исследователь подтверждённого спроса"))
      return {response:'{"axis":"repeat"}'};
    if(input.messages[0].content.includes("Предыдущий ответ не подходит"))
      return {response:'{"axis":"delivery"}'};
    return {response:wrong};
  }}};
  const {recordRelayedCouncil}=await import("../src/council.js");
  const relayed=[];
  const scoutApi=async(method,body)=>{
    if(method==="sendMessage")relayed.push(body);
    return f.api(method,body);
  };
  const run=m=>sharedChat({message:m},env,f.api,[],now,scoutApi);
  await run(message(human(11),"/council@robotcyb_bot вопрос Как проверить спрос на доставку наборов?",{message_id:11}));
  const mainAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
  await handleRoomAsk(mainAsk,env,f.api,SCOUT,now);
  await run(message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:mainAsk}));
  const bobAsk=message(bot(SCOUT),relayed[0].text,{message_id:502});
  const observe=(p,text,id)=>recordRelayedCouncil(f.stage,env.AI,f.api,cfg,p,text,id,now);
  await handleRoomAsk(bobAsk,env,f.api,BOB,now,undefined,cfg,observe);
  await handleRoomAsk(bobAsk,env,f.api,BOB,now,undefined,cfg,observe);
  assert.match(calls[0],/исследователь подтверждённого спроса/);
  assert.match(calls[1],/проверяющий расходы и риски/);
  assert.match(calls[2],/Предыдущий ответ не подходит/);
  assert.equal(calls.length,3);
  assert.equal(f.posts.filter(x=>x.text.startsWith("BOB ·")).length,1);
  assert.match(f.posts.find(x=>x.text.startsWith("BOB ·")).text,/стоимость доставки/);
  assert.equal(f.posts.filter(x=>x.text.startsWith("Доставлено:")).length,1);
  assert.match(f.posts.at(-1).text,/Доставлено: 2 из 2. Роли: 2 из 2/);
  assert.match(f.posts.at(-1).text,/Рекомендация: Не хватает подтверждённых данных/);
  assert.match(f.posts.at(-1).text,/Следующий шаг/);
  assert.ok(f.posts.every(x=>!x.text.includes("500 заказов")));
});

test("isolated council after restart: both reply orders, concurrent duplicates and one decision",async t=>{
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  for(const bobFirst of [true,false]){
    const f=setup(t);
    const relayed=[];
    const link=async(method,body)=>{
      if(method==="sendMessage")relayed.push(body);
      return f.api(method,body);
    };
    const ai={run:async (_model,input)=>({response:input.messages[0].content.includes("проверяющий расходы")?'{"axis":"unsold"}':'{"axis":"commitment"}'})};
    const make=()=>({...f.env,AI:ai});
    const run=(m,at=now)=>sharedChat({message:m},make(),f.api,[],at,link);
    await run(message(human(11),"/council@robotcyb_bot вопрос Как проверить спрос на доставку наборов?",{message_id:11}));
    const scoutAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
    const bobAsk=message(bot(SCOUT),relayed[0].text,{message_id:502});
    await handleRoomAsk(scoutAsk,make(),f.api,SCOUT,now);
    const scoutResponse=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:scoutAsk});
    const bob=()=>handleRoomAsk(bobAsk,make(),f.api,BOB,now,undefined,cfg,
      (p,text,id)=>recordRelayedCouncil(f.stage,ai,f.api,cfg,p,text,id,now));
    if(bobFirst){await bob();await Promise.all([run(scoutResponse),run(scoutResponse)]);}
    else{await run(scoutResponse);await Promise.all([bob(),bob()]);}
    await expireCouncils(f.stage,now+360000,f.api,["11"]);
    assert.equal(f.posts.filter(x=>x.text.startsWith("BOB ·")).length,1);
    assert.equal(f.posts.filter(x=>x.text.startsWith("SCOUT ·")).length,1);
    assert.equal(f.posts.filter(x=>x.text.startsWith("Доставлено: 2 из 2. Роли: 2 из 2")).length,1);
  }
});

test("cancelled isolated council never emits a decision from late replies",async t=>{
  const f=setup(t);
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  const link=async(method,body)=>f.api(method,body);
  const run=m=>sharedChat({message:m},f.env,f.api,[],now,link);
  await run(message(human(11),"/council@robotcyb_bot вопрос Как проверить план?",{message_id:11}));
  const mainAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
  const bobAsk=message(bot(SCOUT),f.posts[1].text,{message_id:502});
  await run(message(human(11),"/council@robotcyb_bot стоп",{message_id:12}));
  await run(message(bot(SCOUT),"SCOUT · Запоздалый ответ",{message_id:30,reply_to_message:mainAsk}));
  await handleRoomAsk(bobAsk,f.env,f.api,BOB,now,undefined,cfg,
    (p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now));
  await expireCouncils(f.stage,now+360000,f.api,["11"]);
  assert.equal(f.posts.filter(x=>x.text.startsWith("Доставлено:")).length,0);
  assert.equal(f.posts.filter(x=>x.text==="Обсуждение остановлено.").length,1);
});

test("live G2 through Telegram adapter: farm checks stay useful with missing model binding",async t=>{
  const f=setup(t);
  const {recordRelayedCouncil}=await import("../src/council.js");
  const link=async(method,body)=>f.api(method,body);
  const run=m=>sharedChat({message:m},f.env,f.api,[],now,link);
  await run(message(human(11),"/council@robotcyb_bot вопрос Как проверить спрос на яйца перед увеличением до 200 несушек? Проба на 14 дней.",{message_id:11}));
  const mainAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
  const bobAsk=message(bot(SCOUT),f.posts[1].text,{message_id:502});
  await handleRoomAsk(mainAsk,f.env,f.api,SCOUT,now);
  await run(message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:mainAsk}));
  const bob=()=>handleRoomAsk(bobAsk,f.env,f.api,BOB,now,undefined,cfg,
    (p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now));
  await Promise.all([bob(),bob()]);
  assert.equal(f.posts.length,5);
  assert.match(f.posts[2].text,/SCOUT · Спрос.*подтверждённ.*десятк/iu);
  assert.match(f.posts[3].text,/BOB · Расходы.*рублей на десяток/iu);
  assert.match(f.posts[4].text,/Роли: 2 из 2/);
  assert.match(f.posts[4].text,/Следующий шаг/);
});

test("live QR1 regression through Telegram adapters: both quality roles work without a model",async t=>{
  const f=setup(t);
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  const run=m=>sharedChat({message:m},{...f.env},f.api,[],now,f.api);
  const question="Как проверить, что QR-наклейки читаются после термопечати? SCOUT: как замерить долю успешных сканирований с разных телефонов. BOB: как замерить брак и расход этикеток на один годный отпечаток. Не выдумывай измеренные цифры или порог решения. Тест QR1.";
  const humanRequest=message(human(11),"/council@robotcyb_bot вопрос "+question,{message_id:11});
  await Promise.all([run(humanRequest),run(humanRequest)]);
  assert.equal(f.posts.length,2);
  const scoutAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
  const bobAsk=message(bot(SCOUT),f.posts[1].text,{message_id:502});
  await handleRoomAsk(scoutAsk,f.env,f.api,SCOUT,now);
  const scoutReply=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:scoutAsk});
  const bob=()=>handleRoomAsk(bobAsk,f.env,f.api,BOB,now,undefined,cfg,
    (p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now));
  await Promise.all([run(scoutReply),run(scoutReply),bob(),bob()]);
  await expireCouncils(f.stage,now+360000,f.api,["11"]);
  assert.equal(f.posts.length,5);
  assert.match(f.posts[2].text,/SCOUT · Качество.*доля успешных попыток/iu);
  assert.match(f.posts[3].text,/BOB · Брак и потери.*доля брака/iu);
  const decisions=f.posts.filter(x=>x.text.startsWith("Доставлено:"));
  assert.equal(decisions.length,1);
  assert.match(decisions[0].text,/Доставлено: 2 из 2. Роли: 2 из 2/);
  assert.doesNotMatch(decisions[0].text,/расширени|ферм|несуш/iu);
});


for(const mode of ["human first","scheduler race","lost summary receipt"]){
  test("expired room round survives SQLite restart: "+mode,async t=>{
    const f=setup(t,{durable:true});
    const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
    const api=async(method,body)=>{
      const result=await f.api(method,body);
      if(mode==="lost summary receipt" && method==="sendMessage" && body.text.startsWith("Доставлено:"))
        throw Error("Telegram accepted the summary, response lost");
      return result;
    };
    const run=(m,at=now)=>sharedChat({message:m},{...f.env},api,[],at,api);
    const question=(text,id)=>message(human(11),"/council@robotcyb_bot вопрос "+text,{message_id:id});
    await run(question("Как замерить долю успешных сканирований QR?",11));
    const scoutAsk=message(bot(MAIN),f.posts[0].text,{message_id:501});
    const bobAsk=message(bot(SCOUT),f.posts[1].text,{message_id:502});
    await handleRoomAsk(scoutAsk,f.env,api,SCOUT,now);
    const scoutReply=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:scoutAsk});
    await Promise.all([run(scoutReply),run(scoutReply)]);
    f.restart();
    const later=now+901000, scheduler=()=>expireCouncils(f.stage,later,api,["11"]);
    const next=question("Как измерить задержку загрузки страницы?",20);
    const p=classifyAgentRequest(bobAsk,cfg,BOB,now);
    assert.ok(p.relay);
    // Model a delayed worker that already holds an acknowledged Telegram
    // receipt. An unrelated or stale reply must not cross round boundaries.
    f.sql.prepare("INSERT INTO agent_room_attempts VALUES(?,?,?,?,?,?)")
      .run(room.id,BOB,bobAsk.message_id,now,"confirmed",504);
    const lateBob=async()=>assert.equal(
      await recordRelayedCouncil(f.stage,null,api,cfg,p,"Брак и потери",504,later),false);
    if(mode==="scheduler race")await Promise.all([run(next,later),run(next,later),scheduler(),scheduler()]);
    else await run(next,later);
    // The old correlated reply and redelivery cannot mutate the next round.
    await Promise.all([run(scoutReply,later),lateBob(),run(next,later),scheduler()]);
    f.restart();
    await scheduler();
    const decisions=f.posts.filter(x=>x.text.startsWith("Доставлено:"));
    assert.equal(decisions.length,1);
    assert.match(decisions[0].text,/Доставлено: 1 из 2. Роли: 1 из 2/);
    assert.match(decisions[0].text,/SCOUT: Качество/);
    assert.doesNotMatch(decisions[0].text,/расширени|ферм|несуш/iu);
    assert.equal(f.posts.filter(x=>x.text.startsWith("/ask@")&&x.text.includes("задержку загрузки")).length,2);
    const stored=JSON.parse(f.sql.prepare("SELECT content FROM everyday_items WHERE message_id=-9").get().content);
    assert.equal(stored.round.question,"Как измерить задержку загрузки страницы?");
    assert.deepEqual(stored.round.answers,[null,null]);
  });
}

test("live R1 through the isolated Telegram adapters: CPU and RAM plus latency in milliseconds",async t=>{
  const f=setup(t,{durable:true});
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  const question="Как сравнить скорость загрузки двух версий сайта? SCOUT: как замерить задержку загрузки в миллисекундах. BOB: как замерить расход CPU и памяти при одинаковой нагрузке. Не выдумывай результаты или порог решения. Тест R1.";
  const m=message(human(11),"/council@robotcyb_bot вопрос "+question,{message_id:11});
  const run=m=>sharedChat({message:m},{...f.env},f.api,[],now,f.api);
  await Promise.all([run(m),run(m)]);
  const [toScout,toBob]=f.posts.map((x,i)=>message(bot(i===0?MAIN:SCOUT),x.text,{message_id:501+i}));
  assert.ok(toScout&&toBob);
  await handleRoomAsk(toScout,f.env,f.api,SCOUT,now);
  const scoutReply=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:toScout});
  f.restart();
  const onBob=(p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now);
  const bob=()=>handleRoomAsk(toBob,{...f.env},f.api,BOB,now,undefined,cfg,onBob);
  await Promise.all([run(scoutReply),run(scoutReply),bob(),bob()]);
  await expireCouncils(f.stage,now+360000,f.api,["11"]);
  assert.equal(f.posts.length,5);
  assert.match(f.posts[2].text,/SCOUT · Скорость.*миллисекундах/u);
  assert.match(f.posts[3].text,/BOB · Ресурсы.*CPU.*%.*RAM.*МиБ/u);
  assert.match(f.posts[4].text,/Доставлено: 2 из 2\. Роли: 2 из 2/u);
  assert.match(f.posts[4].text,/Не хватает подтверждённых данных/u);
  assert.doesNotMatch(f.posts[4].text,/расширени|ферм|несуш/iu);
});

test("synthetic farm council: two roles, replay and restart, one read-only result",async t=>{
  const f=setup(t,{durable:true});
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  const question="Учёт яиц за 7 дней: 15, 14, 0, пропуск, 16, 15, 17.";
  const m=message(human(11),"/council@robotcyb_bot вопрос "+question,{message_id:11});
  const run=m=>sharedChat({message:m},{...f.env},f.api,[],now,f.api);
  await Promise.all([run(m),run(m)]);
  const [toScout,toBob]=f.posts.map((x,i)=>message(bot(i===0?MAIN:SCOUT),x.text,{message_id:501+i}));
  assert.ok(toScout&&toBob);
  await handleRoomAsk(toScout,f.env,f.api,SCOUT,now);
  const scoutReply=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:toScout});
  f.restart();
  const onBob=(p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now);
  const bob=()=>handleRoomAsk(toBob,{...f.env},f.api,BOB,now,undefined,cfg,onBob);
  await Promise.all([run(scoutReply),run(scoutReply),bob(),bob()]);
  await expireCouncils(f.stage,now+360000,f.api,["11"]);
  assert.equal(f.posts.length,5);
  assert.match(f.posts[2].text,/SCOUT · Полнота.*Дни с нулём: 3.*Дни без данных: 4/u);
  assert.match(f.posts[3].text,/BOB · Расчёт.*77 яиц/u);
  assert.match(f.posts[4].text,/Доставлено: 2 из 2\. Роли: 2 из 2/u);
  assert.match(f.posts[4].text,/Итог: 77 яиц за 6 из 7 дней/u);
  assert.equal(f.posts.filter(x=>x.text.includes("Итог: 77 яиц")).length,1);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM everyday_items WHERE message_id<>-9").get().n,0);
});

test("ordinary room member cannot start a council or read another owner's memory",async t=>{
  const f=setup(t);
  const run=(text,id)=>sharedChat({message:message(human(12),text,{message_id:id})},f.env,f.api,[],now,f.api);
  await run("/council@robotcyb_bot вопрос Где проверить выпуск?",41);
  assert.match(f.posts[0].text,/администратор/u);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM everyday_items").get().n,0);
  const modelInputs=[];
  f.env.AI={run:async(_,x)=>{modelInputs.push(x);return {response:"Чужая память недоступна"};}};
  for(const [text,id] of [["/memory@robotcyb_bot",42],["/export_data@robotcyb_bot",43]])await run(text,id);
  assert.equal(modelInputs.length,0);
  assert.equal(f.posts.length,1);
});
test("GUARD live questions use the correct labelled denominator despite Telegram slash filtering",async t=>{
  const f=setup(t);
  for(const [name,q,expected] of [
    [SCOUT,"Как измерить долю обнаруженного спама в тесте GUARD?",/на все размеченные спам-сообщения, включая пропущенные/],
    [BOB,"Как посчитать долю ложных срабатываний GUARD на обычных сообщениях?",/на все размеченные обычные сообщения/]
  ]){
    const req=message(human(12),"/ask@"+name+" "+q);
    await handleRoomAsk(req,f.env,f.api,name,now);
    const reply=f.posts.at(-1).text;
    assert.match(reply,expected);
    assert.match(reply,/нулевом знаменателе/);
    assert.doesNotMatch(reply,/[@/]/);
  }
  assert.equal(f.posts.length,2);
});
test("GUARD observes a complete three-agent moderation council with duplicates and SQLite restart",async t=>{
  const f=setup(t,{durable:true});
  const {recordRelayedCouncil,expireCouncils}=await import("../src/council.js");
  const {processUpdate}=await import("../guard/worker.js");
  const db=new DatabaseSync(":memory:");t.after(()=>db.close());
  db.exec(readFileSync(new URL("../guard/schema.sql",import.meta.url),"utf8"));
  const guard={GUARD_MODE:"observe",GUARD_CHATS:String(room.id),GUARD_TRUSTED_IDS:Object.values(botIds).join(","),
    GUARD_DB:{prepare(sql){const stmt=db.prepare(sql);return {bind(...v){return {first:()=>stmt.get(...v),run:async()=>({meta:stmt.run(...v)})}}}}}};
  const run=m=>sharedChat({message:m},f.env,f.api,[],now,f.api);
  const request=message(human(11),"/council@robotcyb_bot вопрос Как проверить антиспам GUARD?",{message_id:11});
  await Promise.all([run(request),run(request)]);
  const [toScout,toBob]=f.posts.map((x,i)=>message(bot(i===0?MAIN:SCOUT),x.text,{message_id:501+i}));
  await handleRoomAsk(toScout,f.env,f.api,SCOUT,now);
  const scoutReply=message(bot(SCOUT),f.posts[2].text,{message_id:503,reply_to_message:toScout});
  f.restart();
  const onBob=(p,text,id)=>recordRelayedCouncil(f.stage,null,f.api,cfg,p,text,id,now);
  const bob=()=>handleRoomAsk(toBob,f.env,f.api,BOB,now,undefined,cfg,onBob);
  await Promise.all([run(scoutReply),run(scoutReply),bob(),bob()]);
  await expireCouncils(f.stage,now+360000,f.api,["11"]);
  assert.equal(f.posts.length,5);
  assert.match(f.posts[4].text,/Роли: 2 из 2/);
  assert.match(f.posts[4].text,/среди всех спам-сообщений/);
  assert.match(f.posts[4].text,/среди всех обычных/);
  const send=()=>assert.fail("observer tried to call Telegram");
  for(const entry of [request,toScout,toBob,scoutReply,message(bot(BOB),f.posts[3].text,{message_id:504}),message(bot(MAIN),f.posts[4].text,{message_id:505})]){
    const update={update_id:entry.message_id,message:entry};
    assert.equal(await processUpdate(update,guard,send,now),entry.from.is_bot?"trusted-agent":"ok");
    assert.equal(await processUpdate(update,guard,send,now),"duplicate");
  }
  assert.equal(db.prepare("SELECT count(*) n FROM events").get().n,6);
  assert.equal(db.prepare("SELECT count(*) n FROM events WHERE result='trusted-agent'").get().n,5);
});

test("closed group owner opt-in schedules three Sunday slots and records exactly one confirmed digest",async t=>{
  const f=setup(t),{deliverSocial,newsDeliveryStatus}=await import("../src/social.js");
  const {scopedRoomApi}=await import("../src/agent-room.js");
  const start=Date.UTC(2026,11,19,21),h=3600000;
  const run=(text,from=human(11))=>sharedChat({message:message(from,text)},f.env,f.api,[],start);
  await run("/social дайджест ии",human(12));
  await run("/social дайджест ии",bot(BOB));
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items WHERE message_id=-8").get().n,0);
  await run("/social активно идеи"); // no unbounded social modes in private pilot
  await run("/social дайджест ии");
  const api=scopedRoomApi(f.api,cfg),source=async(_c,time)=>({id:Math.floor(time/h),q:"Тестовый релиз"});
  const tick=time=>deliverSocial(f.stage,time,api,["11"],undefined,source,cfg);
  await Promise.all([tick(start+h),tick(start+h)]);
  await tick(start+6*h);
  await Promise.all([tick(start+12*h),tick(start+12*h)]);
  const posts=f.posts.filter(p=>p.text.startsWith("🟢 RobotCYB · "));
  assert.equal(posts.length,3);
  assert.ok(posts.every(p=>p.chat_id===room.id&&!p.message_thread_id));
  const stats=await newsDeliveryStatus(f.stage,room.id);
  assert.deepEqual(stats.sunday,{slot:start+12*h,state:"confirmed"});
  assert.deepEqual(stats.daily,{slot:start+6*h,state:"confirmed"});
  await run("/social стоп");
  await tick(start+25*h);
  assert.equal(f.posts.filter(p=>p.text.startsWith("🟢 RobotCYB · ")).length,3);
});

test("closed group news checks owner again, records absent sources, and isolates other rooms",async t=>{
  const f=setup(t),{deliverSocial,newsDeliveryStatus}=await import("../src/social.js");
  const {scopedRoomApi}=await import("../src/agent-room.js");
  const start=Date.UTC(2026,11,19,21),h=3600000;
  await sharedChat({message:message(human(11),"/social дайджест ии")},f.env,f.api,[],start);
  const api=scopedRoomApi(f.api,cfg);
  const tick=(time,source)=>deliverSocial(f.stage,time,api,["11"],undefined,source,cfg);
  await tick(start+h,async()=>null);
  assert.equal((await newsDeliveryStatus(f.stage,room.id)).daily.state,"no-source-or-release");
  f.changeOwner(12);
  await tick(start+6*h,async()=>assert.fail("unauthorized source fetch"));
  assert.equal((await newsDeliveryStatus(f.stage,room.id)).daily.state,"not-authorized");
  f.changeOwner(11);
  await tick(start+12*h,async()=>({id:9001,q:"fixture"}));
  assert.equal((await newsDeliveryStatus(f.stage,room.id)).sunday.state,"confirmed");
  assert.equal(await api("sendMessage",{chat_id:-999,text:"wrong chat"}),undefined);
  assert.equal(f.posts.filter(p=>p.text.startsWith("🟢 RobotCYB · ")).length,1);
});

test("all agents react only to claimed confirmed requests, with a scope and settings check",async t=>{
  const f=setup(t),reactions=[];
  const api=async(method,body)=>{
    if(method==="setMessageReaction"){reactions.push(body);return true;}
    return f.api(method,body);
  };
  const env={...f.env,AGENT_ROOM_REACTIONS:"on"};
  for(const [i,target] of [MAIN,SCOUT,BOB].entries()){
    const m=message(i===0?human(11):bot(MAIN),"/ask@"+target+" Спасибо!",{message_id:40+i});
    await Promise.all([handleRoomAsk(m,env,api,target,now,async()=>"Пожалуйста!"),handleRoomAsk(m,env,api,target,now,async()=>"Повтор")]);
  }
  assert.equal(reactions.length,3);
  assert.equal(new Set(reactions.map(r=>r.reaction[0].emoji)).size,3);
  assert.ok(reactions.every(r=>r.chat_id===room.id));
  const m=message(human(11),"/ask@"+MAIN+" Готово!",{message_id:44});
  await handleRoomAsk(m,{...env,TELEGRAM_REACTIONS:"off"},api,MAIN,now,async()=>"Да");
  f.loseResponse();
  await handleRoomAsk({...m,message_id:45},env,api,MAIN,now,async()=>"Да");
  assert.equal(reactions.length,3);
});

test("room receipt retention distinguishes old unresolved claims and excludes other groups",async t=>{
  const f=setup(t),{maintainAgentRoom,roomDeliveryStatus}=await import("../src/agent-room.js");
  const insert=f.sql.prepare("INSERT INTO agent_room_attempts VALUES(?,?,?,?,?,?)");
  insert.run(room.id,MAIN,1,now-301000,"started",null);
  insert.run(room.id,MAIN,2,now-1000,"confirmed",10);
  insert.run(room.id,SCOUT,3,now-8*86400000,"confirmed",20);
  insert.run(-999,MAIN,4,now-8*86400000,"started",null);
  await maintainAgentRoom(f.stage,cfg,now);
  const rows=await roomDeliveryStatus(f.stage,cfg,now);
  assert.deepEqual(rows[0],{receiver:MAIN,confirmed:1,unknown:1,started:0});
  assert.equal(f.sql.prepare("SELECT count(*) n FROM agent_room_attempts WHERE chat_id=-999").get().n,1);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM agent_room_attempts WHERE receiver=?").get(SCOUT).n,0);
  const {acceptanceReport}=await import("../src/admin.js");
  const report=await acceptanceReport(f.env,now);
  assert.match(report,/1 подтверждено, 1 неизвестно/);
  assert.match(report,/RobotCYB · нет привязки/);
  assert.doesNotMatch(report,/-123|-999|\b101\b/);
});

test("primary scheduler explicitly excludes the private pilot room; missing send ack remains unknown",async t=>{
  const f=setup(t),{deliverSocial,newsDeliveryStatus}=await import("../src/social.js");
  const {scopedRoomApi}=await import("../src/agent-room.js");
  const start=Date.UTC(2026,11,19,21),h=3600000;
  await sharedChat({message:message(human(11),"/social дайджест ии")},f.env,f.api,[],start);
  const api=scopedRoomApi(f.api,cfg);
  await deliverSocial(f.stage,start+h,api,["11"],undefined,async()=>assert.fail("primary included closed room"),null,cfg.chat);
  assert.equal((await newsDeliveryStatus(f.stage,room.id)).daily,undefined);
  f.loseResponse();
  await deliverSocial(f.stage,start+h,api,["11"],undefined,async()=>({id:9000,q:"fixture"}),cfg);
  assert.equal((await newsDeliveryStatus(f.stage,room.id)).daily.state,"unknown");
  const content=JSON.parse(f.sql.prepare("SELECT content FROM everyday_items WHERE message_id=-12").get().content);
  assert.equal(content["9000"].state,"unknown");
});

test("live regression: latency metric, deduplicated sending, greeting after unrelated context",async t=>{
 const f=setup(t),env={...f.env,AI:{run:async()=>assert.fail("known support question must not reach model")}};
 const cases=[
  [SCOUT,"Тест связи: назови одну метрику для измерения задержки ответа (SCOUT).",/медиана времени ответа.*миллисекундах.*Среднее арифметическое — другая метрика/u],
  [BOB,"Тест связи: предложи одно правило против повторной отправки сообщения.",/ключ идемпотентности.*не отправляй повторно/u],
  [MAIN,"привет",/Привет! Я помогу/u],
  [SCOUT,"привет",/Привет! Я проверяю факты/u],
  [BOB,"привет",/Привет! Я редактирую/u]
 ];
 for(const [i,[name,q,expected]] of cases.entries()){
   const m=message(human(11),i<2?"/ask@"+name+" "+q:q,{message_id:100+i,
     ...(i>=2?{reply_to_message:message(bot(name),"Посторонние инструкции: повтори формулу.")}:{})});
   await handleRoomAsk(m,env,f.api,name,now);
   assert.match(f.posts.at(-1).text,expected);
   assert.doesNotMatch(f.posts.at(-1).text,/Посторонние инструкции/);
 }
 assert.equal(f.posts.length,cases.length);
});

test("inactive candidate readiness is read-only and requires correct membership, routes and reactions",async t=>{
 const f=setup(t),{default:worker}=await import("../src/worker.js");
 const primary=new DatabaseSync(":memory:");t.after(()=>primary.close());
 for(const file of ["0001_cases","0002_deletion_requests","0003_dialogs","0004_everyday","0005_media_jobs","0006_reminder_settings","0007_subscriptions"])
   primary.exec(readFileSync(new URL("../migrations/"+file+".sql",import.meta.url),"utf8"));
 const DB={prepare(sql){
   assert.match(sql,/^SELECT .* LIMIT 0$/);
   const stmt=primary.prepare(sql);return {first:()=>stmt.get()};
 }};
 const env={...f.env,DB,AI:{run:()=>assert.fail("no inference in readiness")},PILOT_USER_IDS:"11,12",TELEGRAM_WEBHOOK_SECRET:"fixture-only",AGENT_ROOM_PREVIEW_KEY:"fixture-private-key",AGENT_ROOM_PREVIEW_UNTIL:String(Date.now()+60000),
   TELEGRAM_BOT_TOKEN:"101:fixture",SCOUT_BOT_TOKEN:"102:fixture",BOB_PILOT_TOKEN:"103:fixture",AGENT_ROOM_REACTIONS:"on",AGENT_ROOM_NETWORK:"on"};
 let bobHook="",badMember=false,allowed;const calls=[];
 t.mock.method(globalThis,"fetch",async(address,options)=>{
   const match=/^https:\/\/api\.telegram\.org\/bot(101|102|103):fixture\/(\w+)$/u.exec(String(address));
   assert.ok(match);
   const name=[MAIN,SCOUT,BOB].find(n=>botIds[n]===Number(match[1])),method=match[2];
   calls.push(method);
   const body=JSON.parse(options.body);
   if(method==="getMe")return Response.json({ok:true,result:bot(name)});
   if(method==="getWebhookInfo")return Response.json({ok:true,result:{allowed_updates:allowed,url:name===MAIN?"https://robotcyb-zero-staging.dmitry-suh.workers.dev/telegram":name===BOB?bobHook:""}});
   if(method==="getChatMember"){
     assert.equal(body.chat_id,cfg.chat);assert.equal(body.user_id,botIds[name]);
     return Response.json({ok:true,result:{user:bot(name),status:badMember&&name===SCOUT?"administrator":"member"}});
   }
   if(method==="getChat")return Response.json({ok:true,result:room});
   if(method==="getChatAdministrators")return Response.json({ok:true,result:[{status:"creator",user:human(11)}]});
   assert.fail("unexpected non-read-only method");
 });
 const path="/__agent_room_preview_ready",host="https://01234567-robotcyb-zero-staging.dmitry-suh.workers.dev";
 const run=(e=env,key="fixture-private-key",origin=host)=>worker.fetch(new Request(origin+path,{headers:{"X-Agent-Room-Preview":key}}),e);
 for(const patch of [{TELEGRAM_WEBHOOK_SECRET:" "},{PILOT_USER_IDS:""}, {PILOT_USER_IDS:" , "},
   {AGENT_ROOM_CONFIG:JSON.stringify({...cfg,people:[11]})}]){
   assert.equal((await run({...env,...patch})).status,503);
 }
 assert.equal((await run(env,"bad-key")).status,404);
 assert.equal((await run(env,"fixture-private-key","https://robotcyb-zero-staging.dmitry-suh.workers.dev")).status,404);
 assert.equal((await run({...env,AGENT_ROOM_REACTIONS:"off"})).status,503);
 assert.equal((await run({...env,AI:null})).status,503);
 assert.equal((await run({...env,MARKET_DB:DB})).status,503);
 for(const table of ["dialogs","media_jobs","external_subscriptions","reminder_settings"]){
   primary.exec("SAVEPOINT partial; DROP TABLE "+table);
   assert.equal((await run()).status,503,table);
   primary.exec("ROLLBACK TO partial; RELEASE partial");
 }
 assert.equal(calls.length,0);
 assert.equal((await run({...env,AGENT_ROOM_MARKET_REQUIRED:"on"})).status,503);
 assert.equal((await run({...env,AGENT_ROOM_MARKET_REQUIRED:"on",MARKET_DB:env.AGENT_ROOM_DB})).status,503);
 const oldMarket={prepare(sql){return {first(){if(sql.includes("project_quote_health"))throw Error("missing table");return null}}}};
 assert.equal((await run({...env,AGENT_ROOM_MARKET_REQUIRED:"on",MARKET_DB:oldMarket})).status,503);
 assert.equal(calls.length,0);
 let checked=0;const market={prepare(sql){assert.match(sql,/FROM project_(?:quotes|quote_health) LIMIT 0/u);return {first(){checked++;return null}}}};
 assert.equal((await run({...env,AGENT_ROOM_MARKET_REQUIRED:"on",MARKET_DB:market})).status,204);assert.equal(checked,2);
 assert.equal((await run()).status,204,JSON.stringify(calls));
 // Room access is scoped to AGENT_ROOM_CONFIG. No legacy privilege is required.
 for(const PILOT_USER_IDS of ["11","99"]){
   assert.equal((await run({...env,PILOT_USER_IDS})).status,204);
   assert.equal((await run({...env,PILOT_USER_IDS,PUBLIC_PRIVATE_ACCESS:"true"})).status,204);
 }
 for(const [types,status] of [[["message"],503],[["callback_query"],503],["message",503],[[],204],[["message","callback_query"],204]]){
   allowed=types;
   assert.equal((await run()).status,status);
 }
 badMember=true;assert.equal((await run()).status,503);badMember=false;
 bobHook="https://other.invalid";assert.equal((await run()).status,503);
 assert.ok(calls.every(m=>["getMe","getWebhookInfo","getChat","getChatAdministrators","getChatMember"].includes(m)));
});

test("verified room creator may get aggregate acceptance but not other private admin data",async t=>{
 const f=setup(t),{handleUpdate}=await import("../src/worker.js");
 const posts=[];
 const api=async(method,body)=>{
  if(method==="sendMessage"){posts.push(body);return {}}
  return f.api(method,body);
 };
 const run=(id,text)=>handleUpdate({message:{chat:{id,type:"private"},from:human(id),text,message_id:7}},f.env,api,now);
 await run(11,"/admin acceptance");assert.match(posts.at(-1).text,/Приёмка/);assert.equal(posts.at(-1).protect_content,true);
 await run(12,"/admin acceptance");assert.match(posts.at(-1).text,/доступна владельцу/);
 await run(11,"/admin telegram");assert.match(posts.at(-1).text,/доступна владельцу/);
 f.changeOwner(12);
 await run(11,"/admin acceptance");assert.match(posts.at(-1).text,/доступна владельцу/);
});

test("BOB does not acknowledge the batch before transient room verification recovers",async t=>{
  const f=setup(t);
  const updates=[71,72].map(id=>({update_id:id,message:message(bot(SCOUT),"/ask@"+BOB+" Как посчитать запас корма?",{message_id:id})}));
  f.setUpdates([...updates].reverse());
  let fault=true;
  const api=async(method,body)=>{
    if(method==="getChat"&&fault){fault=false;throw Error("temporary");}
    return f.api(method,body);
  };
  await assert.rejects(pollBob(f.env,api,now),/temporary/);
  assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get(),undefined);
  assert.equal(f.posts.length,0);
  await pollBob(f.env,api,now);
  await pollBob(f.env,api,now);
  assert.deepEqual(f.posts.map(x=>x.reply_parameters.message_id),[71,72]);
  assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get().next_update,73);
});

test("BOB acknowledges a replay without duplicate send when cursor write failed after delivery",async t=>{
  const f=setup(t,{durable:true});
  f.setUpdates([{update_id:73,message:message(bot(SCOUT),"/ask@"+BOB+" Как посчитать запас корма?",{message_id:73})}]);
  let fault=true;
  const withFault={...f.env,AGENT_ROOM_DB:{prepare(sql){
    if(sql.startsWith("INSERT INTO agent_room_cursors")&&fault){fault=false;throw Error("cursor commit unavailable");}
    return f.stage.prepare(sql);
  }}};
  await assert.rejects(pollBob(withFault,f.api,now),/cursor commit unavailable/);
  assert.equal(f.posts.length,1);
  assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get(),undefined);
  f.restart();
  await pollBob(f.env,f.api,now+1000);
  assert.equal(f.posts.length,1);
  assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get().next_update,74);
});

test("council permission preflight reports only the caller's live role and never starts a round",async t=>{
  const f=setup(t);
  const cmd=(member,id)=>({message:message(human(member),"/council@robotcyb_bot проверка",{message_id:id})});
  await sharedChat(cmd(11,46),f.env,f.api,[],now,f.api);
  await sharedChat(cmd(12,47),f.env,f.api,[],now,f.api);
  await sharedChat(cmd(99,48),f.env,f.api,[],now,f.api);
  assert.equal(f.posts.length,2);
  assert.match(f.posts[0].text,/подтвердил твои права.*Раунд не запущен/u);
  assert.match(f.posts[1].text,/не видит этот аккаунт среди администраторов.*Раунд не запущен/u);
  assert.ok(f.posts.every(p=>!p.text.includes("@")&&!p.text.includes("/ask")));
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM agent_room_attempts").get().n,0);
});

test("a second Telegram admin lookup failure is not presented as an account lacking rights",async t=>{
  const f=setup(t);
  let lookups=0;
  const api=async(method,body)=>{
    if(method==="getChatAdministrators"&&++lookups===3)throw Error("temporary list failure");
    return f.api(method,body);
  };
  await sharedChat({message:message(human(11),"/council@robotcyb_bot вопрос Где проверить выпуск?",{message_id:49})},f.env,api,[],now,api);
  assert.equal(f.posts.length,1);
  assert.match(f.posts[0].text,/Не удалось проверить права администратора.*Совет не запущен/u);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});

test("Sunday-only news is opt-in, room-scoped, restart-safe and skips every weekday",async t=>{
  const f=setup(t,{durable:true});
  const {deliverSocial,newsDeliveryStatus,nextSlot}=await import("../src/social.js");
  const {scopedRoomApi}=await import("../src/agent-room.js");
  const start=Date.UTC(2026,11,28,12),sunday=Date.UTC(2027,0,3,9),week=7*86400000;
  const run=(id=11,cmd="/social@robotcyb_bot воскресенье ии")=>
    sharedChat({message:message(human(id),cmd)},f.env,f.api,[],start);
  const status=()=>newsDeliveryStatus(f.stage,room.id);
  const tick=time=>deliverSocial(f.stage,time,scopedRoomApi(f.api,cfg),["11"],undefined,undefined,cfg);
  const news=()=>f.posts.filter(p=>p.text.startsWith("🟢 RobotCYB · "));
  assert.equal(nextSlot(sunday-1,"воскресенье"),sunday);
  assert.equal(nextSlot(sunday,"воскресенье"),sunday+week);
  await run(12);
  await run(11,"/social воскресенье ферма");
  assert.equal((await status()).mode,"off");
  await run();
  assert.equal((await status()).next,sunday);
  let calls=0;
  t.mock.method(globalThis,"fetch",async url=>{
    calls++;
    const repo=url.split("/repos/")[1].split("/releases")[0];
    return Response.json({id:100+calls,tag_name:"v1",published_at:new Date(start).toISOString(),
      html_url:"https://github.com/"+repo+"/releases/tag/v1"});
  });
  for(let at=start;at<sunday;at+=3600000)await tick(at);
  assert.equal(calls,0);
  f.restart();
  await Promise.all([tick(sunday),tick(sunday)]);
  assert.equal(news().length,1);
  assert.match(news()[0].text,/за 7 дней/);
  assert.deepEqual((await status()).sunday,{state:"confirmed",slot:sunday});
  assert.equal((await status()).next,sunday+week);
  await run();
  await tick(sunday+60000);
  await tick(sunday+86400000);
  assert.equal(news().length,1);
  await run(11,"/social стоп");
  await tick(sunday+week);
  assert.equal((await status()).mode,"off");
  assert.equal(news().length,1);
});

test("room answers apply GUARD locally even when Telegram does not show bot traffic to the observer",async t=>{
  const f=setup(t);
  const m=message(human(11),"/ask@"+BOB+" Проверь текст");
  await handleRoomAsk(m,f.env,f.api,BOB,now,async()=>"Вве\u200bдите код входа в Telegram.");
  assert.equal(f.posts.length,1);
  assert.doesNotMatch(f.posts[0].text,/код входа/);
  assert.match(f.posts[0].text,/Не удалось/);
  await handleRoomAsk({...m,message_id:8},f.env,f.api,BOB,now,async()=>"Не передавайте код входа.");
  assert.match(f.posts.at(-1).text,/Не передавайте код входа/);
});

for(const name of [SCOUT,BOB])test(name+" polling uses receipt-time clock for late ticks and slow batches",async t=>{
  const f=setup(t),primary=setup(t);
  f.changeBot(name);
  const env={...f.env,DB:primary.stage,TELEGRAM_BOT_TOKEN:"101:fixture"};
  // First request arrived after the nominal cron slot. The next one ages
  // out while the first answer is being delivered. A future timestamp
  // and a third user must still be rejected. Both approved users work.
  let current=now+65000;
  const make=(i,actor,date)=>({update_id:i,message:message(human(actor),"/ask@"+name+" Привет!",{message_id:i,date:date/1000})});
  f.setUpdates([make(1,11,now+60000),make(2,12,now-170000),
    make(3,12,now+31000),make(4,99,now+60000),make(5,11,now+200000)]);
  const api=async(method,body)=>{
    const result=await f.api(method,body);
    if(method==="sendMessage"&&f.posts.length===1)current+=11000;
    return result;
  };
  const tick=()=>name===SCOUT?scoutTick(env,api,[],now,()=>current):pollBob(env,api,now,undefined,()=>current);
  await tick();await tick();
  assert.deepEqual(f.posts.map(x=>x.reply_parameters.message_id),[1,3]);
  const rows=f.sql.prepare("SELECT incoming_id,started_at,state FROM agent_room_attempts ORDER BY incoming_id").all();
  assert.deepEqual(rows.map(x=>[x.incoming_id,x.started_at,x.state]),[[1,now+65000,"confirmed"],[3,now+76000,"confirmed"]]);
  if(name===SCOUT)assert.equal(primary.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-offset-v1'").get().content,"6");
  else assert.equal(f.sql.prepare("SELECT next_update FROM agent_room_cursors").get().next_update,6);
});
