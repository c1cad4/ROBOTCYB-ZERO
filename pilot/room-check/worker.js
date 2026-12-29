import {chooseRoleReport,isolatedCouncilSummary} from "../../src/council-roles.js";
import {safeAgentDraft} from "../../guard/policy.js";
// Opt-in, inactive staging preview only. No scheduler or Telegram ingress.
// The operator cannot supply a destination, text, message ID or a retry key.
import assistant from "../../src/worker.js";
import {agentRoomConfig,MAIN,SCOUT,BOB,verifyAgentRoom} from "../../src/agent-room.js";
import {react,choices} from "../../src/reactions.js";

const key="closed-room-rc1-20261228";
const ready="/__agent_room_preview_ready";
const week=[15,14,0,null,16,15,17];
const measured=week.filter(Number.isInteger);
const lines=[
  [MAIN,`Тест RobotCYB · Яйца по дням: ${week.map(x=>x??"нет данных").join(", ")}. Какой итог за неделю?`],
  [SCOUT,`Идея: разделим ноль и пропуск. День ${week.indexOf(0)+1} — ноль, день ${week.indexOf(null)+1} — нет данных.`],
  [BOB,`Готово! За ${measured.length} учтённых дней — ${measured.reduce((a,b)=>a+b,0)} яиц. Полный итог недели неизвестен.`],
];
const reply=(status,body)=>new Response(body?JSON.stringify(body):null,{status,headers:{"Cache-Control":"no-store"}});
const unavailable=stage=>new Response(null,{status:503,headers:{"Cache-Control":"no-store","X-Agent-Room-Stage":stage}});

export function client(token,room){
  return async(method,body)=>{
    if(body.chat_id!==room.chat||!["getChat","getChatAdministrators","sendMessage","setMessageReaction"].includes(method))throw Error("scope");
    const response=await fetch("https://api.telegram.org/bot"+token+"/"+method,{
      method:"POST",redirect:"manual",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)
    });
    if(!response.ok){
      const detail=String((await response.json().catch(()=>null))?.description||"");
      const code=/message.*not found|message_id_invalid/i.test(detail)?"not_visible":
        /reaction.*invalid|reaction.*not allowed/i.test(detail)?"not_allowed":
        /not enough rights|forbidden/i.test(detail)?"restricted":
        response.status===429?"rate_limit":"rejected";
      throw Object.assign(Error("transport"),{code});
    }
    const result=await response.json();
    if(result.ok!==true)throw Error("api");
    return result.result;
  };
}

// On the pinned 2026-12-10 runtime the previous client failed at request
// construction, before even getChat. Never infer this from a timeout.
function legacyTransportImpossible(){
  try{
    new Request("https://example.invalid/",{redirect:"error"});
    return false;
  }catch(error){
    return error instanceof TypeError && /redirect/i.test(error.message);
  }
}

// Inert command mentions allow Telegram to route the test to a peer.
// These are not /ask commands and cannot start a model round.
const addressedLines=[
  [MAIN,"Тест связи · Если поступило 12 коробок по 10 яиц, сколько всего?"],
  [SCOUT,"Идея: проверяем умножением — 12 × 10."],
  [BOB,"Готово! Получилось 120 яиц."],
  [MAIN,"Тест видимости для GUARD. Ответ не требуется."],
];
const targets=[SCOUT,BOB,MAIN,"robotcyb_guard_bot"];
// The council fixture uses separate durable state from every previous probe.
// It has no input from the HTTP request and cannot rearm an earlier run.
async function run(env,addressed,council=null){
  const key=council?"closed-farm-council-v1":addressed?"closed-addressed-rc1-20261228":"closed-room-rc1-20261228";
  const room=agentRoomConfig(env),db=env.AGENT_ROOM_DB;
  if(!room||room.people.length!==2||db===env.MARKET_DB)return unavailable("binding");
  const tokens=council?[env.SCOUT_BOT_TOKEN,env.BOB_PILOT_TOKEN,env.TELEGRAM_BOT_TOKEN]
    :[env.TELEGRAM_BOT_TOKEN,env.SCOUT_BOT_TOKEN,env.BOB_PILOT_TOKEN];
  const apis=tokens.map(token=>client(token,room));
  // Reserve once across versions and simultaneous dispatches, before the first send.
  const result=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,?,'note',?,?,'saved',?)")
    .bind(key,room.chat,council?-32:addressed?-30:-29,key,'{"status":"claimed"}',Date.now()).run();
  if(result.meta.changes!==1){
    if(council||addressed||!legacyTransportImpossible())return reply(409);
    // Only the byte-exact pre-fix record is eligible. All subsequent states
    // include the transport version, including crashes and missing receipts.
    const recovered=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND title=? AND message_id=-29 AND content=?")
      .bind(JSON.stringify({status:"claimed",transport:2}),key,room.chat,key,
        JSON.stringify({status:"unknown",receipts:[],reactions:[]})).run();
    if(recovered.meta.changes!==1)return reply(409);
  }
  const receipts=[],reactions=[],review=[];
  let stage="room";
  const record=async status=>{
    const saved=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND title=?")
      .bind(JSON.stringify({status,receipts,reactions,transport:2,stage,...(addressed||council?{review}:{})}),key,room.chat,key).run();
    if(saved.meta.changes!==1)throw Error("record");
  };
  const allowed=async api=>Date.now()<Number(env.AGENT_ROOM_PREVIEW_UNTIL)&&await verifyAgentRoom(api,room);
  try{
    const messages=[];
    for(const [i,[name,text]] of (council??(addressed?addressedLines:lines)).entries()){
      stage="room";
      const api=apis[i%3];
      if(!await allowed(api))throw Error("room");
      stage="send";
      const recipient=addressed?targets[i]:council?[BOB,MAIN,"robotcyb_guard_bot"][i]:null;
      const sent=await api("sendMessage",{chat_id:room.chat,text:recipient?"/probe@"+recipient+" "+text:text,disable_notification:true,protect_content:true});
      stage="receipt";
      if(sent?.chat?.id!==room.chat||sent.from?.id!==room.bots[name]||sent.from.is_bot!==true||
        !Number.isSafeInteger(sent.message_id)||sent.message_id<=0||receipts.includes(sent.message_id))throw Error("receipt");
      receipts.push(sent.message_id);
      messages.push({message_id:sent.message_id,chat:{id:room.chat},from:sent.from,text});
      await record("partial");
    }
    stage="reaction";
    for(const [i,message] of messages.slice(0,3).entries()){
      const api=apis[(i+1)%apis.length];
      if(!await allowed(api))throw Error("room");
      let outcome="disabled";
      await react(message,async(method,body)=>{
        if(method==="getChat")return api(method,body);
        if(method!=="setMessageReaction"||body.message_id!==receipts[i])throw Error("reaction");
        outcome="unknown";
        try{
          if(await api(method,body)===true){reactions.push(i);outcome="confirmed"}
        }catch(error){if(["not_visible","not_allowed","restricted","rate_limit","rejected"].includes(error.code))outcome=error.code}
      });
      review.push(outcome);
      await record("partial");
    }
    const complete=reactions.length===3;
    await record(complete?"confirmed":"partial");
    return reply(complete?200:502,{messages:receipts.length,reactions:reactions.length,...(addressed||council?{review}:{})});
  }catch{
    await record("unknown");
    return reply(502,{messages:receipts.length,reactions:reactions.length});
  }
}

async function reactionCheck(env){
  const room=agentRoomConfig(env),db=env.AGENT_ROOM_DB;
  if(!room||room.people.length!==2||db===env.MARKET_DB)return reply(503);
  const scope="id=? AND owner_id=? AND title=? AND message_id=-29 AND kind='note' AND state='saved'";
  const row=await db.prepare("SELECT content,created_at FROM everyday_items WHERE "+scope).bind(key,room.chat,key).first();
  if(!row||!Number.isSafeInteger(row.created_at)||row.created_at>Date.now()||Date.now()-row.created_at>86400000)return reply(409);
  const r=JSON.parse(row.content);
  if(r.transport!==2||r.stage!=="reaction"||r.status!=="partial"||r.review!==undefined||
    !Array.isArray(r.receipts)||r.receipts.length!==3||new Set(r.receipts).size!==3||
    !r.receipts.every(id=>Number.isSafeInteger(id)&&id>0)||
    !Array.isArray(r.reactions)||r.reactions.length!==0)return reply(409);
  r.review=[];
  const claim=await db.prepare("UPDATE everyday_items SET content=? WHERE "+scope+" AND content=?")
    .bind(JSON.stringify(r),key,room.chat,key,row.content).run();
  if(claim.meta.changes!==1)return reply(409);
  const tokens=[env.SCOUT_BOT_TOKEN,env.BOB_PILOT_TOKEN,env.TELEGRAM_BOT_TOKEN];
  for(const [i,token] of tokens.entries()){
    const api=client(token,room);
    if(Date.now()>=Number(env.AGENT_ROOM_PREVIEW_UNTIL)||!await verifyAgentRoom(api,room))break;
    let outcome="unknown";
    try{
      const chat=await api("getChat",{chat_id:room.chat});
      if(chat?.id!==room.chat)break;
      const list=choices(lines[i][1],true);
      const emoji=list.find(e=>chat.available_reactions==null||
        (Array.isArray(chat.available_reactions)&&chat.available_reactions.some(x=>x.type==="emoji"&&x.emoji===e)));
      if(!emoji)outcome="disabled";
      else{
        const ok=await api("setMessageReaction",{chat_id:room.chat,message_id:r.receipts[i],
          reaction:[{type:"emoji",emoji}],is_big:false});
        if(ok===true){r.reactions.push(i);outcome="confirmed"}
      }
    }catch(error){
      if(["not_visible","not_allowed","restricted","rate_limit","rejected"].includes(error.code))outcome=error.code;
    }
    r.review.push(outcome);
  }
  if(r.reactions.length===3)r.status="confirmed";
  const saved=await db.prepare("UPDATE everyday_items SET content=? WHERE "+scope).bind(JSON.stringify(r),key,room.chat,key).run();
  if(saved.meta.changes!==1)return reply(503);
  return reply(r.status==="confirmed"?200:502,{messages:3,reactions:r.reactions.length,review:r.review});
}

export async function preview(request,env,checkOnce){
    const url=new URL(request.url);
    if(url.pathname==="/health"&&request.method==="GET")return new Response("ok");
    if(url.pathname==="/telegram")return reply(403);
    if(url.pathname===ready)return assistant.fetch(request,env);
    if(url.pathname!=="/__room_check_once"||request.method!=="POST"||url.search||
       url.protocol!=="https:"||!env.AGENT_ROOM_PREVIEW_KEY||
       request.headers.get("X-Agent-Room-Preview")!==env.AGENT_ROOM_PREVIEW_KEY||
       !/^[a-f0-9]{8}-robotcyb-zero-staging\.dmitry-suh\.workers\.dev$/.test(url.hostname)||
       !(Number(env.AGENT_ROOM_PREVIEW_UNTIL)>Date.now())||
       Number(env.AGENT_ROOM_PREVIEW_UNTIL)>Date.now()+1200000)return reply(404);
    let stage="body";
    try{
      // Workers may supply a readable stream for an empty POST. Inspect
      // bytes only after authentication and never buffer a caller payload.
      if(request.body){
        const reader=request.body.getReader();
        try{
          while(true){
            const {done,value}=await reader.read();
            if(done)break;
            if(value.byteLength)return reply(404);
          }
        }finally{reader.releaseLock()}
      }
      stage="preflight";
      const check=await assistant.fetch(new Request(url.origin+ready,{headers:request.headers}),env);
      if(check.status!==204)return check;
      // The farm council is intended for the upgraded group. An old basic
      // group may still answer read requests. Do not spend the one-shot
      // claim there, or when the four expected bot identities are absent.
      if(checkOnce===councilCheck && (check.headers.get("X-Agent-Room-Type")!=="supergroup" ||
        check.headers.get("X-Agent-Room-Admins")!=="4"))return reply(409);
      stage="execution";
      return await checkOnce(env);
    }catch{return unavailable(stage)}
}
export async function councilCheck(env){
  const question="Учёт яиц за 7 дней: 13, 0, 15, пропуск, 16, 14, 12.";
  const scout=await chooseRoleReport(SCOUT,{q:question});
  const bob=await chooseRoleReport(BOB,{q:question});
  const summary=isolatedCouncilSummary({question,names:[SCOUT,BOB],answers:["SCOUT · "+scout,"BOB · "+bob]});
  const total=summary.split("\n").find(line=>line.startsWith("Итог:"));
  if(!scout.includes("Дни с нулём: 2. Дни без данных: 4.")||total!=="Итог: 70 яиц за 6 из 7 дней."||
     ![scout,bob,total].every(safeAgentDraft))return unavailable("report");
  return run(env,false,[
    [SCOUT,"Тест совета · "+question+" Что известно?\n"+scout],
    [BOB,"Идея: считаем только дни с записями. "+bob],
    [MAIN,"Готово! "+total+" В журнал фермы ничего не записано. Проверка видимости GUARD."],
  ]);
}
export const visibilityCheck=env=>run(env,true);
export {reactionCheck};
export default {fetch:(req,env)=>preview(req,env,e=>run(e,false))};
