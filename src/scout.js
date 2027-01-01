import {agentRoomScope, handleRoomAsk, verifyAgentRoom, SCOUT} from "./agent-room.js";
import {chatCompletion} from "./chat-provider.js";
import {react} from "./reactions.js";
const key="scout-offset-v1";
export function scoutQuestion(m,main,pilots){
  if(!m?.from||m.sender_chat||m.forward_origin||m.via_bot||m.chat?.username?.toLowerCase()!=="robotcyb"||
     m.chat.type!=="supergroup"||m.message_thread_id!==2670||!m.is_topic_message)return;
  const q=/^\/ask@robotcyb_scout_bot\s+(.{5,350})$/iu.exec(m.text||"")?.[1];
  if(m.from.is_bot)return String(m.from.id)===main?q:undefined;
  if(pilots.includes(String(m.from.id)))return q;
}
export async function scoutTick(env,api,pilots,now,clock=()=>now){
  const db=env.DB;
  const {room,reservedChat}=agentRoomScope(env);
  let stage="getMe", outcome="idle";
  try {
  const me=await api("getMe",{});
  if(me?.username?.toLowerCase()!=="robotcyb_scout_bot")throw Error("Scout identity");
  stage="offset";
  const row=await db.prepare("SELECT content FROM everyday_items WHERE id=?").bind(key).first();
  stage="getUpdates";
  const offset=Number(row?.content||0);
  if(!Number.isSafeInteger(offset)||offset<0)throw Error("Scout cursor");
  const pending=await api("getUpdates",{offset,limit:50,timeout:0,allowed_updates:["message"]});
  if(!Array.isArray(pending))throw Error("Scout updates");
  const updates=pending.filter(u=>Number.isSafeInteger(u?.update_id)&&u.update_id>=offset&&u.update_id<Number.MAX_SAFE_INTEGER)
    .sort((a,b)=>a.update_id-b.update_id);
  let acknowledged=offset;
  if(!updates.length){
    const previous=await db.prepare("SELECT created_at FROM everyday_items WHERE id=?").bind("scout-health-v1").first();
    if(previous && clock()-previous.created_at<120000)return;
    // With a reserved pilot room, never let diagnostics fall back to the
    // legacy public group—even when the pilot's binding or roster drifts.
    if(reservedChat!==null){
      stage="isolated-room-health";
      if(!room || me.id!==room.bots[SCOUT] || me.is_bot!==true ||
         !await verifyAgentRoom(api,room,{deferOnTransportError:true})){
        outcome="idle-room-unverified";
        return;
      }
    }
    stage="getChatMember";
    const member=await api("getChatMember",{chat_id:reservedChat??"@robotcyb",user_id:me.id});
    if(reservedChat!==null && (member?.user?.id!==me.id || member.user.is_bot!==true ||
        member.user.username?.toLowerCase()!==SCOUT)){
      outcome="idle-identity-unverified";
      return;
    }
    const status=["member","administrator","left","kicked","restricted"].includes(member?.status)?member.status:"unknown";
    outcome="idle-"+status+(member?.can_send_messages===false?"-muted":"");
  }
  for(const u of updates){
    if(u.update_id<acknowledged)continue;
    const m=u.message,receivedAt=clock();
    const isolated=reservedChat!==null && m?.chat?.id===reservedChat;
    // Keep an isolated update pending if verification or the attempt claim fails.
    // Once the durable room claim exists, replay cannot duplicate an uncertain send.
    if(isolated && room && me.id===room.bots[SCOUT] && me.is_bot===true){
      stage="isolated";
      outcome=await handleRoomAsk(m,env,api,SCOUT,receivedAt,undefined,room,undefined,{deferOnTransportError:true})?"isolated-handled":"isolated-filtered";
    }
    const question=isolated?undefined:scoutQuestion(m,env.TELEGRAM_BOT_TOKEN.split(":")[0],pilots);
    stage="claim";
    const claim=await db.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,0,-101,'note','SCOUT',?,'sent',?) ON CONFLICT(id) DO UPDATE SET content=excluded.content,created_at=excluded.created_at WHERE CAST(everyday_items.content AS INTEGER)<CAST(excluded.content AS INTEGER)").bind(key,String(u.update_id+1),receivedAt).run();
    acknowledged=u.update_id+1;
    if(!claim.meta.changes||isolated)continue;
    if(!question){outcome="filtered";continue}
    if(!Number.isSafeInteger(m.date)||m.date<=0||Math.abs(receivedAt-m.date*1000)>240000){outcome="expired";continue}
    stage="model";
    let text="SCOUT · Не удалось получить ответ модели. Выводов нет.";
    try{
      const a=await chatCompletion(env.AI,{messages:[
        {role:"system",content:"Ты SCOUT, исследователь группы RobotCYB. Ответь по-русски до 400 знаков. Предложи конкретный эксперимент, метрику и критерий успеха. Не выдумывай факты, ссылки или выполненные проверки. Не пиши команды и упоминания."},
        {role:"user",content:question}],max_tokens:240});
      if(a.response?.trim()&&!/[@/]|https?:/i.test(a.response))text="SCOUT · "+a.response.trim().slice(0,480);
    }catch{console.warn("scout_model_failed")}
    stage="sendMessage";
    await api("sendMessage",{chat_id:m.chat.id,message_thread_id:m.message_thread_id,reply_parameters:{message_id:m.message_id},text});
    outcome="sent";
    stage="reaction";
    await react({...m,text:question},api);
    break;
  }
  } catch(error) {
    outcome=stage+"-"+(Number.isInteger(error?.telegramCode)?error.telegramCode:"failed");
    throw error;
  } finally {
    await db.prepare(`INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at)
      VALUES('scout-health-v1',0,-102,'note','SCOUT',?,'sent',?)
      ON CONFLICT(id) DO UPDATE SET content=excluded.content,created_at=excluded.created_at
      WHERE excluded.created_at>=everyday_items.created_at AND
      (excluded.content!='idle' OR excluded.created_at-everyday_items.created_at>=600000)`)
      .bind(outcome,clock()).run();
  }
}
