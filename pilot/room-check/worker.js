// Opt-in, inactive staging preview only. No scheduler or Telegram ingress.
// The operator cannot supply a destination, text, message ID or a retry key.
import assistant from "../../src/worker.js";
import {agentRoomConfig,MAIN,SCOUT,BOB,verifyAgentRoom} from "../../src/agent-room.js";
import {react} from "../../src/reactions.js";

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

function client(token,room){
  return async(method,body)=>{
    if(body.chat_id!==room.chat||!["getChat","getChatAdministrators","sendMessage","setMessageReaction"].includes(method))throw Error("scope");
    const response=await fetch("https://api.telegram.org/bot"+token+"/"+method,{
      method:"POST",redirect:"manual",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)
    });
    if(!response.ok)throw Error("transport");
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

async function run(env){
  const room=agentRoomConfig(env),db=env.AGENT_ROOM_DB;
  if(!room||room.people.length!==2||db===env.MARKET_DB)return reply(503);
  const apis=[env.TELEGRAM_BOT_TOKEN,env.SCOUT_BOT_TOKEN,env.BOB_PILOT_TOKEN].map(token=>client(token,room));
  // Reserve once across versions and simultaneous dispatches, before the first send.
  const result=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,-29,'note',?,?,'saved',?)")
    .bind(key,room.chat,key,'{"status":"claimed"}',Date.now()).run();
  if(result.meta.changes!==1){
    if(!legacyTransportImpossible())return reply(409);
    // Only the byte-exact pre-fix record is eligible. All subsequent states
    // include the transport version, including crashes and missing receipts.
    const recovered=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND title=? AND message_id=-29 AND content=?")
      .bind(JSON.stringify({status:"claimed",transport:2}),key,room.chat,key,
        JSON.stringify({status:"unknown",receipts:[],reactions:[]})).run();
    if(recovered.meta.changes!==1)return reply(409);
  }
  const receipts=[],reactions=[];
  let stage="room";
  const record=async status=>{
    const saved=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND title=?")
      .bind(JSON.stringify({status,receipts,reactions,transport:2,stage}),key,room.chat,key).run();
    if(saved.meta.changes!==1)throw Error("record");
  };
  const allowed=async api=>Date.now()<Number(env.AGENT_ROOM_PREVIEW_UNTIL)&&await verifyAgentRoom(api,room);
  try{
    const messages=[];
    for(const [i,[name,text]] of lines.entries()){
      stage="room";
      const api=apis[i];
      if(!await allowed(api))throw Error("room");
      stage="send";
      const sent=await api("sendMessage",{chat_id:room.chat,text,disable_notification:true,protect_content:true});
      stage="receipt";
      if(sent?.chat?.id!==room.chat||sent.from?.id!==room.bots[name]||sent.from.is_bot!==true||
        !Number.isSafeInteger(sent.message_id)||sent.message_id<=0||receipts.includes(sent.message_id))throw Error("receipt");
      receipts.push(sent.message_id);
      messages.push({message_id:sent.message_id,chat:{id:room.chat},from:sent.from,text});
      await record("partial");
    }
    stage="reaction";
    for(const [i,message] of messages.entries()){
      const api=apis[(i+1)%apis.length];
      if(!await allowed(api))throw Error("room");
      await react(message,async(method,body)=>{
        if(method==="getChat")return api(method,body);
        if(method!=="setMessageReaction"||body.message_id!==receipts[i])throw Error("reaction");
        if(await api(method,body)===true)reactions.push(i);
      });
      await record("partial");
    }
    const complete=reactions.length===3;
    await record(complete?"confirmed":"partial");
    return reply(complete?200:502,{messages:receipts.length,reactions:reactions.length});
  }catch{
    await record("unknown");
    return reply(502,{messages:receipts.length,reactions:reactions.length});
  }
}

export default {
  async fetch(request,env){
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
      const check=await assistant.fetch(new Request(url.origin+ready,{headers:request.headers}),env);
      if(check.status!==204)return reply(check.status);
      return await run(env);
    }catch{return reply(503)}
  }
};
