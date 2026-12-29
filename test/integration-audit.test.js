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


import {mediaUpdate} from "../src/media-jobs.js";
function audit(t){
 const f=fixture(t),calls=[];
 f.env.PUBLIC_PRIVATE_ACCESS="true";
 const api=async(method,body)=>{
   if(method==="getChatAdministrators")return [{user:{id:11},status:"creator"}];
   calls.push({method,body});
   return {message_id:calls.length};
 };
 const group=async(id,text,extras={})=>{
   const n=calls.length;
   await handleUpdate({message:f.message(id,text,{chat:{id:-777,type:"supergroup"},from:{id,first_name:"Actor"+id},...extras})},f.env,api,f.time);
   return calls[n]?.body.text;
 };
 const ask=async(id,text,extras={})=>(await f.sendMessage(id,text,extras)).at(-1)?.body;
 return {...f,group,ask};
}
test("audit private deletion severs team links, stops initiative and preserves peers",async t=>{
 const f=audit(t);
 await f.group(11,"/team создать Общая");
 await f.group(11,"/team задача Собрать рамки");
 await f.group(11,"/team взять 1");
 await f.group(12,"/team задача Полить");
 await f.group(12,"/team взять 2");
 await f.group(11,"/social активно ферма");
 await f.group(11,"/council добавить",{reply_to_message:{chat:{id:-777},from:{is_bot:true,id:91,username:"peer_bot"}}});
 await f.group(11,"/council вопрос Как проверить расход?");
 await f.ask(11,"Исправь цель: ЛичнаяТайна");
 await f.ask(12,"Исправь цель: ДругаяТайна");
 const file=JSON.parse(await (await f.ask(11,"/export_data")).document.text());
 assert.match(JSON.stringify(file),/ЛичнаяТайна/);
 assert.doesNotMatch(JSON.stringify(file),/ДругаяТайна|Собрать рамки/);
 const token=(await f.ask(11,"/delete_data")).reply_markup.inline_keyboard[0][0].callback_data;
 await f.click(12,token);
 assert.match(await f.group(12,"/team дела"),/Actor11/);
 await f.click(11,token);
 const view=await f.group(12,"/team дела");
 assert.match(view,/Собрать рамки/);assert.match(view,/Actor12/);assert.doesNotMatch(view,/Actor11/);
 const rows=f.sqlite.prepare("SELECT message_id,content,due_at FROM everyday_items WHERE owner_id=-777").all();
 assert.equal(rows.length,3);
 assert.ok(rows.every(r=>r.due_at===null));
 assert.doesNotMatch(JSON.stringify(rows),/"author":11|Actor11|проверить расход/);
 assert.equal(JSON.parse(rows.find(r=>r.message_id===-9).content).round,undefined);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE owner_id=11").get().n,0);
 assert.equal((await personalityStore(f.env.DB).read(12)).personal.goal,"ДругаяТайна");
});
test("audit group commands bypass AI, public private access does not open groups or bot DMs",async t=>{
 const f=audit(t);
 let count=0;
 f.env.AI={run:async()=>{count++;return {response:"wrong"}}};
 for(const cmd of ["/balance","/office","КП для Иван","Исправь цель: Тест","Отчёт руководителя"]){
  const result=await f.group(11,"@robotcyb_bot "+cmd,{entities:[{type:"mention",offset:0,length:13}]});
  assert.equal(result,"Для личных записей, напоминаний и подписок открой чат со мной.");
 }
 assert.equal(count,0);
 assert.equal(await f.group(333,"/team дела"),undefined);
 const message=f.message(555,"/start",{from:{id:555,is_bot:true}});
 assert.equal(mediaUpdate({message:{...message,voice:{file_id:"test"}}},["555"]),null);
 assert.equal(await f.ask(555,"/start",{from:message.from}),undefined);
 assert.match((await f.ask(333,"/start")).text,/RobotCYB/);
});
test("audit cross-stack purchase, order, cost, export, trial and account separation",async t=>{
 const f=audit(t);
 await f.ask(11,"Заказ Север: 50 яиц за 1000");
 const offer=await f.ask(11,"КП для Север");
 assert.match(await offer.document.text(),/50 яиц/);
 assert.match((await f.ask(11,"План выпуска яиц остаток 20")).text,/произвести · 30/);
 assert.match((await f.ask(12,"План выпуска яиц остаток 20")).text,/произвести · 0/);
 await f.click(11,"eco:apply:business");
 assert.match((await f.ask(11,"/balance")).text,/из 200/);
 assert.doesNotMatch((await f.ask(12,"/balance")).text,/Бизнес/);
 const before=await f.ask(11,"Отчёт руководителя");
 assert.match(before.text,/Разница по кассе, ₽ · 0/);
 const purchase=await f.ask(11,"Купил 40 кг пшеница за 1350 у Ивана, запиши");
 assert.match(purchase.text,/Записал/);
 assert.match((await f.ask(11,"Сравни поставщиков пшеница")).text,/33,75/);
 assert.match((await f.ask(11,"Сводка по теме пшеница")).text,/Ивана/);
});
test("audit public Oracle session failure does not imply pilot restriction",async t=>{
 const f=audit(t);
 const response=await worker.fetch(new Request("https://robotcyb-zero-staging.dmitry-suh.workers.dev/oracle/api",{method:"POST",body:"{}"}),f.env);
 assert.equal(response.status,403);
 assert.match((await response.json()).error,/сеанс Telegram/);
});
import {getImageRequest} from "../src/images.js";
import {correctCommand} from "../src/natural.js";

test("rc media queue and prompt agree on polite requests, questions and forwards",t=>{
  const f=fixture(t);
  for(const verb of ["нарисуй","нарисуи","наресуй","нарисуйй"]){
    const message=f.message(11,"Циб, "+verb+" мне, пожалуйста, французского бульдога");
    assert.equal(getImageRequest(message),"французского бульдога");
    assert.equal(mediaUpdate({message},["11"])?.kind,"document");
    for(const flag of [{forward_date:123},{forward_origin:{type:"user"}}])
      assert.equal(mediaUpdate({message:{...message,...flag}},["11"]),null);
  }
  assert.equal(getImageRequest(f.message(11,"Французский бульдог?")),null);
});
test("rc onboarding, tools round trip and help without AI",async t=>{
  const f=fixture(t);
  const keys=b=>b.reply_markup.inline_keyboard.flat().map(k=>k.callback_data);
  assert.ok(keys((await f.sendMessage(11,"/start")).at(-1).body).includes("help:try"));
  const demo=(await f.click(11,"help:try")).at(-1).body;
  assert.match(demo.text,/33,75/);
  for(const k of ["help:time","help:media"]){
    assert.ok(keys(demo).includes(k));
    assert.ok(keys((await f.click(11,k)).at(-1).body).includes("home"));
  }
  assert.equal(f.sqlite.prepare("select count(*) n from cases").get().n,0);
  assert.ok(keys((await f.sendMessage(11,"Циб, что ты умеешь?")).at(-1).body).includes("hub:tools"));
  const tools=(await f.click(11,"hub:tools")).at(-1).body;
  assert.equal(tools.reply_markup.inline_keyboard.length,5);
  assert.ok(keys(tools).includes("hub:more"));
  assert.ok(keys((await f.click(11,"hub:more")).at(-1).body).includes("hub:tools"));
});
test("rc reminder correction preserves quoted note and task",async t=>{
  const f=fixture(t);
  const input="Циб, пожалуйста, напомнги мне сегодя в 12 - 47 купить комбикорм";
  assert.equal(correctCommand("Запиши "+input),"Запиши "+input);
  const result=(await f.sendMessage(11,input)).at(-1).body;
  assert.match(result.text,/12:47/);
  assert.match(result.text,/комбикорм/iu);
});

test("rc13 Russian menu and memory follow user settings across Telegram clients",async t=>{
  const f=fixture(t);
  const from={id:11,language_code:"en"};
  for(const [cmd,re] of [["/memory",/Здесь появятся/],["/status",/RobotCYB работает/]]){
    assert.match((await f.sendMessage(11,cmd,{from})).at(-1).body.text,re);
  }
  await f.click(11,"hub:en");
  assert.match((await f.sendMessage(11,"/status")).at(-1).body.text,/is running/);
  assert.match((await f.sendMessage(12,"/status")).at(-1).body.text,/работает/);
});
test("rc13 relative reminder never precedes requested delay and matches cron minute",async t=>{
  const f=fixture(t);
  const response=await f.sendMessage(11,"Напомни через 2 минуты проверить насос",{},f.time+25000);
  assert.match(response.at(-1).body.text,/10:03/);
  const {due_at}=f.sqlite.prepare("SELECT due_at FROM everyday_items WHERE kind='reminder' AND state='saved'").get();
  assert.equal(due_at,f.time+180000);
});
test("rc13 partial mint price does not leak to other project or pool quantities",async t=>{
  const {marketReply}=await import("../src/market.js?rc13");
  let reads=0;
  t.mock.method(globalThis,"fetch",async url=>{
    if(!String(url).includes("/token_price/"))return new Response(null,{status:429});
    reads++;
    return Response.json({data:{attributes:{token_prices:{"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump":"0.001"}}}});
  });
  const result=await marketReply("Наши токены",{});
  assert.equal(reads,1);
  assert.match(result.split("CicadaFarm")[0],/Справочная цена/);
  assert.doesNotMatch(result.split("CicadaFarm")[1],/Справочная цена/);
  assert.doesNotMatch(result,/Ликвидность пула:/);
});

test("audio through webhook respects language, transcript-only intent and duplicate delivery",async t=>{
  const f=fixture(t),sent=[];
  f.env.AI={run:async()=>({text:"Напомни через 5 минут купить яблоки"})};
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    if(url.endsWith("/getFile"))return Response.json({ok:true,result:{file_path:"voice/test.ogg"}});
    if(url.endsWith(".ogg"))return new Response("audio");
    if(url.endsWith("/sendMessage"))sent.push(JSON.parse(options.body).text);
    return Response.json({ok:true,result:{message_id:77}});
  });
  for(const [kind,id,caption] of [["voice",11,"Только текст"],["audio",12,""]]){
    if(id===12)await f.click(12,"hub:en");
    const message=f.message(id,"",{from:{id,language_code:id===11?"en":"ru"},caption,[kind]:{file_id:"abc",duration:3}});
    sent.length=0;
    for(let i=0;i<2;i++){
      const req=new Request("https://worker.test/telegram",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":f.env.TELEGRAM_WEBHOOK_SECRET},body:JSON.stringify({message})});
      assert.equal((await worker.fetch(req,f.env)).status,200);
    }
    assert.equal(sent.length,2);
    assert.match(sent[0],id===11?/Файл получил/:/File received/);
    assert.match(sent[1],/^🎙 Напомни/);
  }
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE kind='reminder'").get().n,0);
});
test("receipt tries alternate vision output without posting an expense",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  f.env.AI={run:async name=>{
    if(name.includes("gemma")) throw Error("offline");
    return {choices:[{message:{content:"Итого 1400 ₽\nПОКУПКА: 35 кг корма за 1400"}}]};
  }};
  const photo={photo:[{file_id:"abc"}],caption:"Разбери чек"};
  const reply=(await f.sendMessage(11,"",photo)).at(-1).body;
  assert.match(reply.text,/Проверь покупку.*1\s400/);
  assert.match(reply.text,/40.*кг/);
  f.env.AI={run:async()=>({})};
  assert.match((await f.sendMessage(11,"",photo)).at(-1).body.text,/Не смог прочитать чек/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved'").get().n,0);
});
test("receipt conversion after model outage is read-only even with embedded commands",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  f.env.AI={run:async()=>({}),toMarkdown:async()=>({format:"text",data:"ИТОГО 930 рублей\nПОКУПКА: сено за 930"})};
  const reply=(await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек"})).at(-1).body;
  assert.match(reply.text,/ИТОГО 930/);
  assert.equal(reply.reply_markup?.inline_keyboard?.flat().some(x=>x.callback_data.startsWith("saveitem:"))??false,false);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});
test("text receipt requires a unique total and a matching item before confirmation",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"docs/r.pdf"}}):new Response("pdf"));
  const file={document:{file_id:"abc",file_name:"r.pdf"},caption:"Разбери чек"};
  for(const [suffix,ok] of [["1400,00 руб.",true],["1500 руб.",false],["1400 руб.\nИТОГО 200 руб.",false],["1400 USD",false]]){
    f.env.AI={toMarkdown:async()=>({data:"Корм для кур 35 кг\n1 шт. x 1400,00 руб.\nИТОГО "+suffix})};
    const reply=(await f.sendMessage(11,"",file)).at(-1).body;
    assert.equal(reply.text.includes("Проверь покупку"),ok);
  }
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved'").get().n,0);
});
test("late primary receipt response remains valid during fallback",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  const real=globalThis.setTimeout;
  t.mock.method(globalThis,"setTimeout",(fn,ms,...args)=>real(fn,ms===4500?5:ms,...args));
  let release,calls=0;
  f.env.AI={run:async()=>{
    calls++;
    if(calls===1)return new Promise(resolve=>{release=resolve});
    release({response:"Итого 1400 ₽\nПОКУПКА: корм за 1400"});
    return new Promise(()=>{});
  }};
  const results=await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек"});
  assert.equal(calls,2);
  assert.equal(results.length,1);
  assert.match(results[0].body.text,/Проверь покупку/);
});
test("receipt conversion wins even when all vision calls hang",async t=>{
 const f=fixture(t);
 t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
   ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
 const real=globalThis.setTimeout;
 t.mock.method(globalThis,"setTimeout",(fn,ms,...args)=>real(fn,[4500,3000].includes(ms)?3:ms,...args));
 f.env.AI={run:()=>new Promise(()=>{}),toMarkdown:async()=>({data:"ИТОГ 720 ₽"})};
 const results=await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек"});
 assert.equal(results.length,1);assert.match(results[0].body.text,/ИТОГ 720/);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});

test("photo receipts suppress unsafe purchase drafts and accept one matching RUB total",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  const photo={photo:[{file_id:"pic"}],caption:"Разбери чек"};
  for(const [text,valid] of [
    ["Итого 1400 ₽\nПОКУПКА: корм за 1500",false],
    ["Итого 1400 USD\nПОКУПКА: корм за 1400",false],
    ["Итого 1400 ₽\nК оплате 1400 USD\nПОКУПКА: корм за 1400",false],
    ["Итого 1400\nПОКУПКА: корм за 1400",false],
    ["Итого 1400 ₽\nВсего 1400 ₽\nПОКУПКА: корм за 1400",false],
    ["Корм\nПОКУПКА: корм за 1400",false],
    ["К оплате 1\u202f400,50 руб.\nПОКУПКА: корм за 1400,50",true],
  ]){
    f.env.AI={run:async()=>({response:text})};
    const reply=(await f.sendMessage(11,"",photo)).at(-1).body;
    const buttons=reply.reply_markup?.inline_keyboard?.flat()??[];
    assert.equal(buttons.some(b=>b.callback_data?.startsWith("saveitem:")),valid);
    assert.match(reply.text,valid?/Проверь покупку/u:/Ничего не сохранил.*чёткое фото/u);
  }
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='draft'").get().n,1);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved'").get().n,0);
});

test("Russian OCR on rendered receipt photos reaches the real Telegram handler", {
  skip: !process.env.ROBOTCYB_OCR_FIXTURES || !process.env.ROBOTCYB_OCR_TESSDATA,
}, async t=>{
  const {spawnSync}=await import("node:child_process");
  const {join}=await import("node:path");
  const f=fixture(t);
  let current;
  const cases=["clear","tilted","blurred","conflicting","cropped","glare"];
  t.mock.method(globalThis,"fetch",async raw=>{
    const url=new URL(raw);
    assert.equal(url.hostname,"api.telegram.org");
    if(url.pathname.endsWith("/getFile"))return Response.json({ok:true,result:{file_path:"test/fictional.jpg"}});
    assert.ok(url.pathname.endsWith("/test/fictional.jpg"));
    return new Response(current);
  });
  const results=[];
  let recognized;
  f.env.AI={run:async(_, input)=>{
    // The test replaces Workers AI only. Pixel recognition is real Tesseract.
    const image=input.image??input.messages?.flatMap(m=>Array.isArray(m.content)?m.content:[])
      .find(x=>x.type==="image_url")?.image_url?.url;
    const bytes=Buffer.from(image.split(",")[1],"base64");
    assert.deepEqual(bytes,current);
    // Node already runs several test files in parallel. Keep the OCR fixture
    // from spawning a second thread pool for each image on a busy runner.
    const ocr=spawnSync("tesseract",["stdin","stdout","--tessdata-dir",process.env.ROBOTCYB_OCR_TESSDATA,"-l","rus","--psm","6"],{
      input:bytes,encoding:"utf8",timeout:5000,env:{...process.env,OMP_THREAD_LIMIT:"1"}
    });
    assert.equal(ocr.status,0,ocr.stderr);
    recognized=ocr.stdout.trim();
    const item=/^(КОРМ\s+\d+\s+КГ)$/imu.exec(recognized)?.[1];
    const total=/^ИТОГО\s+(\d+)\s+РУБ$/imu.exec(recognized)?.[1];
    // Deliberately pass the first total even on conflicting text; the application must reject it.
    return {response:recognized+(item&&total?"\nПОКУПКА: "+item.toLowerCase()+" за "+total:"")};
  }};
  for(const name of cases){
    recognized=undefined;
    current=readFileSync(join(process.env.ROBOTCYB_OCR_FIXTURES,name+".jpg"));
    const start=performance.now();
    const owner=name==="tilted"?12:11;
    const reply=(await f.sendMessage(owner,"",{photo:[{file_id:"fixture-"+name}],caption:"Разбери чек"})).at(-1).body;
    assert.equal(typeof recognized,"string","Tesseract must process "+name);
    const offered=reply.reply_markup?.inline_keyboard?.flat().some(b=>b.callback_data?.startsWith("saveitem:"))??false;
    assert.equal(reply.chat_id,owner);
    const expected={clear:/Проверь покупку.*1\s400/u,tilted:/Проверь покупку.*1\s350/u}[name];
    assert.equal(offered,Boolean(expected),name);
    assert.match(reply.text,expected??/Ничего не сохранил.*чёткое фото/u);
    if(name==="conflicting")assert.match(recognized,/1400.*1500/su);
    results.push({name,offered,handlerMs:Math.round(performance.now()-start)});
  }
  const drafts=f.sqlite.prepare("SELECT owner_id,content FROM everyday_items WHERE state='draft' ORDER BY owner_id").all();
  assert.deepEqual(drafts.map(d=>d.owner_id),[11,12]);
  assert.notEqual(drafts[0].content,drafts[1].content);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved'").get().n,0);
  t.diagnostic(JSON.stringify(results));
});

test("receipt keeps a late result without conversion binding and Gemma disables thinking",async t=>{
  const f=fixture(t);
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")
    ?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  const real=globalThis.setTimeout;
  t.mock.method(globalThis,"setTimeout",(fn,ms,...args)=>real(fn,[4500,3000].includes(ms)?3:ms===12000?100:ms,...args));
  let seen;
  f.env.AI={run:(name,input)=>{
    if(name.includes("gemma")){
      seen=input;
      return new Promise(resolve=>real(()=>resolve({response:"Овёс 180 ₽\nИТОГО 180 ₽"}),35));
    }
    return new Promise(()=>{});
  }};
  const results=await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек, не сохраняй в учёт"});
  assert.equal(seen.chat_template_kwargs.enable_thinking,false);
  assert.equal(seen.store,false);
  assert.match(results.at(-1).body.text,/ИТОГО 180/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});


test("receipt date-only early result cannot suppress usable alternate OCR",async t=>{
  const f=fixture(t),calls=[];
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  f.env.AI={run:async name=>{calls.push(name);return {response:calls.length===1?"Дата: 21.12.2026\nНомер 12345":"ИТОГО 180 ₽\nПОКУПКА: овёс за 180"};}};
  const reply=(await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек"})).at(-1).body;
  assert.equal(calls.length,2);assert.match(reply.text,/Проверь покупку.*180/u);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items WHERE state='saved'").get().n,0);
});
test("receipt sparse results from all providers stay read-only",async t=>{
  const f=fixture(t),calls=[];
  t.mock.method(globalThis,"fetch",async url=>url.endsWith("/getFile")?Response.json({ok:true,result:{file_path:"photos/items.jpg"}}):new Response(Uint8Array.of(255,216,255,217)));
  f.env.AI={run:async name=>{calls.push(name);return {response:"Дата: 21.12.2026\nНомер 12345"};}};
  const reply=(await f.sendMessage(11,"",{photo:[{file_id:"pic"}],caption:"Разбери чек"})).at(-1).body;
  assert.equal(calls.length,3);assert.match(reply.text,/Итог не подтверждён/);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM everyday_items").get().n,0);
});

test("private hub uses one isolated quote read, hides games and rejects stale or inconsistent rows",async t=>{
 const f=fixture(t),prices=new DatabaseSync(":memory:");t.after(()=>prices.close());
 prices.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
 const a={mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",price:0.0000123,reserve:100,fetchedAt:f.time,source:"GeckoTerminal"};
 const b={...a,mint:"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump",address:"4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii",price:0.0025};
 const put=(row,stamp=row.fetchedAt)=>prices.prepare("INSERT OR REPLACE INTO project_quotes VALUES(?,?,?)").run(row.mint,stamp,JSON.stringify(row));
 put(a);put(b);
 let reads=0;
 f.env.ORACLE_URL="https://example.invalid/oracle";
 f.env.MARKET_DB={prepare(sql){reads++;const s=prices.prepare(sql);return {bind:(...args)=>({all:async()=>({results:s.all(...args)})})}}};
 t.mock.method(globalThis,"fetch",async()=>assert.fail("no external request"));
 const home=(await f.sendMessage(11,"/menu"))[0].body;
 assert.match(home.text,/ROBOTCYB.*0\.0000123/);assert.match(home.text,/CICADAFARM.*0\.0025/);
 assert.equal(reads,1);assert.doesNotMatch(JSON.stringify(home.reply_markup),/web_app|eye:|terminal/i);
 put(a,f.time+1);
 const second=(await f.click(12,"home")).at(-1).body;
 assert.equal(second.chat_id,12);assert.doesNotMatch(second.text,/0\.0000123/);assert.match(second.text,/0\.0025/);
 put({...b,address:a.address});
 assert.doesNotMatch((await f.sendMessage(11,"/help"))[0].body.text,/0\.0025/);
 put(a);put(b);
 assert.doesNotMatch((await f.sendMessage(11,"/menu",{},f.time+300001))[0].body.text,/0\.0000123|0\.0025/);
 f.env.MARKET_DB={prepare(){throw Error("offline")}};
 assert.match((await f.sendMessage(11,"/menu"))[0].body.text,/ROBOTCYB.*—/);
 f.env.MARKET_DB=f.env.DB;
 assert.doesNotMatch((await f.sendMessage(11,"/menu"))[0].body.text,/CICADAFARM/);
});

test("hub stays usable if the isolated market cache hangs or returns malformed data",async t=>{
 const f=fixture(t);
 f.env.MARKET_DB={prepare:()=>({bind:()=>({all:()=>new Promise(()=>{})})})};
 const body=(await f.sendMessage(11,"/menu"))[0].body;
 assert.match(body.text,/CICADAFARM.*—/);
 assert.ok(body.reply_markup.inline_keyboard.flat().some(b=>b.callback_data==="mode:tasks"));
 f.env.MARKET_DB={prepare:()=>({bind:()=>({all:async()=>({results:[{mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",payload:"{"}]})})})};
 assert.match((await f.sendMessage(11,"/menu"))[0].body.text,/ROBOTCYB.*—/);
});

function missionFixture(t) {
  const f = fixture(t);
  f.env.MISSION_SANDBOX = "on";
  const from = id => ({ id, language_code: "ru", is_bot: false });
  const send = (id, text, extras = {}) => f.sendMessage(id, text, { from: from(id), ...extras });
  const press = async (id, data, chatId = id) => {
    const calls = [];
    await handleUpdate({ callback_query: {
      id: "demo", from: from(id), data,
      message: { message_id: 100, chat: { id: chatId, type: "private" } },
    } }, f.env, async (method, body) => calls.push({ method, body }), f.time);
    assert.equal(calls[0]?.method, "answerCallbackQuery");
    assert.ok(calls.slice(1).every(call => call.method === "editMessageText" && call.body.chat_id === id));
    return calls[1]?.body;
  };
  const read = id => personalityStore(f.env.DB).read(id);
  const count = () => f.sqlite.prepare("SELECT count(*) AS n FROM everyday_items").get().n;
  return { ...f, send, press, read, count };
}

test("private feed mission handles clicks, replay and evidence without contacting a peer or a model", async t => {
  const f = missionFixture(t);
  const external = t.mock.method(globalThis, "fetch", async () => assert.fail("no external request"));
  const inference = t.mock.fn(async () => assert.fail("no model"));
  f.env.AI = { run: inference };
  const [first] = await f.send(11, "/mission");
  assert.equal(first.method, "sendMessage");
  assert.equal(first.body.protect_content, true);
  assert.match(first.body.text, /Симуляция/);
  const [finish, step] = first.body.reply_markup.inline_keyboard[0];
  const intro = await f.press(11, "mission:intro");
  assert.match(intro.text, /Черновик.*Не отправлен/);
  assert.match(intro.text, /CicadaFarm/);
  assert.equal(f.count(), 0);
  const a = await f.press(11, step.callback_data);
  assert.match(a.text, /оплата не подтверждена/);
  assert.match(a.text, /Остаток -50 ₽/);
  assert.equal((await f.read(11)).feedDemo.steps, 1);
  await f.press(11, step.callback_data);
  await f.press(11, finish.callback_data);
  assert.equal((await f.read(11)).feedDemo.steps, 1);
  const b = await f.press(11, a.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match(b.text, /Остаток 1\s400 ₽.*до цели 0 ₽/);
  assert.match(b.text, /повторный заказ/);
  const proof = await f.press(11, "mission:proof");
  assert.match(proof.text, /12 \+ 10 \+ 11 \+ 0 \+ 11 \+ 14 \+ 12 = 70/);
  assert.equal((await f.send(11, "/mission run"))[0].body.text, b.text);
  assert.equal(f.count(), 1);
  assert.equal(external.mock.callCount(), 0);
  assert.equal(inference.mock.callCount(), 0);
});

test("two private pilots keep separate progress across concurrent callbacks, export and erasure", async t => {
  const f = missionFixture(t);
  const prefs = personalityStore(f.env.DB);
  await prefs.set(11, "language", "en", f.time);
  await Promise.all([f.press(11, "mission:step:0"), f.press(11, "mission:step:0")]);
  assert.equal((await f.read(11)).feedDemo.steps, 1);
  assert.equal((await f.read(11)).language, "en");
  assert.equal(await f.press(12, "mission:run:1", 11), undefined);
  assert.equal((await f.read(12)).feedDemo, undefined);
  const report = await f.send(12, "Заработай на следующий мешок корма!");
  assert.match(report[0].body.text, /Цель достигнута в симуляции/);
  assert.equal((await f.read(12)).feedDemo.steps, 3);
  const file = await (await f.send(11, "/export_data")).at(-1).body.document.text();
  assert.match(file, /feed-demo-v1/);
  assert.doesNotMatch(file, /demo-meadow|demo-north|demo-south/);
  const token = (await f.send(11, "/delete_data")).at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  await f.click(11, token);
  assert.equal((await f.read(11)).feedDemo, undefined);
  await f.press(11, "mission:step:1");
  assert.equal((await f.read(11)).feedDemo, undefined);
  assert.equal((await f.read(12)).feedDemo.steps, 3);
});

test("sandbox is opt-in, direct, pilot-only, respects paused memory and rejects corrupt progress", async t => {
  const f = missionFixture(t);
  for (const extras of [{ forward_date: 1 }, { forward_origin: {} }, { sender_chat: {} },
    { via_bot: {} }, { reply_to_message: {} }, { from: { id: 11, is_bot: true } }]) {
    assert.deepEqual(await f.send(11, "/mission run", extras), []);
  }
  assert.deepEqual(await f.send(333, "/mission run"), []);
  f.env.PUBLIC_PRIVATE_ACCESS = "true";
  assert.doesNotMatch(JSON.stringify(await f.send(333, "/mission run")), /demo-meadow|feed-demo-v1/);
  assert.equal((await f.read(333)).feedDemo, undefined);
  delete f.env.MISSION_SANDBOX;
  assert.doesNotMatch(JSON.stringify(await f.send(11, "/mission run")), /demo-meadow|feed-demo-v1/);
  assert.equal((await f.read(11)).feedDemo, undefined);
  f.env.MISSION_SANDBOX = "on";
  const prefs = personalityStore(f.env.DB);
  await prefs.set(11, "memoryPaused", true, f.time);
  assert.match((await f.send(11, "/mission run"))[0].body.text, /на паузе/);
  assert.equal((await f.read(11)).feedDemo, undefined);
  await prefs.patch(11, { memoryPaused: false, feedDemo: { exercise: "unknown", steps: 2 } }, f.time);
  assert.match((await f.send(11, "/mission run"))[0].body.text, /Версия упражнения/);
  assert.equal((await f.read(11)).feedDemo.exercise, "unknown");
});

test("mission webhook replays after an unknown send outcome never repeat the initiating reply", async t => {
  const f = missionFixture(t);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (calls.length === 1) throw Error("unknown transport outcome");
    return Response.json({ ok: true, result: { message_id: 56 } });
  });
  const post = (message, secret = f.env.TELEGRAM_WEBHOOK_SECRET) => worker.fetch(
    new Request("https://example.invalid/telegram", {
      method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
      body: JSON.stringify({ message }),
    }), f.env);
  const from = { id: 11, is_bot: false };
  const launch = f.message(11, "/mission run", { from });
  assert.equal((await post(launch, "wrong")).status, 403);
  assert.equal(f.count(), 0);
  assert.equal((await post(launch)).status, 503);
  assert.equal((await post(launch)).status, 200);
  assert.equal(calls.length, 1);
  assert.equal((await f.read(11)).feedDemo.steps, 3);
  assert.equal((await post(f.message(11, "/mission", { from }))).status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.text, calls[0].body.text);
  assert.ok(calls.every(row => row.url.endsWith("/sendMessage") && row.body.chat_id === 11));
});

test("parallel command deliveries claim a single mission and a single reply", async t => {
  const f = missionFixture(t);
  const message = f.message(11, "/mission run", { from: { id: 11, is_bot: false } });
  const calls = [];
  const launch = () => handleUpdate({ message }, f.env, async (method, body) => calls.push({ method, body }), f.time);
  await Promise.all([launch(), launch(), launch()]);
  assert.deepEqual(calls.map(call => call.method), ["sendMessage"]);
  assert.equal(f.count(), 1);
  assert.equal((await f.read(11)).feedDemo.trigger, message.message_id);
});

test("private hive preview covers both orders and cancellation without touching feed state", async t => {
  const f = missionFixture(t);
  const external = t.mock.method(globalThis, "fetch", async () => assert.fail("no external request"));
  const [home] = await f.send(11, "/mission");
  const open = home.body.reply_markup.inline_keyboard.at(-1)[0].callback_data;
  assert.equal(open, "mission:hives");
  const intro = await f.press(11, open);
  const [direct] = await f.send(12, "/mission@robotcyb_bot HIVES");
  assert.equal(direct.body.protect_content, true);
  assert.equal(direct.body.text, intro.text);
  assert.match(intro.text, /Симуляция · 4 улья/);
  const [a, b] = intro.reply_markup.inline_keyboard[0];
  for (const [id, pick, remaining, after] of [[11, a, 1, 2], [12, b, 2, 1]]) {
    const selected = await f.press(id, pick.callback_data);
    assert.ok(selected.text.includes("Свободно " + remaining + " из 4"));
    assert.match(selected.text, /без согласия не меняем/);
    const cancel = selected.reply_markup.inline_keyboard[0][0].callback_data;
    const final = await f.press(id, cancel);
    assert.match(final.text, /Повтор прежнего запроса сохранил отказ/);
    assert.ok(final.text.includes("Свободно " + after + " из 4"));
    assert.equal((await f.press(id, cancel)).text, final.text);
    assert.match(final.text, /Реальных броней и платежей нет/);
  }
  assert.equal(f.count(), 0);
  await f.press(11, "mission:step:0");
  const before = await f.read(11);
  await f.send(11, "/mission hives");
  assert.deepEqual(await f.read(11), before);
  assert.equal((await f.read(12)).feedDemo, undefined);
  assert.equal(external.mock.callCount(), 0);
});

test("only authorized sandbox owners can view fixed hive cases", async t => {
  const f = missionFixture(t);
  for (const op of ["mission:hives:c", "mission:hives:cancel", "mission:hives:a:pay",
                    "mission:hives:a:cancel:again", "mission:hives:1"]) {
    assert.equal(await f.press(11, op), undefined);
  }
  assert.equal(await f.press(11, "mission:hives:a", 12), undefined);
  assert.deepEqual(await f.send(11, "/mission hives", { forward_origin: {} }), []);
  assert.deepEqual(await f.send(333, "/mission hives"), []);
  await personalityStore(f.env.DB).set(11, "memoryPaused", true, f.time);
  assert.match((await f.press(11, "mission:hives:b")).text, /на паузе/);
  delete f.env.MISSION_SANDBOX;
  assert.doesNotMatch(JSON.stringify(await f.send(12, "/mission hives")), /4 улья на пасеке/);
});

test("farm orders preview stays private across two users, replays and revoked consent", async t => {
  const f = missionFixture(t);
  const external = t.mock.method(globalThis, "fetch", async () => assert.fail("no outbound transport"));
  const [home] = await f.send(11, "/mission");
  const button = home.body.reply_markup.inline_keyboard.flat().find(b => b.callback_data === "mission:orders");
  const initial = await f.press(11, button.callback_data);
  const [other] = await f.send(12, "/mission@robotcyb_bot orders");
  assert.equal(other.body.protect_content, true);
  assert.equal(other.body.text, initial.text);
  assert.match(initial.text, /Доступно 12 десятков.*Доступно 4 дес.*Остаток 40 шт/su);
  const history = await f.press(11, "mission:orders:history");
  assert.match(history.text, /Юг просит 7.*Север просит 8.*Остаток 50 шт/su);
  assert.equal((await f.press(11, "mission:orders:history")).text, history.text);
  const revoked = await f.press(12, "mission:orders:withdraw");
  assert.doesNotMatch(revoked.text, /Север просит/);
  assert.match(revoked.text, /отозвал согласие/);
  assert.equal(await f.press(12, "mission:orders", 11), undefined);
  assert.equal(await f.press(11, "mission:orders:fulfill"), undefined);
  assert.deepEqual(await f.send(333, "/mission orders"), []);
  assert.deepEqual(await f.send(11, "/mission orders", { forward_origin: {} }), []);
  assert.equal(f.count(), 0);
  await personalityStore(f.env.DB).set(11, "memoryPaused", true, f.time);
  assert.match((await f.press(11, "mission:orders")).text, /на паузе/);
  assert.equal((await f.press(12, "mission:orders")).text, initial.text);
  assert.equal(external.mock.callCount(), 0);
});
