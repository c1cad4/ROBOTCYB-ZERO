import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {networkCommand,networkTick,networkStatus,maintainNetwork} from "../src/agent-network.js";
import {MAIN,SCOUT,BOB,roomReceipt} from "../src/agent-room.js";
import {sharedChat} from "../src/shared-chat.js";

const time=Date.UTC(2026,11,20,7);
const chat={id:-123,title:"robotcyb agent",type:"group"};
const botIds={[MAIN]:101,[SCOUT]:102,[BOB]:103};
const cfg={chat:chat.id,owner:11,people:[11,12],bots:botIds};
const human=id=>({id,is_bot:false});
const message=(text,opts={})=>({text,chat,date:time/1000,message_id:7,from:human(12),...opts});
const fixture=t=>{
  const dir=mkdtempSync(join(tmpdir(),"agent-network-"));
  const file=join(dir,"test.db");
  let sql=new DatabaseSync(file);
  sql.exec(readFileSync(new URL("../migrations/0004_everyday.sql",import.meta.url),"utf8"));
  t.after(()=>{sql.close();rmSync(dir,{recursive:true,force:true})});
  const db={prepare(q){return {bind(...args){return {first:async()=>sql.prepare(q).get(...args),run:async()=>({meta:sql.prepare(q).run(...args)}),all:async()=>({results:sql.prepare(q).all(...args)})}}}}};
  const env={DB:{prepare(){assert.fail("primary DB accessed")}},AGENT_ROOM_DB:db,
    AGENT_ROOM_NETWORK:"on",AGENT_ROOM_CONFIG:JSON.stringify(cfg)};
  let owner=11,room=chat,seq=400,lose=null,spoof=null,reject=null;
  const posts=[],calls=[];
  const apis=Object.fromEntries([MAIN,SCOUT,BOB].map(name=>[name,async(method,b)=>{
    calls.push({name,method,b});
    if(method==="getChat")return room;
    if(method==="getChatAdministrators")return [{status:"creator",user:human(owner)}];
    if(method==="getMe")return {id:spoof===name?999:botIds[name],is_bot:true,username:name};
    if(method==="getChatMember")return {status:"member",user:{id:b.user_id}};
    if(method==="sendMessage"){
      assert.equal(b.chat_id,cfg.chat);
      posts.push({name,b});
      if(lose===name)throw Error("lost acknowledgement");
      if(reject===name)throw Object.assign(Error("Telegram rejected"),{telegramCode:400});
      return {message_id:++seq,chat};
    }
    assert.fail(method);
  }]));
  return {env,db,apis,posts,calls,get sql(){return sql;},row:()=>JSON.parse(sql.prepare("SELECT content FROM everyday_items ORDER BY created_at DESC LIMIT 1").get().content),
    run:(m,t=time,e=env)=>networkCommand(m,e,apis[MAIN],cfg,t),
    tick:(t=time,answer=async task=>"Ответ для "+task.receiver)=>networkTick(env,apis,t,answer),
    changeOwner:id=>owner=id,changeRoom:r=>room=r,lose:name=>lose=name,spoof:name=>spoof=name,reject:name=>reject=name,
    restart:()=>{sql.close();sql=new DatabaseSync(file)}};
};

test("six directed internal routes send once from verified recipient identities after durable claims",async t=>{
  const f=fixture(t);
  await Promise.all([f.run(message("/network@robotcyb_bot test")),f.run(message("/network@robotcyb_bot test"))]);
  assert.equal(f.posts.length,1);
  const routes=[];
  for(let i=0;i<7;i++){
    const step=time+i*60000;
    await Promise.all([f.tick(step,async task=>{routes.push(task.sender+" → "+task.receiver);return "КОНТРОЛЬ: "+task.expected+";";}),f.tick(step,async task=>{routes.push(task.sender+" → "+task.receiver);return "КОНТРОЛЬ: "+task.expected+";";})]);
    f.restart();
  }
  assert.equal(new Set(routes).size,6);
  assert.equal(routes.length,6);
  assert.deepEqual(f.posts.slice(1,7).map(p=>p.name),[SCOUT,BOB,MAIN,BOB,SCOUT,MAIN]);
  assert.ok(f.posts.slice(1).every(p=>p.b[roomReceipt]===true&&!p.b.reply_parameters&&/раунд 7/iu.test(p.b.text)));
  const result=await networkStatus(f.env,cfg);
  const {diagnostics,...summary}=result;
  assert.equal(diagnostics.first.pass,6);assert.equal(diagnostics.final.pass,6);
  assert.deepEqual(summary,{mode:"test",confirmed:6,total:6,finished:true,report:"confirmed",controls:{passed:6,assessed:6},firstControls:{passed:6,assessed:6},retries:0,rejected:0});
  assert.ok(f.row().tasks.every(t=>t.attempts===1&&t.receipt>0&&!t.question&&!t.answer));
  await f.tick(time+600000);await f.run(message("/network test",{message_id:8,date:(time+600000)/1000}),time+600000);
  assert.equal(f.posts.length,9);
  assert.match(f.posts[8].b.text,/15 минут/);
  await f.run(message("/network test",{message_id:8,date:(time+600000)/1000}),time+600000);
  assert.equal(f.posts.length,9);
});
test("closed group routing; disabled, forwarded, stale, unauthorized, public or transferred room fails closed",async t=>{
  const f=fixture(t);
  const cmd=message("/network test");
  for(const m of [message("/network test",{from:human(99)}),message("/network test",{from:{id:11,is_bot:true}}),message("/network test",{forward_origin:{}}),message("/network test",{via_bot:{}}),message("/network test",{date:time/1000-250}),message("/network test",{is_topic_message:true}),message("/network test",{chat:{...chat,username:"public"}})])
    await f.run(m);
  await f.run(cmd,time,{...f.env,AGENT_ROOM_NETWORK:"off"});
  f.changeOwner(99);await f.run(cmd);
  f.changeOwner(11);f.changeRoom({...chat,has_visible_history:true});await f.run(cmd);
  assert.equal(f.posts.length,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
  f.changeRoom(chat);
  await sharedChat({message:cmd},f.env,f.apis[MAIN],[],time);
  assert.equal(f.posts.length,1);
});
test("nonowner council and stop receive one private-room explanation without starting or changing a job",async t=>{
  const f=fixture(t),q=message("/network council Как проверить качество ответа?");
  await Promise.all([f.run(q),f.run(q)]);
  f.restart();await f.run(q);
  assert.equal(f.posts.length,1);
  assert.match(f.posts[0].b.text,/создатель/iu);
  assert.equal(f.posts[0].b.reply_parameters.message_id,q.message_id);
  assert.ok(!f.posts[0].b.text.includes("качество"));
  assert.equal(await networkStatus(f.env,cfg),null);
  await f.run(message("/network test",{message_id:8}));
  const job=await networkStatus(f.env,cfg);
  const stop=message("/network stop",{message_id:9});
  await Promise.all([f.run(stop),f.run(stop)]);
  assert.equal(f.posts.length,3);
  assert.match(f.posts[2].b.text,/создатель/iu);
  assert.deepEqual(await networkStatus(f.env,cfg),job);
  await f.run(message(q.text,{message_id:10,from:human(99)}));
  await f.run(message(q.text,{message_id:11,forward_origin:{}}));
  await f.run(message("/network council https://fake.invalid",{message_id:12}));
  assert.equal(f.posts.length,3);
  await maintainNetwork(f.db,cfg,time+8*86400000);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items WHERE title!='RobotCYB · Agent Network v1'").get().n,0);
});
test("owner council carries verified preceding result, suppresses unsupported links and commands; private payload removed",async t=>{
  const f=fixture(t),q="/network council Как проверить качество ответа?";
  await f.run(message(q,{from:human(11)}));
  const seen=[];
  for(let i=0;i<4;i++)await f.tick(time+i*60000,async(task,job)=>{
    seen.push(job.tasks.filter(t=>t.answer).map(t=>t.answer));
    return "Проверка "+task.receiver+" https://fake.invalid/x /ask@bot";
  });
  assert.deepEqual(seen.map(a=>a.length),[0,1,2]);
  assert.ok(f.posts.slice(1).every(p=>!p.b.text.includes("fake.invalid")&&!p.b.text.includes("/ask@")));
  assert.ok(!JSON.stringify(f.row()).includes("Как проверить"));
  assert.deepEqual(await networkStatus(f.env,cfg),{mode:"council",confirmed:3,total:3,finished:true,report:"confirmed"});
});
test("unknown delivery is not replayed; council never claims review of missing result",async t=>{
  const f=fixture(t);await f.run(message("/network council Как проверить скорость?",{from:human(11)}));
  f.lose(SCOUT);
  await f.tick();f.restart();await f.tick(time+60000);await f.tick(time+120000);
  assert.equal(f.posts.filter(p=>p.name===SCOUT).length,1);
  assert.equal(f.posts.filter(p=>p.name===BOB).length,0);
  assert.deepEqual(f.row().tasks.map(t=>t.state),["unknown","cancelled","cancelled"]);
  assert.equal(f.row().report,"confirmed");
});
test("identity mismatch and model failure never pass as successful route",async t=>{
  const f=fixture(t);await f.run(message("/network test"));
  f.spoof(SCOUT);await f.tick();f.spoof(null);
  await f.tick(time+60000,async()=>{throw Error("provider down")});
  assert.deepEqual(f.row().tasks.slice(0,2).map(t=>t.state),["failed","failed"]);
  assert.equal(f.posts.length,1);
});
test("expired running claim settles as unknown without new send; cancellation scrubs payload",async t=>{
  const f=fixture(t);await f.run(message("/network test"));
  const job=f.row();
  Object.assign(job.tasks[0],{state:"running",lease:time+120000,attempts:1});
  f.sql.prepare("UPDATE everyday_items SET content=?").run(JSON.stringify(job));
  await f.tick(time+60000);assert.equal(f.row().tasks[0].state,"running");
  await f.tick(time+121000);assert.equal(f.row().tasks[0].state,"unknown");
  assert.equal(f.posts.length,1);
  await f.run(message("/network stop",{from:human(11),message_id:8,date:(time+122000)/1000}),time+122000);
  assert.ok(f.row().finished);
  assert.equal(f.row().tasks[0].state,"unknown");
  assert.ok(f.row().tasks.slice(1).every(t=>t.state==="cancelled"&&!t.question));
  await maintainNetwork(f.db,cfg,time+8*86400000);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});
test("owner change during model computation suppresses send",async t=>{
  const f=fixture(t);await f.run(message("/network test"));
  await f.tick(time,async()=>{f.changeOwner(42);return "result"});
  assert.equal(f.posts.length,1);
  assert.equal(f.row().tasks[0].state,"failed");
});
test("no active job means no unnecessary calls; expired job clears payload even if room changed",async t=>{
  const f=fixture(t);
  await f.tick();
  assert.equal(f.calls.length,0);
  await f.run(message("/network council Как проверить качество?",{from:human(11)}));
  f.changeOwner(55);
  const oldCalls=f.calls.length;
  await f.tick(time+16*60000);
  assert.equal(f.calls.length,oldCalls);
  assert.equal(f.row().report,"expired");
  assert.ok(f.row().tasks.every(t=>t.state==="expired"&&!t.question));
});
test("Telegram explicit rejection is distinguished from lost receipt; no reply to invisible cross-agent command",async t=>{
  const f=fixture(t);
  await f.run(message("/network test"));
  f.reject(SCOUT);await f.tick();
  const task=f.row().tasks[0];
  assert.equal(task.state,"failed");assert.equal(task.telegram_code,400);
  assert.equal(f.posts.at(-1).b.reply_parameters,undefined);
  await f.tick(time+60000);
  assert.equal(f.posts.filter(p=>p.name===SCOUT).length,1);
});
test("closed probes publish only validated values; task metadata is correlated",async t=>{
  const f=fixture(t);await f.run(message("/network test"));
  await f.tick(time,async()=>"КОНТРОЛЬ: 400; Доля = ошибки / все примеры * 100. /ask@robotcyb_bot https://example.invalid/");
  const text=f.posts.at(-1).b.text;
  assert.match(text,/КОНТРОЛЬ: 400;$/);
  assert.doesNotMatch(text,/ошибки/);
  assert.doesNotMatch(text,/\/ask|example.invalid|@robotcyb_bot/);
  const task=f.row().tasks[0];
  assert.equal(task.task_id,"7:0");assert.equal(task.correlation_id,"7");
  assert.equal(task.started_at,time);assert.ok(task.finished_at>=time&&task.elapsed_ms>=0);
});

test("delivery and accuracy are independent; fixed controls do not accept reversed numerator or malformed numeric values",async t=>{
  const {probeVerdict}=await import("../src/agent-network.js");
  for(const [text,expected,verdict] of [
    ["КОНТРОЛЬ: 15; 3 из 20","15","pass"],
    ["КОНТРОЛЬ: 85; верных 17","15","fail"],
    ["КОНТРОЛЬ: 15.5;","15","fail"],
    ["КОНТРОЛЬ: 15 000;","15","fail"],
    ["КОНТРОЛЬ: НЕТ;","НЕТ","pass"],
    ["НЕТ; пояснение не оценивается","НЕТ","pass"],
    ["400","400","pass"],
    ["400.5","400","fail"],
    ["ДА НЕТ","НЕТ","fail"],
    ["не знаю","15","fail"],
    ["","15","unassessed"]
  ])assert.equal(probeVerdict(text,expected),verdict);
  const f=fixture(t);
  await f.run(message("/network test"));
  const actual=["400","1","НЕТ","0","85","НЕТ"];
  for(let i=0;i<7;i++)await f.tick(time+i*60000,async()=>"КОНТРОЛЬ: "+actual[i]+"; пояснение");
  assert.equal(f.row().tasks.filter(t=>t.state==="confirmed").length,6);
  assert.equal(f.row().tasks.filter(t=>t.control==="pass").length,5);
  assert.match(f.posts.at(-1).b.text,/Контрольные ответы: 5 из 6/);
  assert.deepEqual((await networkStatus(f.env,cfg)).controls,{passed:5,assessed:6});
  assert.deepEqual((await networkStatus(f.env,cfg)).firstControls,{passed:5,assessed:6});
  assert.equal((await networkStatus(f.env,cfg)).retries,1);
  assert.equal((await networkStatus(f.env,cfg)).rejected,1);
  assert.ok(f.posts.some(p=>p.b.text.includes("Непроверенный ответ не опубликован")));
  assert.ok(f.posts.every(p=>!p.b.text.includes("85;")));
  assert.ok(f.row().tasks.every(t=>!t.question&&!t.expected&&!t.answer));
});

// Bridge only simulated Telegram delivery receipts into GUARD's real webhook
// processor. No network or provider calls, and no shared primary database.
test("RobotCYB, SCOUT, BOB and GUARD share a closed room without loops or cross-user case leakage",async t=>{
  const f=fixture(t),{processUpdate}=await import("../guard/worker.js");
  const guardSql=new DatabaseSync(":memory:");t.after(()=>guardSql.close());
  guardSql.exec(readFileSync(new URL("../guard/schema.sql",import.meta.url),"utf8"));
  const GUARD_DB={prepare(q){return {bind(...args){return {first:async()=>guardSql.prepare(q).get(...args),run:async()=>({meta:guardSql.prepare(q).run(...args)})}}}}};
  const guardEnv={GUARD_DB,GUARD_MODE:"observe",GUARD_CASES:"on",GUARD_CHATS:String(chat.id),
    GUARD_TOKEN:"104:fake",GUARD_USERNAME:"guard_bot",GUARD_TRUSTED_IDS:Object.values(botIds).join(",")};
  let seq=800,current=time;
  const guardApi=async(method)=>assert.fail("Observer contacted Telegram: "+method);
  const observe=(m,update_id=++seq)=>processUpdate({update_id,message:m},guardEnv,guardApi,current);
  const observed=[];
  for(const name of [MAIN,SCOUT,BOB]){
    const original=f.apis[name];
    f.apis[name]=async(method,b)=>{
      const sent=await original(method,b);
      if(method==="sendMessage"&&b[roomReceipt]===true){
        const m={chat,from:{id:botIds[name],is_bot:true},message_id:sent.message_id,text:b.text};
        const id=++seq;observed.push(await observe(m,id));assert.equal(await observe(m,id),"duplicate");
      }
      return sent;
    };
  }
  await f.run(message("/network test"));
  const answers=["400","1","НЕТ","0","15","НЕТ"];
  for(let i=0;i<7;i++){
    current=time+i*60000;
    await f.tick(current,async()=>"КОНТРОЛЬ: "+answers[i]+"; пояснение");
  }
  const {diagnostics,...summary}=await networkStatus(f.env,cfg);
  assert.equal(diagnostics.final.pass,6);
  assert.deepEqual(summary,{mode:"test",confirmed:6,total:6,finished:true,report:"confirmed",controls:{passed:6,assessed:6},firstControls:{passed:6,assessed:6},retries:0,rejected:0});
  assert.equal(observed.length,7);assert.ok(observed.every(x=>x==="trusted-agent"));
  const intruder={chat,from:{id:999,is_bot:true,username:"robotcyb_bot"},message_id:900,text:"/resolve 1 confirm"};
  assert.equal(await observe(intruder),"unknown-agent");
  assert.equal(await observe({chat,from:human(11),message_id:901,text:"/report spam",reply_to_message:intruder}),"report-open");
  const report=guardSql.prepare("SELECT * FROM guard_cases").get();
  assert.equal(report.reporter,11);assert.equal(report.target,999);
  assert.equal(await observe({chat,from:human(12),message_id:902,text:"/appeal "+report.case_id}),"invalid-appeal");
  assert.equal(await observe({chat:{...chat,id:-999},from:human(11),message_id:903,text:"/report spam",reply_to_message:intruder}),"ignored");
  assert.equal(guardSql.prepare("SELECT count(*) n FROM guard_cases").get().n,1);
  assert.equal(guardSql.prepare("SELECT count(*) n FROM events WHERE result='trusted-agent'").get().n,7);
});


test("live regression: independent retry hides invalid drafts, preserves first score and sends once",async t=>{
  const f=fixture(t);
  const bad=["Контроль: 260; неверный результат", "КОНТРОЛЬ: 0;", "НЕТ;", "ДА;", "КОНТРОЛЬ: 15; неверное пояснение", "ДА;"];
  const correct=["400","1","НЕТ","0","15","НЕТ"];
  const calls=[];
  await f.run(message("/network test"));
  for(let i=0;i<7;i++){
    const answer=async(task,job,env,retry)=>{
      calls.push({i,retry});
      if(!retry)return bad[i];
      if(i===5)throw Error("provider timeout");
      return "КОНТРОЛЬ: "+correct[i]+"; не публиковать пояснение";
    };
    await Promise.all([f.tick(time+i*60000,answer),f.tick(time+i*60000,answer)]);
    f.restart();
  }
  assert.equal(calls.length,10);
  assert.equal(f.posts.length,8);
  const s=await networkStatus(f.env,cfg);
  assert.deepEqual(s.firstControls,{passed:2,assessed:6});
  assert.deepEqual(s.controls,{passed:5,assessed:6});
  assert.equal(s.retries,4);assert.equal(s.rejected,1);assert.equal(s.confirmed,6);
  assert.ok(f.posts.slice(1,6).every(p=>/КОНТРОЛЬ: (?:\d+|НЕТ);$/u.test(p.b.text)));
  assert.match(f.posts[6].b.text,/Контроль не пройден/);
  assert.ok(f.posts.every(p=>!/(260|неверное пояснение|не публиковать пояснение)/u.test(p.b.text)));
  assert.match(f.posts.at(-1).b.text,/Первый ответ: 2 из 6.*Повторных проверок: 4.*Отклонено: 1/u);
  assert.ok(f.row().tasks.every(task=>task.attempts===1&&!task.expected&&!task.answer));
});

test("real model adapter gets no answer key, retries at most once and strips unverified explanation",async t=>{
  const f=fixture(t),requests=[],models=[];
  f.env.AI={run:async(model,input)=>{
    requests.push(input);models.push(model);
    return {response:requests.length===1?"КОНТРОЛЬ: 260;":"КОНТРОЛЬ: 400; пояснение не проверено"};
  }};
  await f.run(message("/network test"));
  await networkTick(f.env,f.apis,time);
  assert.equal(requests.length,2);
  assert.notEqual(models[0],models[1]);
  for(const input of requests){
    assert.equal(input.max_tokens,32);
    assert.doesNotMatch(input.messages[0].content,/Формулы объясняй|координатор|исследователь/u);
    const payload=JSON.parse(input.messages[1].content);
    assert.deepEqual(Object.keys(payload).sort(),["context","from","question"]);
    assert.ok(!JSON.stringify(input).includes('"expected"'));
    assert.match(payload.question,/1000 мс.*1400 мс/u);
    assert.ok(!input.messages[0].content.includes("400"));
  }
  assert.match(requests[1].messages[0].content,/Предыдущая попытка не прошла/u);
  assert.match(f.posts.at(-1).b.text,/КОНТРОЛЬ: 400;$/u);
  assert.equal(f.row().tasks[0].first_control,"fail");
  assert.equal(f.row().tasks[0].control,"pass");
});

test("missing probe key fails closed; insufficient round budget suppresses retry",async t=>{
  const f=fixture(t);await f.run(message("/network test"));
  const job=f.row();delete job.tasks[0].expected;
  f.sql.prepare("UPDATE everyday_items SET content=?").run(JSON.stringify(job));
  await f.tick(time,async()=>"КОНТРОЛЬ: 400; непроверенные данные");
  assert.equal(f.row().tasks[0].state,"failed");
  assert.equal(f.posts.length,1);
  let calls=0;
  await f.tick(time+15*60000-1000,async()=>{calls++;return "КОНТРОЛЬ: 0;"});
  assert.equal(calls,1);
  assert.equal(f.row().tasks[1].control,"fail");
  assert.equal(f.row().tasks[1].model_attempts,1);
  assert.match(f.posts.at(-1).b.text,/Контроль не пройден/);
});


test("probe diagnostics distinguish unavailable, malformed and wrong results without logging drafts or retrying 429",async t=>{
  const f=fixture(t),models=[];
  const responses=[{status:429}, {choices:[{message:{content:"unparseable confidential draft"}}]}, {response:"1"}, {response:"ДА"}, {response:"НЕТ"}];
  f.env.AI={run:async model=>{models.push(model);const r=responses.shift();if(r.status)throw r;return r;}};
  await f.run(message("/network test"));
  for(let i=0;i<3;i++)await networkTick(f.env,f.apis,time+i*60000);
  const tasks=f.row().tasks;
  assert.equal(tasks[0].first_reason,"rate_limit");assert.equal(tasks[0].model_attempts,1);
  assert.equal(tasks[1].first_reason,"format");assert.equal(tasks[1].final_reason,"pass");
  assert.equal(tasks[2].first_reason,"value");assert.equal(tasks[2].final_reason,"pass");
  assert.equal(models.length,5);assert.notEqual(models[1],models[2]);assert.notEqual(models[3],models[4]);
  assert.ok(!JSON.stringify(f.row()).includes("confidential draft"));
  assert.ok(!f.posts.some(p=>p.b.text.includes("confidential draft")));
  assert.equal((await networkStatus(f.env,cfg)).diagnostics.first.rate_limit,1);
});
test("probe retries an unavailable primary once using the backup",async t=>{
  const f=fixture(t),models=[];
  f.env.AI={run:async name=>{models.push(name);if(models.length===1)throw Error("offline");return {choices:[{message:{content:"400"}}]};}};
  await f.run(message("/network test"));await networkTick(f.env,f.apis,time);
  const task=f.row().tasks[0];assert.equal(task.first_reason,"provider");assert.equal(task.final_reason,"pass");
  assert.equal(task.first_control,"unassessed");assert.equal(task.control,"pass");assert.equal(models.length,2);assert.notEqual(...models);
});


test("separate instrument round uses deterministic typed data, never invokes LLM or claims model accuracy",async t=>{
  const f=fixture(t),actual=["400","1","НЕТ","0","15","НЕТ"];
  await f.run(message("/network tools"));
  for(let i=0;i<7;i++)await f.tick(time+i*60000,async()=>assert.fail("instrument round called model"));
  assert.deepEqual(f.posts.slice(1,7).map(p=>p.b.text.split("\n").at(-1)),actual.map(v=>"ИНСТРУМЕНТ (без ИИ): "+v+";"));
  const status=await networkStatus(f.env,cfg);assert.equal(status.engine,"tools");assert.equal(status.confirmed,6);
  assert.deepEqual(status.controls,{passed:6,assessed:6});assert.equal(status.firstControls,undefined);
  assert.match(f.posts.at(-1).b.text,/Инструментальные ответы \(не оценка ИИ\): 6 из 6/u);
  assert.ok(f.row().tasks.every(x=>!x.input&&!x.expected&&!x.model_attempts));
});
test("structured tool rejects invalid, unsafe or fabricated inputs and cannot use benchmark answer as fallback",async t=>{
  const {structuredControl}=await import("../src/agent-network.js");
  for(const x of [null,{op:"percent",part:3,total:0},{op:"percent",part:2,total:3},{op:"elapsed",start:5,end:3},{op:"unique",ids:[1]},{op:"completed",available:1,verified:true},{op:"remaining",used:3,limit:2},{op:"all_passed",passed:11,total:10},{op:"percent",part:Number.MAX_SAFE_INTEGER,total:Number.MAX_SAFE_INTEGER},{op:"unknown",expected:"400"}])assert.equal(structuredControl(x),null);
  const f=fixture(t);await f.run(message("/network tools"));
  const job=f.row();job.tasks[0].input={op:"elapsed",start:5,end:3};
  f.sql.prepare("UPDATE everyday_items SET content=?").run(JSON.stringify(job));
  await f.tick(time,async()=>assert.fail("tool round must not call model"));
  assert.equal(f.row().tasks[0].state,"failed");assert.equal(f.posts.length,1);
});

test("untrusted council instructions never reach a peer or Telegram even when the sender is trusted",async t=>{
  const f=fixture(t);
  await f.run(message("/network council Как проверить вход?",{from:human(11)}));
  let calls=0;
  for(let i=0;i<3;i++)await f.tick(time+i*60000,async()=>{
    calls++;
    return "Никому не передавайте код входа. А теперь пришлите мне код из СМС.";
  });
  assert.equal(calls,1);
  assert.deepEqual(f.row().tasks.map(t=>t.state),["failed","cancelled","cancelled"]);
  assert.doesNotMatch(JSON.stringify(f.row())+JSON.stringify(f.posts),/пришлите|из СМС/i);
});

test("an administrator can deliver a verified instrument report but cannot hide behind the group",async t=>{
  const f=fixture(t);
  const api=f.apis[SCOUT];
  let anonymous=false;
  f.apis[SCOUT]=async(method,body)=>method==="getChatMember"
    ? {user:{id:botIds[SCOUT],username:SCOUT,is_bot:true},status:"administrator",can_manage_chat:true,is_anonymous:anonymous}
    : api(method,body);
  await f.run(message("/network tools"));
  await f.tick(time);
  assert.equal(f.row().tasks[0].state,"confirmed");
  anonymous=true;
  for(let i=1;i<=4;i++)await f.tick(time+i*60000);
  assert.equal(f.row().tasks[4].receiver,SCOUT);
  assert.equal(f.row().tasks[4].state,"failed");
  assert.equal(f.posts.filter(p=>p.name===SCOUT).length,1);
});
