// One explicit, authenticated preview. No webhook, timer, polling or input.
// The global switch belongs only to the verified BOB identity. The earlier
// council receipt remains immutable, even if a new acknowledgement is lost.
import {client,preview} from "./worker.js";
import {agentRoomConfig,roomAdminSummary,MAIN,BOB} from "../../src/agent-room.js";
import {react} from "../../src/reactions.js";

const key="closed-bob-link-v1", prior="closed-farm-council-v1";
const reply=(status,body)=>new Response(body?JSON.stringify(body):null,{
  status,headers:{"Cache-Control":"no-store","Content-Type":"application/json"}
});
const expected=value=>value?.status==="partial"&&value.transport===2&&value.stage==="reaction"&&
  JSON.stringify(value.review)==='["confirmed","not_visible","confirmed"]'&&
  JSON.stringify(value.reactions)==="[0,2]"&&Array.isArray(value.receipts)&&
  value.receipts.length===3&&new Set(value.receipts).size===3&&
  value.receipts.every(n=>Number.isSafeInteger(n)&&n>0);

async function bobLink(env){
  const room=agentRoomConfig(env), db=env.AGENT_ROOM_DB;
  const token=env.BOB_PILOT_TOKEN;
  if(!room||room.people.length!==2||!token||token.split(":")[0]!==String(room.bots[BOB])||
    token===env.TELEGRAM_BOT_TOKEN||token===env.SCOUT_BOT_TOKEN||env.GUARD_DB)return reply(409);
  const bob=client(token,room), main=client(env.TELEGRAM_BOT_TOKEN,room);
  const fresh=()=>Date.now()<Number(env.AGENT_ROOM_PREVIEW_UNTIL);
  const allowed=async api=>{
    const group=await roomAdminSummary(api,room);
    return fresh()&&group?.type==="supergroup"&&group.named===4&&group.full===4;
  };
  const row=await db.prepare("SELECT content FROM everyday_items WHERE id=? AND owner_id=? AND message_id=-32 AND title=? AND kind='note' AND state='saved'")
    .bind(prior,room.chat,prior).first();
  if(!row||!expected(JSON.parse(row.content))||!await allowed(bob))return reply(409);
  const claim=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,-33,'note',?,?,'saved',?)")
    .bind(key,room.chat,key,'{"status":"claimed"}',Date.now()).run();
  if(claim.meta.changes!==1)return reply(409);

  const summary={setting:false,messages:0,reactions:0,stage:"setting"};
  let receipt;
  async function record(status){
    const result=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND message_id=-33 AND title=?")
      .bind(JSON.stringify({status,...summary,receipt}),key,room.chat,key).run();
    if(result.meta.changes!==1)throw Error("storage");
  }
  try{
    if(!fresh())throw Error("expiry");
    const res=await fetch("https://api.telegram.org/bot"+token+"/setMySettings",{
      method:"POST",redirect:"manual",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({can_communicate_with_bots:true}),signal:AbortSignal.timeout(8000)
    });
    const answer=await res.json().catch(()=>null);
    summary.http=res.status;
    if(!res.ok||answer?.ok!==true||answer.result!==true)throw Error("setting");
    summary.setting=true;
    summary.stage="room";
    await record("configured");
    if(!await allowed(bob))throw Error("scope");
    const report="Идея: проверка связи BOB → RobotCYB. GUARD наблюдает. Ответ не требуется.";
    summary.stage="send";
    const message=await bob("sendMessage",{chat_id:room.chat,text:"/probe@"+MAIN+" "+report,
      disable_notification:true,protect_content:true});
    if(message?.chat?.id!==room.chat||message.from?.id!==room.bots[BOB]||message.from.is_bot!==true||
       !Number.isSafeInteger(message.message_id)||message.message_id<=0)throw Error("receipt");
    receipt=message.message_id;
    summary.messages=1;
    summary.stage="reaction";
    await record("partial");
    if(!await allowed(main))throw Error("scope");
    const outcome=await react({message_id:receipt,chat:{id:room.chat},from:message.from,text:report},async(method,body)=>{
      if(!fresh())throw Error("expiry");
      if(method==="getChat")return main(method,body);
      if(method!=="setMessageReaction"||body.message_id!==receipt)throw Error("scope");
      try{return await main(method,body)}
      catch(e){if(e.code==="not_visible")summary.stage="not_visible";throw e}
    });
    if(outcome!=="confirmed")throw Error("reaction");
    summary.reactions=1;
    summary.stage="complete";
    await record("confirmed");
    return reply(200,summary);
  }catch{
    await record(summary.messages===1?"partial":"unknown");
    return reply(502,summary);
  }
}
export default {fetch:(req,env)=>preview(req,env,bobLink)};
