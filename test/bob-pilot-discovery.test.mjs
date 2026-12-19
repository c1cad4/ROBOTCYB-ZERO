import test from "node:test";
import a from "node:assert/strict";
import {discoverPilotTarget} from "../src/bob-pilot-discovery.mjs";
const now=1_800_000_000_000;
const text="/pilot_discover@robotcyb_bob_bot robotcyb-agent-stage-20261219";
const chat={id:-123,title:"robotcyb agent",type:"group"};
const bot={id:8,is_bot:true,username:"robotcyb_bob_bot"};
const owner={id:7,is_bot:false};
const good={chat,from:owner,text,date:now/1000-60,message_id:9};
const creator={status:"creator",user:owner};
const fake=(overrides={})=>{
  const calls=[];
  const data={getMe:bot,getWebhookInfo:{url:""},getUpdates:[{message:good}],getChat:chat,getChatAdministrators:[creator],...overrides};
  const api=async(method,args)=>{calls.push([method,args]); if(data[method] instanceof Error)throw data[method];return data[method];};
  return {api,calls};
};
test("read-only narrow discovery yields no contents and does not acknowledge updates",async()=>{
  const irrelevant={chat:{...chat,title:"other"},get text(){throw Error("must not inspect unrelated text");}};
  const {api,calls}=fake({getUpdates:[{message:irrelevant},{message:good}]});
  const plan=await discoverPilotTarget(api,now);
  a.deepEqual(plan,{chatId:-123,ownerId:7,adminId:7,botId:8,botUsername:"robotcyb_bob_bot",title:"robotcyb agent",approvedAt:now-60000,expiresAt:now+3540000});
  a.deepEqual(calls.map(x=>x[0]),["getMe","getWebhookInfo","getUpdates","getChat","getChatAdministrators"]);
  a.deepEqual(calls[2][1],{limit:100,timeout:0});
});
test("reject unexpected bot or webhook without polling",async()=>{
  for(const [overrides,error] of [[{getMe:{...bot,username:"robotcyb_bot"}},/identity_mismatch/],[{getWebhookInfo:{url:"https://test.invalid"}},/webhook_present_or_unknown/],[{getWebhookInfo:{}},/webhook_present_or_unknown/]]){
    const {api,calls}=fake(overrides);await a.rejects(discoverPilotTarget(api,now),error);
    a.ok(!calls.some(x=>x[0]==="getUpdates"));
  }
});
test("reject expired, future, forwarded, anonymous, wrong marker, other group or topic",async()=>{
  for(const patch of [{date:now/1000-3601},{date:now/1000+1},{forward_date:now/1000},{sender_chat:chat},{text:text+" "},{chat:{...chat,title:"Тест"}},{chat:{...chat,username:"public"}},{is_topic_message:true}]){
    const {api,calls}=fake({getUpdates:[{message:{...good,...patch}}]});
    await a.rejects(discoverPilotTarget(api,now),/marker_not_found/);a.equal(calls.length,3);
  }
});
test("require exact current private target and exactly one creator matching marker",async()=>{
  for(const [overrides,error] of [[{getChat:{...chat,active_usernames:["alias"]}},/target_not_closed/],[{getChat:{...chat,id:-124}},/target_not_closed/],[{getChatAdministrators:[{status:"administrator",user:owner}]},/marker_not_from_creator/],[{getChatAdministrators:[{status:"creator",user:{id:99,is_bot:false}}]},/marker_not_from_creator/]]){
    await a.rejects(discoverPilotTarget(fake(overrides).api,now),error);
  }
});
test("abort on second distinct candidate; avoid errors exposing raw API messages",async()=>{
  await a.rejects(discoverPilotTarget(fake({getUpdates:[{message:good},{message:{...good,chat:{...chat,id:-124}}}]}).api,now),/marker_ambiguous/);
  await a.rejects(discoverPilotTarget(fake({getUpdates:new Error("secret transport URL")}).api,now),{message:"pilot_discovery_getUpdates_failed"});
});
