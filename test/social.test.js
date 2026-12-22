import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker, { handleUpdate } from "../src/worker.js";
import { deliverWeekly, personalityStore } from "../src/personality.js";
import { mediaJobs } from "../src/media-jobs.js";
import { telegramFile } from "../src/everyday.js";
import { deletionRequestLifetimeMs } from "../src/cases.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const name of ["0001_cases.sql", "0002_deletion_requests.sql", "0003_dialogs.sql", "0004_everyday.sql", "0005_media_jobs.sql", "0006_reminder_settings.sql", "0007_subscriptions.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  }
  const apiCalls = [];
  const env = {
    PILOT_USER_IDS: "11,12",
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "test-secret",
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args) {
            return {
              readOnly: /^SELECT /u.test(sql.trim()),
              first: async () => statement.get(...args),
              all: async () => ({ results: statement.all(...args) }),
              run: async () => ({ meta: statement.run(...args) }),
            };
          },
        };
      },
      async batch(statements) {
        sqlite.exec("BEGIN");
        try {
          const result = [];
          for (const statement of statements) result.push(await (statement.readOnly ? statement.all() : statement.run()));
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  const time = Date.UTC(2026, 11, 11);
  let nextMessageId = 100;
  const message = (id, text, extras = {}) => ({
    message_id: nextMessageId++,
    chat: { id, type: "private" },
    from: { id, language_code: "ru" },
    text, ...extras,
  });
  async function sendMessage(id, text, extras = {}, now = time) {
    apiCalls.length = 0;
    await handleUpdate({ message: message(id, text, extras) }, env,
      async (method, body) => apiCalls.push({ method, body }), now);
    return apiCalls.filter(({ method }) => method !== "sendChatAction");
  }
  async function click(id, data, now = time) {
    apiCalls.length = 0;
    await handleUpdate({
      callback_query: {
        id: "cb",
        from: { id, language_code: "ru" },
        message: { chat: { id, type: "private" }, message_id: 999 },
        data,
      },
    }, env, async (method, body) => apiCalls.push({ method, body }), now);
    return apiCalls;
  }
  return { sqlite, env, time, message, sendMessage, click };
}
import {sendTable} from "../src/table.js";

import {deliverSocial,nextSlot} from "../src/social.js";
function group(t){
 const f=fixture(t),posts=[];
 let admin=true;
 const api=async(method,b)=>{
   if(method==="getChatAdministrators")return admin?[{user:{id:11},status:"creator"}]:[];
   if(method==="sendMessage"){posts.push(b);return {message_id:posts.length,chat:{id:b.chat_id}};}
 };
 const cmd=(text,extra={},time=f.time)=>handleUpdate({message:f.message(11,text,{chat:{type:"supergroup",id:-55},is_topic_message:true,message_thread_id:42,...extra})},f.env,api,time);
 const tick=now=>deliverSocial(f.env.DB,now,api,["11"],f.env.AI);
 return {...f,cmd,tick,posts,revoke(){admin=false}};
}
test("social admin only, isolated thread, duplicate timer, pause and resume",async t=>{
 const f=group(t),h=3600000;
 await f.cmd("/social ведущий ферма",{from:{id:12}});
 assert.match(f.posts.at(-1).text,/администратор/);
 await f.tick(f.time+2*h);
 assert.equal(f.posts.length,1);
 await f.cmd("/social@robotcyb_bot ведущий ферма");
 await Promise.all([f.tick(f.time+2*h),f.tick(f.time+2*h)]);
 assert.equal(f.posts.length,3);
 assert.equal(f.posts.at(-1).message_thread_id,42);
 await f.tick(f.time+4*h);
 const last=f.posts.at(-1);
 await f.tick(f.time+6*h);
 assert.equal(f.posts.length,4);
 await f.cmd("привет",{reply_to_message:{message_id:4,from:{is_bot:true,username:"robotcyb_bot"},text:last.text}},f.time+7*h);
 await f.tick(f.time+8*h);
 assert.match(f.posts.at(-1).text,/датчик/);
 await f.cmd("/social стоп");
 const n=f.posts.length;
 await f.tick(f.time+10*h);
 assert.equal(f.posts.length,n);
});
test("social pilot, bot and forwarded filters, no late replay or revoked admin",async t=>{
 const f=group(t),h=3600000;
 for(const extra of [{from:{id:13}},{from:{id:11,is_bot:true}},{forward_origin:{type:"hidden_user"}}])await f.cmd("/social активно",extra);
 assert.equal(f.posts.length,0);
 await f.cmd("/social активно");
 await f.tick(f.time+3*h);
 assert.equal(f.posts.length,1);
 f.revoke();
 await f.tick(f.time+6*h);
 assert.equal(f.posts.length,1);
 assert.equal(nextSlot(f.time+11*h,"ведущий"),f.time+22*h);
});
import {promptFor,recordPrompt,recordResponse} from "../src/social-voice.js";
test("social generated questions use only public topics, deduplicate and count one response",async t=>{
 const f=group(t),h=3600000,calls=[];
 const q="Какую работу на ферме вы бы доверили роботу?";
 f.env.AI={run:async(_,input)=>{calls.push(input);return {response:q}}};
 await f.cmd("/social активно ферма друг");
 await f.tick(f.time+2*h);
 assert.match(f.posts.at(-1).text,/доверили роботу/);
 const reply={reply_to_message:{message_id:2,from:{is_bot:true,username:"robotcyb_bot"},text:f.posts.at(-1).text}};
 await f.cmd("привет",reply,f.time+3*h);
 await f.cmd("привет",reply,f.time+3*h);
 await f.tick(f.time+6*h);
 assert.doesNotMatch(f.posts.at(-1).text,/доверили роботу/);
 assert.equal(calls.length,2);
 assert.doesNotMatch(JSON.stringify(calls),/robotcyb_bot|message_id|привет"|\-55/);
 await f.cmd("/social");
 assert.match(f.posts.at(-1).text,/Отвечали на 1 из 2/);
});
test("social fallback on unsafe output, throttling and opt-out; learn format from replies",async()=>{
 const bank=["А какой у вас опыт?"],c={style:"философ",topic:"ии",index:0};
 const bad={run:async()=>({response:"Какой у вас пароль для доступа?"})};
 assert.equal((await promptFor(c,bank,bad)).q,bank[0]);
 assert.equal((await promptFor(c,bank,{run:async()=>{throw {status:429}}})).q,bank[0]);
 const ok={run:async()=>({response:"Как отличить хорошую идею от плохой?"})};
 for(let i=0;i<4;i++){
   recordPrompt(c,{q:bank[0],f:i});if(i===2)recordResponse(c);c.index++;
 }
 assert.equal((await promptFor(c,bank,ok)).f,2);
 assert.equal((await promptFor({...c,style:"база"},bank,ok)).q,bank[0]);
});
test("social stop during generation cancels pending post",async t=>{
 const f=group(t);
 await f.cmd("/social активно идеи скептик");
 f.env.AI={run:async()=>{await f.cmd("/social стоп");return {response:"Как проверить новую идею за день?"}}};
 await f.tick(f.time+7200000);
 assert.equal(f.posts.length,2);
 assert.match(f.posts.at(-1).text,/отключена/);
});
test("agent releases: Sunday, fresh official link, single delivery and no stale replay",async t=>{
 const f=group(t),h=3600000;
 const start=Date.UTC(2026,11,19,21);
 await f.cmd("/social новости ии",{},start);
 let age=h;
 t.mock.method(globalThis,"fetch",async url=>Response.json({
   id:age===h?101:102,tag_name:"v1",published_at:new Date(start-age).toISOString(),
   html_url:"https://github.com/openai/openai-agents-python/releases/tag/v1"
 }));
 await Promise.all([f.tick(start+h),f.tick(start+h)]);
 assert.equal(f.posts.length,2);
 assert.match(f.posts[1].text,/openai-agents-python\/releases\/tag\/v1/);
 assert.equal(f.posts[1].message_thread_id,42);
 await f.tick(start+6*h);
 age=80*h;
 await f.tick(start+12*h);
 assert.equal(f.posts.length,2);
});
test("Telegram diagnostics are private to owner and hide webhook URL",async t=>{
 const f=fixture(t),calls=[];
 f.env.ROBOTCYB_OWNER_ID="11";
 const run=id=>handleUpdate({message:f.message(id,"/admin telegram")},f.env,async(method,b)=>{
   calls.push(method);
   if(method==="getMe")return {id:123,can_communicate_with_bots:true};
   if(method==="getWebhookInfo")return {url:"https://private.example",allowed_updates:["message"]};
   if(method==="getChat")return {id:-55,type:"supergroup"};
   if(method==="getChatMember")return {status:"member"};
   return b;
 });
 await run(12);
 assert.deepEqual(calls,["sendMessage"]);
 const out=await run(11);
 assert.match(out.text,/Связь ботов · да/);
 assert.doesNotMatch(out.text,/private.example/);
 assert.equal(out.protect_content,true);
});

function newsSource(t,start){
  const origin="https://github.com/openai/openai-agents-python/releases/tag/";
  let id=7001, tag="v1-fixture";
  t.mock.method(globalThis,"fetch",async()=>Response.json({
    id,tag_name:tag,published_at:new Date(start-3600000).toISOString(),html_url:origin+tag
  }));
  return {
    next(){id++;tag="v"+id+"-fixture";},
    receipt(f,id){return JSON.parse(f.sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-12").get()?.content??"{}")[id];},
  };
}

test("news accepted with lost reply is UNKNOWN and never repeated in a later slot or after settings reset",async t=>{
  const f=group(t),h=3600000,start=Date.UTC(2026,11,19,21),src=newsSource(t,start);
  const post=[];
  const api=async(method,body)=>{
    if(method==="getChatAdministrators")return [{user:{id:11},status:"creator"}];
    assert.equal(method,"sendMessage");
    post.push(body);
    if(post.length===1)throw new Error("Telegram fixture accepted the post before the response was lost");
    return {message_id:12345,chat:{id:body.chat_id}};
  };
  await f.cmd("/social новости ии",{},start);
  await deliverSocial(f.env.DB,start+h,api,["11"]);
  assert.equal(src.receipt(f,7001).state,"unknown");
  await f.cmd("/social стоп",{},start+2*h);
  await f.cmd("/social новости ии",{},start+3*h);
  await deliverSocial(f.env.DB,start+6*h,api,["11"]);
  assert.equal(post.length,1);
  src.next();
  await Promise.all([deliverSocial(f.env.DB,start+12*h,api,["11"]),deliverSocial(f.env.DB,start+12*h,api,["11"])]);
  assert.equal(post.length,2);
  assert.deepEqual(src.receipt(f,7002),{state:"confirmed",at:start+12*h,id:12345});
  assert.equal(src.receipt(f,7001).state,"unknown");
});

test("news restarts with a stranded claim, classifies it UNKNOWN, and never sends it again",async t=>{
  const f=group(t),h=3600000,start=Date.UTC(2026,11,19,21),src=newsSource(t,start);
  await f.cmd("/social новости ии",{},start);
  // A persistent claim stranded after dispatch. No in-memory flags survive the restart.
  f.sqlite.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES('fixture-restart',-55,-12,'note',?,?,'saved',?)")
   .run("RobotCYB · Доставка новостей 1",JSON.stringify({
     7001:{state:"started",at:start+h-60000},
     7000:{state:"confirmed",at:start-97*h,id:202}
   }),start+h-60000);
  await f.tick(start+h);
  assert.equal(f.posts.length,1); // configuration acknowledgement only
  assert.equal(src.receipt(f,7001).state,"unknown");
  assert.equal(src.receipt(f,7000),undefined);
});

test("news transport success without a valid Telegram receipt is UNKNOWN, not a counted post",async t=>{
  const f=group(t),h=3600000,start=Date.UTC(2026,11,19,21),src=newsSource(t,start);
  let posts=0;
  const api=async(method)=>{
    if(method==="getChatAdministrators")return [{user:{id:11},status:"creator"}];
    assert.equal(method,"sendMessage");
    posts++;return {}; // a locally ambiguous provider response, not a receipt
  };
  await f.cmd("/social новости ии",{},start);
  await deliverSocial(f.env.DB,start+h,api,["11"]);
  await deliverSocial(f.env.DB,start+6*h,api,["11"]);
  assert.equal(posts,1);
  assert.deepEqual(src.receipt(f,7001),{state:"unknown",at:start+h});
  const c=JSON.parse(f.sqlite.prepare("SELECT content FROM everyday_items WHERE message_id=-8").get().content);
  assert.equal(c.index,0);
});
test("Digest opt-in: three Sunday slots, weekly primary links, no replay after reset",async t=>{
 const f=group(t),h=3600000,start=Date.UTC(2026,11,19,21);
 await f.cmd("/social дайджест ии",{},start);
 assert.match(f.posts[0].text,/Без паузы/);
 let version=1;
 t.mock.method(globalThis,"fetch",async url=>{
   const repo=url.split("/repos/")[1].split("/releases")[0];
   const index=["openai/openai-agents-python","google/adk-python","langchain-ai/langgraph"].indexOf(repo);
   const tag="v"+version;
   return Response.json({id:version*10+index,tag_name:tag,published_at:new Date(start-index*60*h).toISOString(),
     html_url:"https://github.com/"+repo+"/releases/tag/"+tag});
 });
 await f.tick(start+h);version++;await f.tick(start+6*h);
 await Promise.all([f.tick(start+12*h),f.tick(start+12*h)]);
 assert.equal(f.posts.length,4);
 assert.match(f.posts[3].text,/за 7 дней/);
 assert.match(f.posts[3].text,/langchain-ai\/langgraph/);
 await f.cmd("/social дайджест ии",{},start+11*h);
 await f.tick(start+12*h);assert.equal(f.posts.length,5);
});
