// Inactive preview only. The caller supplies no text, time, target or key.
// Compute the same six checks as /network tools without waking the scheduler.
import {client,preview} from "./worker.js";
import {agentRoomConfig,verifyAgentRoom,MAIN,SCOUT,BOB} from "../../src/agent-room.js";
import {instrumentReports} from "../../src/agent-network.js";
import {safeAgentDraft} from "../../guard/policy.js";

const key="closed-instruments-v1";
const result=(status,body)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function instruments(env){
  const room=agentRoomConfig(env),db=env.AGENT_ROOM_DB;
  if(!room||room.people.length!==2||db===env.MARKET_DB||db===env.GUARD_DB)return result(503,{});
  const reports=instrumentReports();
  const tokens={[MAIN]:env.TELEGRAM_BOT_TOKEN,[SCOUT]:env.SCOUT_BOT_TOKEN,[BOB]:env.BOB_PILOT_TOKEN};
  if(reports.length!==3||new Set(reports.map(r=>r.receiver)).size!==3||
     reports.some(r=>!tokens[r.receiver]||r.checks!==2||!safeAgentDraft(r.text)))return result(503,{});
  // Unique across deployments, including network errors and lost receipts.
  const claim=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,-31,'note',?,?,'saved',?)")
    .bind(key,room.chat,key,'{"status":"claimed"}',Date.now()).run();
  if(claim.meta.changes!==1)return result(409,{});
  const receipts=[];
  const record=async status=>{
    const update=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND owner_id=? AND title=? AND message_id=-31")
      .bind(JSON.stringify({status,receipts}),key,room.chat,key).run();
    if(update.meta.changes!==1)throw Error("record");
  };
  try{
    for(const {receiver,text} of reports){
      const api=client(tokens[receiver],room);
      if(!await verifyAgentRoom(api,room)||Date.now()>=Number(env.AGENT_ROOM_PREVIEW_UNTIL))throw Error("scope");
      const sent=await api("sendMessage",{chat_id:room.chat,text,disable_notification:true,protect_content:true});
      if(sent?.chat?.id!==room.chat||sent.from?.id!==room.bots[receiver]||sent.from?.is_bot!==true||
         !Number.isSafeInteger(sent.message_id)||sent.message_id<=0||receipts.includes(sent.message_id))throw Error("receipt");
      receipts.push(sent.message_id);
      await record(receipts.length===3?"confirmed":"partial");
    }
    return result(200,{messages:receipts.length,checks:6});
  }catch{
    await record("unknown");
    return result(502,{messages:receipts.length,checks:6});
  }
}
export default {fetch:(req,env)=>preview(req,env,instruments)};
