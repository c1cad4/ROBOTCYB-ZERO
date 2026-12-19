import {agentRoomConfig, handleRoomAsk, SCOUT} from "./agent-room.js";
import {chatCompletion} from "./chat-provider.js";
import {react} from "./reactions.js";
const key="scout-offset-v1";
// An explicit private pilot target replaces (never widens) the legacy scope.
export function parseScoutTarget(raw){
  if(raw===undefined)return undefined;
  if(typeof raw!=="string")return null;
  const match=/^(-[1-9][0-9]*)(?::([1-9][0-9]*))?$/u.exec(raw);
  if(!match||match[0]!==raw)return null;
  const chat=Number(match[1]),thread=match[2]===undefined?undefined:Number(match[2]);
  if(!Number.isSafeInteger(chat)||(thread!==undefined&&!Number.isSafeInteger(thread)))return null;
  return {chat,thread};
}
function privateScoutChat(chat,target){
  return chat?.id===target.chat&&!chat.username&&!chat.active_usernames?.length&&
    ["group","supergroup"].includes(chat.type)&&
    (target.thread===undefined||chat.type==="supergroup");
}
export function scoutQuestion(m,main,pilots,target){
  if(!m?.from||!m.chat||m.sender_chat||m.forward_origin||m.forward_date||m.via_bot||target===null)return;
  if(target===undefined){
    if(m.chat.username?.toLowerCase()!=="robotcyb"||m.chat.type!=="supergroup"||
       m.message_thread_id!==2670||!m.is_topic_message)return;
  }else{
    if(!privateScoutChat(m.chat,target))return;
    if(target.thread===undefined){
      if(m.is_topic_message||m.message_thread_id!=null)return;
    }else if(m.chat.type!=="supergroup"||!m.is_topic_message||m.message_thread_id!==target.thread)return;
  }
  const q=/^\/ask@robotcyb_scout_bot\s+(.{5,350})$/iu.exec(m.text||"")?.[1];
  if(m.from.is_bot)return String(m.from.id)===main?q:undefined;
  if(pilots.includes(String(m.from.id)))return q;
}
export async function scoutTick(env,api,pilots,now){
  const db=env.DB;
  let stage="getMe", outcome="idle";
  try {
  const target=parseScoutTarget(env.SCOUT_PILOT_TARGET);
  const room=agentRoomConfig(env);
  if(target===null){stage="target";throw Error("Invalid SCOUT pilot target");}
  const me=await api("getMe",{});
  if(me?.username?.toLowerCase()!=="robotcyb_scout_bot")throw Error("Scout identity");
  stage="offset";
  const row=await db.prepare("SELECT content FROM everyday_items WHERE id=?").bind(key).first();
  stage="getUpdates";
  const updates=await api("getUpdates",{offset:Number(row?.content||0),limit:50,timeout:0,allowed_updates:["message"]});
  if(!updates.length){
    const previous=await db.prepare("SELECT created_at FROM everyday_items WHERE id=?").bind("scout-health-v1").first();
    if(previous && now-previous.created_at<120000)return;
    stage="getChatMember";
    const member=await api("getChatMember",{chat_id:target?.chat??"@robotcyb",user_id:me.id});
    const status=["member","administrator","left","kicked","restricted"].includes(member?.status)?member.status:"unknown";
    outcome="idle-"+status+(member?.can_send_messages===false?"-muted":"");
  }
  for(const u of updates){
    const m=u.message;
    const question=scoutQuestion(m,env.TELEGRAM_BOT_TOKEN.split(":")[0],pilots,target);
    stage="claim";
    const claim=await db.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,0,-101,'note','SCOUT',?,'sent',?) ON CONFLICT(id) DO UPDATE SET content=excluded.content,created_at=excluded.created_at WHERE CAST(everyday_items.content AS INTEGER)<CAST(excluded.content AS INTEGER)").bind(key,String(u.update_id+1),now).run();
    if(!claim.meta.changes)continue;
    if(room && m?.chat?.id===room.chat){
      if(me.id===room.bots[SCOUT]&&me.is_bot===true)
        outcome=await handleRoomAsk(m,env,api,SCOUT,now,undefined,room)?"isolated-handled":"isolated-filtered";
      continue;
    }
    if(!question){outcome="filtered";continue}
    if(Math.abs(now-m.date*1000)>240000){outcome="expired";continue}
    if(target){
      // A fetched update can predate a username/privacy change.
      stage="getChat";
      if(!privateScoutChat(await api("getChat",{chat_id:target.chat}),target)){
        outcome="target-not-private";continue;
      }
    }
    stage="model";
    let text="SCOUT · Не удалось получить ответ модели. Выводов нет.";
    try{
      const a=await chatCompletion(env.AI,{messages:[
        {role:"system",content:"Ты SCOUT, исследователь группы RobotCYB. Ответь по-русски до 400 знаков. Предложи конкретный эксперимент, метрику и критерий успеха. Не выдумывай факты, ссылки или выполненные проверки. Не пиши команды и упоминания."},
        {role:"user",content:question}],max_tokens:240});
      if(a.response?.trim()&&!/[@/]|https?:/i.test(a.response))text="SCOUT · "+a.response.trim().slice(0,480);
    }catch{console.warn("scout_model_failed")}
    stage="sendMessage";
    await api("sendMessage",{chat_id:m.chat.id,...(m.is_topic_message?{message_thread_id:m.message_thread_id}:{}),reply_parameters:{message_id:m.message_id},text});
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
      .bind(outcome,now).run();
  }
}
