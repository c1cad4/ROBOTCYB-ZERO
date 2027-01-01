// Both Worker entry points with four disposable databases and mocked transports.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/worker.js";
import guard from "../guard/worker.js";
import { MAIN, SCOUT, BOB, handleRoomAsk } from "../src/agent-room.js";
import { sharedChat } from "../src/shared-chat.js";
import { newsDeliveryStatus } from "../src/social.js";
import { hubQuotes, projectQuoteStatus } from "../src/market.js";

const sunday = Date.UTC(2026, 11, 27, 9); // 19:00 in Vladivostok
const room = { id: -123, title: "robotcyb agent", type: "group" };
const bots = { [MAIN]: 101, [SCOUT]: 102, [BOB]: 103 };
const human = id => ({ id, is_bot: false });
const bot = username => ({ username, id: bots[username], is_bot: true });
const observer = { id: 104, is_bot: true, username: "robotcyb_guard_bot" };

function storage(t, files) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const file of files) sql.exec(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  const binding = {
    prepare(query) {
      const s = sql.prepare(query);
      const bound = values => ({
        bind: (...args) => bound(args), first: async () => s.get(...values),
        all: async () => ({ results: s.all(...values) }), run: async () => ({ meta: s.run(...values) }), executeBatch: () => ({ meta: s.run(...values) }),
      });
      return bound([]);
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const rows = [];
        for (const s of stmts) rows.push(s.executeBatch());
        sql.exec("COMMIT");
        return rows;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
  return { sql, binding };
}

function scenario(t) {
  const files = readdirSync(new URL("../migrations/", import.meta.url)).filter(f => f.endsWith(".sql")).sort();
  const primary = storage(t, files.map(file => "migrations/" + file));
  const chat = storage(t, ["migrations/0004_everyday.sql", "pilot/agent-room/schema.sql"]);
  const market = storage(t, ["pilot/market.sql"]);
  const review = storage(t, ["guard/schema.sql"]);
  const env = {
    DB: primary.binding, AGENT_ROOM_DB: chat.binding, MARKET_DB: market.binding,
    PILOT_USER_IDS: "11,12", TELEGRAM_BOT_TOKEN: "101:fixture", AGENT_ROOM_REACTIONS: "on",
    AGENT_ROOM_CONFIG: JSON.stringify({ chat: room.id, owner: 11, people: [11,12], bots }),
  };
  const sentinel = {
    GUARD_MODE: "observe", GUARD_DB: review.binding, GUARD_TRANSPORT: "poll", GUARD_CHATS: String(room.id),
    GUARD_TRUSTED_IDS: "101,102,103", GUARD_TOKEN: "104:fixture",
  };
  return { env, sentinel, primary, review, chat };
}

async function tick(handler, env, scheduledTime, cron = "* * * * *") {
  const jobs = [];
  await handler.scheduled({ cron, scheduledTime }, env, { waitUntil: job => jobs.push(job) });
  await Promise.all(jobs);
}

test("staging rehearsal never polls quote providers with a private or room database binding", async t => {
  const { env, sentinel } = scenario(t);
  env.GUARD_DB = sentinel.GUARD_DB;
  t.mock.method(Date, "now", () => sunday);
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(null, {status:503}));
  for (const MARKET_DB of [env.DB, env.AGENT_ROOM_DB, env.GUARD_DB])
    await tick(worker, { ...env, MARKET_DB }, sunday);
  assert.equal(requests.mock.callCount(), 0);
});

test("staging rehearsal runs Sunday scheduler, two users, reactions, two quotes and GUARD with no live transport", async t => {
  const { env, sentinel, primary, review } = scenario(t);
  const posts = [], reactions = [], observed = [], denied = [], offsets = [];
  const warnings = [];
  t.mock.method(console, "warn", name => warnings.push(name));
  let now = sunday - 60000, sequence = 100;
  t.mock.method(Date, "now", () => now);
  const message = (from, text) => ({ from, chat: room, message_id: sequence++, date: now/1000, text });
  const record = m => observed.push({ update_id: m.message_id, message: m });
  const api = actor => async (method, body) => {
    if (body.chat_id !== room.id) { denied.push("wrong destination"); return false; }
    if (method === "getChat") return room;
    if (method === "getChatAdministrators") return [{ status:"creator", user:human(11) }];
    if (method === "setMessageReaction") { reactions.push(body); return true; }
    if (method === "sendMessage") {
      const post = message(bot(actor), body.text);
      posts.push(post);
      record(post);
      return post;
    }
    denied.push(method);
  };
  const reply = result => Response.json({ ok: true, result });
  const pools = [
    ["8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump","5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",0.001],
    ["9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump","4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii",0.002],
  ];
  t.mock.method(globalThis, "fetch", async (raw, options) => {
    const url = new URL(raw);
    if (url.hostname === "api.telegram.org") {
      const method = url.pathname.split("/").at(-1);
      const body = JSON.parse(options.body);
      if (url.pathname.startsWith("/bot101:fixture/")) return reply(await api(MAIN)(method, body));
      if (url.pathname.startsWith("/bot104:fixture/")) {
        const data = { getMe:observer, getChat:room, getWebhookInfo:{url:""},
          getChatMember:{status:"member", user:observer} };
        if (Object.hasOwn(data, method)) return reply(data[method]);
        if (method === "getUpdates") {
          offsets.push(body.offset);
          return reply([...observed.toReversed(),observed[0]]);
        }
      }
    }
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/releases/latest")) {
      const repo = url.pathname.split("/").slice(2,4).join("/");
      return Response.json({ id: 800 + repo.length, published_at:new Date(now-3600000).toISOString(),
        tag_name:"v1-test", html_url:"https://github.com/"+repo+"/releases/tag/v1-test" });
    }
    if (url.hostname === "api.geckoterminal.com") {
      const [mint,address,price] = pools.find(([m,a]) => url.pathname.includes(m)||url.pathname.endsWith(a));
      const data = { attributes:{ address, base_token_price_usd:price, reserve_in_usd:100 },
        relationships:{base_token:{data:{id:"solana_"+mint}}} };
      return Response.json({ data: url.pathname.endsWith("/pools") ? [data] : data });
    }
    denied.push(url.hostname);
    return new Response(null,{status:503});
  });

  await sharedChat({message:message(human(11),"/social дайджест ии")},env,api(MAIN),[],now);
  for (const [actor, target] of [[human(11), MAIN], [human(12), SCOUT], [bot(MAIN), BOB]]) {
    const ask = message(actor, "/ask@" + target + " Спасибо!");
    record(ask);
    const run = () => handleRoomAsk(ask,env,api(target),target,now,async () => "Пожалуйста!");
    await Promise.all([run(),run()]);
  }
  assert.equal(reactions.length,3);
  assert.equal(new Set(reactions.map(r => r.message_id)).size,3);
  assert.ok(new Set(reactions.map(r => r.reaction[0].emoji)).size > 1);
  now = sunday;
  await tick(worker,env,now,"17 * * * *");
  assert.deepEqual((await projectQuoteStatus(env.MARKET_DB,now)).map(r=>r.state),["missing","missing"]);
  await Promise.all([tick(worker,env,now),tick(worker,env,now)]);
  assert.deepEqual((await projectQuoteStatus(env.MARKET_DB,now)).map(r=>r.state),["fresh","fresh"]);
  assert.match(await hubQuotes(env.MARKET_DB,now,"ru"), /ROBOTCYB.*0\.001.*CICADAFARM.*0\.002/su);
  const stats = await newsDeliveryStatus(env.AGENT_ROOM_DB,room.id);
  assert.deepEqual(stats.sunday,{ slot:sunday, state:"confirmed" });
  assert.equal(posts.filter(p=>p.text.includes("Последние релизы за 7 дней")).length,1);
  assert.equal(primary.sql.prepare("SELECT count(*) n FROM everyday_items WHERE owner_id<0").get().n,0);

  const edit = message(bot(SCOUT),"");
  edit.edit_date = now/1000;
  edit.rich_message = { blocks:[{ type:"buttons", buttons:[{ text:"telegram.org",url:"https://example.invalid" }] }] };
  observed.push({update_id:edit.message_id,edited_message:edit});
  await tick(guard,sentinel,now);
  await tick(guard,sentinel,now+60000);
  assert.deepEqual(offsets,[0,edit.message_id+1]);
  assert.equal(review.sql.prepare("SELECT count(*) n FROM events").get().n,observed.length);
  assert.equal(review.sql.prepare("SELECT count(*) n FROM events WHERE result='link-mismatch'").get().n,1);
  assert.deepEqual(denied,[]);
  assert.deepEqual(warnings.filter(w => w === "incomplete_project_quotes"), []);
});

test("an unavailable room binding cannot redirect a closed group command to primary storage", async t => {
  const { env, primary, sentinel } = scenario(t);
  const calls = [];
  const api = async method => {
    calls.push(method);
    if (method === "getChatAdministrators") return [{ status:"creator", user:human(11) }];
    if (method === "getChat") return room;
  };
  const message = { chat:room, from:human(11), text:"/social дайджест ии", message_id:55, date:sunday/1000 };
  const config = JSON.parse(env.AGENT_ROOM_CONFIG);
  for (const patch of [
    ...[undefined, {}, env.DB, env.MARKET_DB, sentinel.GUARD_DB].map(AGENT_ROOM_DB => ({ AGENT_ROOM_DB })),
    { AGENT_ROOM_CONFIG:JSON.stringify({...config,people:[12]}) },
    { AGENT_ROOM_CONFIG:JSON.stringify({...config,chat:String(room.id)}) },
    { TELEGRAM_BOT_USERNAME:"different_bot" },
  ]) {
    await sharedChat({ message }, { ...env, GUARD_DB:sentinel.GUARD_DB, ...patch }, api, ["11"], sunday);
    assert.equal(primary.sql.prepare("SELECT count(*) n FROM everyday_items WHERE owner_id=?").get(room.id).n, 0);
    assert.deepEqual(calls, []);
  }
  const guest_message = { ...message, guest_query_id:"fixture", text:"Привет!" };
  await sharedChat({ guest_message }, env, api, ["11"], sunday);
  assert.deepEqual(calls, []);
});

test("primary cron skips the reserved room even if its isolated binding is missing", async t => {
  const { env, primary } = scenario(t);
  const calls = [];
  t.mock.method(Date, "now", () => sunday);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push([String(url).split("/").at(-1), body.chat_id]);
    return Response.json({ ok:true, result:[{ status:"creator", user:human(11) }] });
  });
  const put = primary.sql.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,?,'note',?,?,'saved',?,?)");
  const expired = JSON.stringify({bots:[],round:{owner:11,thread:0,end:sunday,answers:[]}});
  put.run("old-council",room.id,-9,"RobotCYB · Совет 1",expired,sunday-300000,sunday);
  put.run("other-council",-555,-9,"RobotCYB · Совет 1",expired,sunday-300000,sunday);
  const social = JSON.stringify({mode:"тихо",topic:"ии",user:11,index:0,thread:0,silent:0});
  put.run("old-news",room.id,-8,"RobotCYB · Сообщество 1",social,sunday-300000,sunday);
  await tick(worker, { ...env, MARKET_DB:undefined, AGENT_ROOM_DB:undefined }, sunday);
  assert.deepEqual(calls, [["sendMessage",-555]]);
  assert.equal(primary.sql.prepare("SELECT count(*) n FROM everyday_items WHERE owner_id=? AND due_at=?").get(room.id,sunday).n, 2);
});


test("isolated scheduler leaves council rows from other chats untouched before applying its batch limit", async t => {
  const { env, chat } = scenario(t);
  t.mock.method(Date, "now", () => sunday);
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = String(url).split("/").at(-1);
    const body = JSON.parse(options.body);
    assert.equal(body.chat_id, room.id);
    if (method === "sendMessage") posts.push(body.chat_id);
    const result = method === "getChat" ? room : method === "getChatAdministrators"
      ? [{ status:"creator", user:human(11) }] : { message_id:1, chat:room };
    return Response.json({ ok:true, result });
  });
  const put = chat.sql.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,-9,'note','RobotCYB · Совет 1',?,'saved',?,?)");
  const expired = JSON.stringify({bots:[],round:{owner:11,thread:0,end:sunday-1000,answers:[]}});
  for (const id of [-1,-2,-3,-4,-5,room.id]) {
    put.run("round"+id,id,expired,sunday-300000,id===room.id?sunday:sunday-1000);
  }
  await tick(worker,{...env,MARKET_DB:undefined},sunday);
  assert.deepEqual(posts,[room.id]);
  assert.equal(chat.sql.prepare("SELECT count(*) n FROM everyday_items WHERE message_id=-9 AND due_at IS NOT NULL").get().n,5);
});

test("late minute trigger processes current SCOUT, BOB and GUARD updates exactly once",async t=>{
  const {env,sentinel,chat,review,primary}=scenario(t);
  const nominal=sunday+60000,date=(nominal+60000)/1000;
  let wall=nominal+65000;
  t.mock.method(Date,"now",()=>wall);
  const staged={...env,MARKET_DB:undefined,SCOUT_BOT_TOKEN:"102:fixture",BOB_PILOT_TOKEN:"103:fixture"};
  const posts=[],reactions=[],offsets=[];
  const names={102:SCOUT,103:BOB,104:observer.username};
  t.mock.method(globalThis,"fetch",async(raw,options)=>{
    const url=new URL(raw);
    assert.equal(url.hostname,"api.telegram.org");
    const [,token,method]=url.pathname.split("/");
    const id=Number(token.match(/^bot(\d+):fixture$/)?.[1]);
    const body=JSON.parse(options.body),name=names[id];
    assert.ok(name,"unexpected bot");
    const user={id,username:name,is_bot:true};
    let result;
    if(method==="getMe")result=user;
    else if(method==="getWebhookInfo")result={url:""};
    else if(method==="getChat"){assert.equal(body.chat_id,room.id);result=room}
    else if(method==="getChatAdministrators"){assert.equal(body.chat_id,room.id);result=[{status:"creator",user:human(11)}]}
    else if(method==="getChatMember"){
      assert.ok(id===102||id===104);assert.equal(body.chat_id,room.id);
      assert.equal(body.user_id,id);result={user,status:"member"};
    }else if(method==="getUpdates"){
      offsets.push([id,body.offset]);
      const text=id===104?"/guard@robotcyb_guard_bot":"/ask@"+name+" Привет!";
      const m={chat:room,from:human(id===103?12:11),message_id:id,date,text};
      result=body.offset<=id?[{update_id:id,message:m}]:[];
    }else if(method==="sendMessage"){
      assert.ok(id===102||id===103);assert.equal(body.chat_id,room.id);
      posts.push([id,body.reply_parameters.message_id]);result={message_id:id+200,chat:room};
    }else if(method==="setMessageReaction"){
      assert.ok(id===102||id===103);assert.equal(body.chat_id,room.id);reactions.push(id);result=true;
    }else assert.fail(method);
    return Response.json({ok:true,result});
  });
  await tick(worker,staged,nominal);
  await tick(guard,{...sentinel,GUARD_USERNAME:observer.username},nominal);
  await tick(worker,staged,nominal);
  await tick(guard,{...sentinel,GUARD_USERNAME:observer.username},nominal);
  assert.deepEqual(posts.sort((a,b)=>a[0]-b[0]),[[102,102],[103,103]]);
  assert.deepEqual(reactions.sort(),[102,103]);
  assert.equal(chat.sql.prepare("SELECT count(*) n FROM agent_room_attempts WHERE state='confirmed'").get().n,2);
  assert.deepEqual(review.sql.prepare("SELECT seq,result,at FROM events").all().map(row=>[row.seq,row.result,row.at]),[[104,"observe-command",date*1000]]);
  assert.deepEqual(offsets.sort((a,b)=>a[0]-b[0]||a[1]-b[1]),[[102,0],[102,103],[103,0],[103,104],[104,0],[104,105]]);
  // Once the health throttle expires, an empty SCOUT queue must still
  // probe only the verified private room, never the legacy public topic.
  wall+=180000;
  await tick(worker,staged,nominal+180000);
  assert.equal(primary.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-health-v1'").get().content,"idle-member");
  assert.equal(posts.length,2);
  assert.equal(reactions.length,2);
});

test("idle SCOUT health fails closed on room, binding and bot identity drift",async t=>{
  const {env,primary}=scenario(t);
  let current=sunday,caseName, calls=[];
  t.mock.method(Date,"now",()=>current);
  t.mock.method(globalThis,"fetch",async(raw,options)=>{
    const url=new URL(raw);
    assert.equal(url.hostname,"api.telegram.org");
    assert.ok(url.pathname.startsWith("/bot102:fixture/"));
    const method=url.pathname.split("/").at(-1), body=JSON.parse(options.body);
    calls.push(method);
    let result;
    if(method==="getMe")result={...bot(SCOUT),id:caseName==="wrong-token-id"?999:102};
    else if(method==="getUpdates")result=[];
    else if(method==="getChat"){
      assert.equal(body.chat_id,room.id);
      result=caseName==="public-room"?{...room,username:"public"}:room;
    }else if(method==="getChatAdministrators"){
      assert.equal(body.chat_id,room.id);
      result=[{status:"creator",user:human(caseName==="wrong-owner"?99:11)}];
    }else if(method==="getChatMember"){
      assert.equal(body.chat_id,room.id);
      assert.equal(body.user_id,102);
      result={status:"member",user:caseName==="wrong-member"?bot(BOB):bot(SCOUT)};
    }else assert.fail(method);
    return Response.json({ok:true,result});
  });
  for(const [name,outcome,checkMember] of [
    ["valid","idle-member",true],
    ["wrong-member","idle-identity-unverified",true],
    ["public-room","idle-room-unverified",false],
    ["wrong-owner","idle-room-unverified",false],
    ["wrong-token-id","idle-room-unverified",false],
    ["missing-binding","idle-room-unverified",false],
  ]){
    caseName=name;calls=[];current+=180000;
    await tick(worker,{...env,MARKET_DB:undefined,SCOUT_BOT_TOKEN:"102:fixture",
      ...(name==="missing-binding"?{AGENT_ROOM_DB:undefined}:{})},current);
    assert.equal(primary.sql.prepare("SELECT content FROM everyday_items WHERE id='scout-health-v1'").get().content,outcome,name);
    assert.equal(calls.includes("getChatMember"),checkMember,name);
  }
});
