
import {test} from "node:test";
import assert from "node:assert/strict";
const {parseScoutTarget,scoutQuestion,scoutTick}=await import("../src/scout.js");
const cmd="/ask@robotcyb_scout_bot Скажи пять слов";
const sender={id:17,is_bot:false}, ownBot={id:19,is_bot:true};
const legacy={chat:{id:-1006,type:"supergroup",username:"robotcyb"},from:sender,text:cmd,is_topic_message:true,message_thread_id:2670,message_id:7,date:120};
const pilot={chat:{id:-123,type:"group"},from:sender,text:cmd,message_id:8,date:120};
const topic={...pilot,chat:{id:-123,type:"supergroup"},is_topic_message:true,message_thread_id:3};
const ask=(m,raw)=>scoutQuestion(m,"19",["17"],parseScoutTarget(raw));
test("unset config preserves only the legacy chat and topic",()=>{
  assert.equal(ask(legacy),"Скажи пять слов");
  assert.equal(ask({...legacy, message_thread_id:2671}),undefined);
  assert.equal(ask(pilot),undefined);
});
test("fails closed for malformed bindings",()=>{
  for(const raw of ["","-123\n","-0123","  -123","-123:0","-123:","-9007199254740992","-123:9007199254740992","123",null,123]){
    assert.equal(parseScoutTarget(raw),null,JSON.stringify(raw));
    assert.equal(ask(legacy,raw),undefined);
  }
});
test("opt-in is exclusive, exact and private",()=>{
  assert.equal(ask(pilot,"-123"),"Скажи пять слов");
  assert.equal(ask(legacy,"-123"),undefined);
  assert.equal(ask({...pilot,chat:{...pilot.chat,id:-124}},"-123"),undefined);
  assert.equal(ask({...pilot,chat:{...pilot.chat,username:"public"}},"-123"),undefined);
  assert.equal(ask({...pilot,chat:{...pilot.chat,active_usernames:["public"]}},"-123"),undefined);
  assert.equal(ask({...pilot,chat:{...pilot.chat,type:"private"}},"-123"),undefined);
});
test("configured topics and general are mutually exclusive",()=>{
  assert.equal(ask(topic,"-123:3"),"Скажи пять слов");
  assert.equal(ask(topic,"-123:4"),undefined);
  assert.equal(ask(topic,"-123"),undefined);
  assert.equal(ask(pilot,"-123:3"),undefined);
  assert.equal(ask({...topic,is_topic_message:false},"-123:3"),undefined);
});
test("sender scope and unsafe forwards still fail closed",()=>{
  assert.equal(ask({...pilot,from:ownBot},"-123"),"Скажи пять слов");
  for(const m of [{from:{id:18,is_bot:true}},{from:{id:18,is_bot:false}},{via_bot:{id:20}},{forward_origin:{}},{forward_date:1},{sender_chat:{id:-123}}]){
    assert.equal(ask({...pilot,...m},"-123"),undefined);
  }
});
function fake(messages,currentChat=messages[0]?.chat){
  let offset=0;
  const calls=[];
  const DB={prepare(sql){return {bind(...args){return {
    first:async()=>sql.includes("SELECT content")?{content:String(offset)}:null, 
    run:async()=>{if(sql.includes("CAST")){if(Number(args[1])<=offset)return {meta:{changes:0}};offset=Number(args[1]);}return {meta:{changes:1}};}
  };}};}};
  const api=async(method,args)=>{
    calls.push([method,args]);
    if(method==="getMe")return {id:20,username:"robotcyb_scout_bot"};
    if(method==="getUpdates")return messages.map((message,i)=>({update_id:i+1,message})).filter(u=>u.update_id>=args.offset);
    if(method==="getChatMember")return {status:"member"};
    if(method==="getChat")return currentChat;
    if(method==="sendMessage")return {message_id:1234};
    if(method==="setMessageReaction")return true;
    assert.fail(method);
  };
  return {api,DB,calls};
}
for(const [name,target,message,expectedThread] of [["general","-123",pilot,undefined],["forum","-123:3",topic,3],["legacy",undefined,legacy,2670]]){
  test("polling delivers one correlated reply to "+name,async()=>{
    const {api,DB,calls}=fake([message]);
    const AI={run:async()=>({response:"Проверяю первоисточник."})};
    const env={AI,DB,SCOUT_PILOT_TARGET:target,TELEGRAM_BOT_TOKEN:"19:synthetic"};
    await scoutTick(env,api,["17"],120000);
    await scoutTick(env,api,["17"],120000);
    const sends=calls.filter(([method])=>method==="sendMessage");
    assert.equal(sends.length,1);
    const args=sends[0][1];
    assert.equal(args.chat_id,message.chat.id);
    assert.equal(args.text,"SCOUT · Проверяю первоисточник.");
    assert.deepEqual(args.reply_parameters,{message_id:message.message_id});
    assert.equal(args.message_thread_id,expectedThread);
    assert.equal(Object.hasOwn(args,"message_thread_id"),expectedThread!==undefined);
    assert.equal(calls.find(([method])=>method==="getChatMember")[1].chat_id, target===undefined?"@robotcyb":message.chat.id);
  });
}
test("invalid binding does not call Telegram",async()=>{
  const {api,DB,calls}=fake([legacy]);
  await assert.rejects(scoutTick({DB,SCOUT_PILOT_TARGET:"robotcyb",TELEGRAM_BOT_TOKEN:"19:synthetic"},api,["17"],120000),/Invalid SCOUT pilot target/);
  assert.equal(calls.length,0);
});

test("live metadata showing a public group blocks model and reply",async()=>{
  for(const current of [{...pilot.chat,username:"new-public"},{...pilot.chat,active_usernames:["alias"]},{...pilot.chat,id:-124},null]){
    const {api,DB,calls}=fake([pilot],current);
    const AI={run:async()=>assert.fail("should not invoke model")};
    await scoutTick({AI,DB,SCOUT_PILOT_TARGET:"-123",TELEGRAM_BOT_TOKEN:"19:synthetic"},api,["17"],120000);
    assert.deepEqual(calls.map(([method])=>method),["getMe","getUpdates","getChat"]);
  }
});
