import {agentNews} from "./agent-news.js";
import {validStyle,promptFor,recordPrompt,recordResponse,tone} from "./social-voice.js";
// Group-only settings: no transcript, member list or private profile.
const title="RobotCYB · Сообщество 1";
const hour=3600000;
const modes={"воскресенье":[19],"дайджест":[8,13,19],"новости":[8,13,19],"тихо":[9,18],"активно":[8,12,16,20],"ведущий":[8,10,12,14,16,18,20]};
const newsMode=mode=>["воскресенье","новости","дайджест"].includes(mode);
const topics={
 "идеи":["Какую задачу вы давно хотите автоматизировать?","Какой совет вы проверили на практике и передумали?","Что можно улучшить в нашем сообществе за один день?","Какой проект вы бы начали с нулевым бюджетом?","Какая мелочь экономит вам час в неделю?","Чему вы научились у человека из другой профессии?","Какой вопрос вы хотели бы задать всей группе?","Каким результатом недели хочется поделиться?"],
 "ферма":["Что первым делом проверяете утром в хозяйстве?","Как вы считаете запас корма до следующей поставки?","Какой датчик на ферме оказался действительно полезным?","Что бы вы автоматизировали при нехватке электричества?","Как сравниваете цену мешков разного веса?","Какую ошибку в начале сезона можно предотвратить зимой?","Что из самодельного служит дольше покупного?","Какие записи помогают вам планировать закупки?"],
 "ии":["Какую задачу вы бы доверили двум ИИ с разными мнениями?","По чему вы замечаете ошибку в уверенном ответе ИИ?","Как проверить полезность агента за пять минут?","Какой навык вы хотите оставить только людям?","Какой вопрос вы задали бы ИИ через десять лет?","Что помощник должен забывать сразу после разговора?","Где локальная модель оказалась удобнее облачной?","Какую повторяющуюся работу пора передать роботу?"]
};
const scope="owner_id=? AND message_id=-8 AND kind='note' AND title=? AND state='saved'";
export async function adminStatus(api,chat,id){
  try{
    const list=await api("getChatAdministrators",{chat_id:chat});
    const valid=a=>Number.isSafeInteger(a?.user?.id)&&a.user.id>0&&["administrator","creator"].includes(a.status);
    if(!Array.isArray(list)||!list.length||!list.every(valid))return "unavailable";
    return list.some(a=>a.user.id===id)?"admin":"not-admin";
  }catch{return "unavailable";}
}
export async function admin(api,chat,id){
  return await adminStatus(api,chat,id)==="admin";
}
export function nextSlot(now,mode){
  const day=Math.floor((now+10*hour)/(24*hour))*24*hour-10*hour;
  if(mode==="воскресенье"){
    const days=(7-new Date(now+10*hour).getUTCDay())%7;
    const sunday=day+(24*days+19)*hour;
    return sunday>now?sunday:sunday+7*24*hour;
  }
  const hours=modes[mode];
  return hours.map(h=>day+h*hour).find(t=>t>now)??day+(24+hours[0])*hour;
}
export async function socialCommand(m,env,api,name,now,closedRoom=false){
  const chat=m.chat.id,user=m.from.id;
  if(!Number.isSafeInteger(chat)||chat>=0||m.sender_chat||m.forward_origin||m.forward_date)return false;
  const cmd=/^\/social(?:@(\w+))?(?:\s+(.+))?$/iu.exec(m.text?.trim()||"");
  const thread=m.is_topic_message?m.message_thread_id:0;
  const db=env.DB;
  if(!cmd){
    if(m.reply_to_message?.from?.username?.toLowerCase()===name.toLowerCase()&&m.reply_to_message.from.is_bot&&m.reply_to_message.text?.startsWith("🟢 RobotCYB · ")){
      const row=await db.prepare("SELECT id,content FROM everyday_items WHERE "+scope).bind(chat,title).first();
      if(row){
        const c=JSON.parse(row.content);
        if(c.thread===thread&&c.last===m.reply_to_message.message_id&&c.silent){
          recordResponse(c);
          c.silent=0;
          await db.prepare("UPDATE everyday_items SET content=?,due_at=COALESCE(due_at,?) WHERE id=? AND content=?").bind(JSON.stringify(c),nextSlot(now,c.mode),row.id,row.content).run();
        }
      }
    }
    return false;
  }
  if(cmd[1]&&cmd[1].toLowerCase()!==name.toLowerCase())return true;
  const say=text=>api("sendMessage",{chat_id:chat,text,...(thread?{message_thread_id:thread}:{})});
  if(!await admin(api,chat,user)){await say("Для настройки нужен подтверждённый администратор группы.");return true;}
  const [mode,topic="идеи",style="база",extra]=(cmd[2]||"").toLowerCase().split(/\s+/u);
  if(["стоп","off"].includes(mode)){
    await db.prepare("DELETE FROM everyday_items WHERE "+scope).bind(chat,title).run();
    await say("Инициатива отключена. Настройки группы удалены.");return true;
  }
  if((mode==="воскресенье"&&!closedRoom)||(newsMode(mode)&&(topic!=="ии"||style!=="база"))||!Object.hasOwn(modes,mode)||!Object.hasOwn(topics,topic)||!validStyle(style)||extra){
    const row=await db.prepare("SELECT content FROM everyday_items WHERE "+scope).bind(chat,title).first();
    const c=row&&JSON.parse(row.content);
    if(closedRoom){
      await say((c?"Сейчас включён режим «"+c.mode+"».":"Новости выключены.")+
        "\n/social воскресенье ии — только еженедельный обзор в 19:00"+
        "\n/social новости ии — новые релизы в 08:00, 13:00 и 19:00"+
        "\n/social дайджест ии — новости и воскресный обзор вместо вечерних новостей"+
        "\n/social стоп — выключить. Время Владивостока.");
      return true;
    }
    await say((c?c.mode+" · "+c.topic+" · "+(c.style||"база")+"\nОтвечали на "+(c.answered||0)+" из "+c.index+" вопросов"+(!c.user?" · пауза до повторной настройки":c.silent>=2?" · пауза до ответа или повторной настройки":""):"Инициатива выключена")+
      "\n/social новости ии — релизы агентов в 08, 13 и 19 часов, если есть новые\n/social дайджест ии — новости без паузы и воскресный обзор в 19:00\n/social тихо идеи — 2 раза в день\n/social активно ферма — 4 раза\n/social ведущий ии — 7 раз\nДля генерации добавь характер: друг, философ, скептик или ведущий. Пример — /social активно ферма друг. Без характера использую готовые вопросы. Для новостей доступна только тема ии без характера. Время Владивостока. Одна ветка на группу.\n/social стоп — выключить.");
    return true;
  }
  const data={mode,topic,style,thread,user,index:0,silent:0};
  const result=await db.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,-8,'note',?,?,'saved',?,?) ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=excluded.content,created_at=excluded.created_at,due_at=excluded.due_at WHERE everyday_items.title=excluded.title")
    .bind(crypto.randomUUID(),chat,title,JSON.stringify(data),now,nextSlot(now,mode)).run();
  if(mode==="воскресенье"){
    await say(result.meta.changes?"Обзор ИИ-агентов будет выходить только по воскресеньям в 19:00 по Владивостоку, если есть новые релизы. Выключить — /social стоп.":"Не удалось сохранить настройки.");
    return true;
  }
  await say(result.meta.changes?"Режим «"+mode+"» · "+topic+" · "+style+" · Владивосток\n"+modes[mode].map(h=>String(h).padStart(2,"0")+":00").join(", ")+(mode==="дайджест"?"\nПо воскресеньям вечером обзор недели. Без паузы. Отключить — /social стоп.":"\nПосле двух вопросов без ответа сделаю паузу. Отключить — /social стоп."):"Не удалось сохранить настройки.");
  return true;
}
// Group-specific news receipts outlive stop/start (settings are a separate row).
// Daily release eligibility is 72h. Keep receipts 96h; Sunday slots have distinct day IDs so an ambiguous send cannot be replayed.
const newsReceiptTitle="RobotCYB · Доставка новостей 1";
const newsReceiptScope="owner_id=? AND message_id=-12 AND kind='note' AND title=? AND state='saved'";
const receiptRetention=96*hour;
const receiptLease=30000;
const positiveId=id=>Number.isSafeInteger(id)&&id>0;

async function newsReceipts(db,chat,now){
  // Expired claims are ambiguous: neither a successful receipt nor a safe retry.
  await db.prepare(`UPDATE everyday_items SET content=(SELECT json_group_object(key,json(CASE
     WHEN json_extract(value,'$.state')='started' AND json_extract(value,'$.at')<=?
     THEN json_set(value,'$.state','unknown') ELSE value END))
     FROM json_each(everyday_items.content) WHERE json_extract(value,'$.at')>?)
     WHERE ${newsReceiptScope} AND EXISTS(SELECT 1 FROM json_each(everyday_items.content)
       WHERE json_extract(value,'$.at')<=? OR (json_extract(value,'$.state')='started' AND json_extract(value,'$.at')<=?))`)
    .bind(now-receiptLease,now-receiptRetention,chat,newsReceiptTitle,now-receiptRetention,now-receiptLease).run();
  const data=await db.prepare("SELECT content FROM everyday_items WHERE "+newsReceiptScope).bind(chat,newsReceiptTitle).first();
  return Object.keys(JSON.parse(data?.content??"{}")).map(Number).filter(positiveId);
}

async function claimNews(db,chat,release,now,row,next){
  if(!positiveId(release))return false;
  await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES (?,?,-12,'note',?,'{}','saved',?)")
    .bind(crypto.randomUUID(),chat,newsReceiptTitle,now).run();
  const path='$."'+release+'"';
  const result=await db.prepare(`UPDATE everyday_items SET content=json_set(content,?,json_object('state','started','at',?))
    WHERE ${newsReceiptScope} AND json_type(content,?) IS NULL
      AND EXISTS(SELECT 1 FROM everyday_items WHERE id=? AND due_at=? AND content=?)`)
    .bind(path,now,chat,newsReceiptTitle,path,row.id,next,row.content).run();
  return result.meta.changes===1;
}

async function finishNews(db,chat,release,now,state,id){
  const path='$."'+release+'"';
  const result=await db.prepare(`UPDATE everyday_items SET content=json_set(content,?,json(?))
    WHERE ${newsReceiptScope} AND json_extract(content,?)='started' AND json_extract(content,?)=?`)
    .bind(path,JSON.stringify({state,at:now,...(positiveId(id)?{id}:{})}),chat,newsReceiptTitle,path+".state",path+".at",now).run();
  return result.meta.changes===1;
}

const runTitle="RobotCYB · Слоты новостей 1";
const slotScope="owner_id=? AND message_id=-13 AND kind='note' AND title=? AND state='saved'";
async function newsSlot(db,chat,slot,mode,state){
  const weekly=(mode==="дайджест"||mode==="воскресенье")&&new Date(slot+10*hour).getUTCDay()===0&&new Date(slot+10*hour).getUTCHours()===19;
  const path=weekly?"$.sunday":"$.daily";
  const data=JSON.stringify({slot,state});
  await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?,?,-13,'note',?,'{}','saved',?)")
    .bind(crypto.randomUUID(),chat,runTitle,slot).run();
  await db.prepare(`UPDATE everyday_items SET content=json_set(content,?,json(?))
    WHERE ${slotScope} AND (json_type(content,?) IS NULL OR json_extract(content,?)<? OR
       (json_extract(content,?)=? AND json_extract(content,?)='started'))`)
    .bind(path,data,chat,runTitle,path,path+".slot",slot,path+".slot",slot,path+".state").run();
}
export async function newsDeliveryStatus(db,chat){
  const row=await db.prepare("SELECT content,due_at FROM everyday_items WHERE "+scope).bind(chat,title).first();
  const stats=await db.prepare("SELECT content FROM everyday_items WHERE "+slotScope).bind(chat,runTitle).first();
  return {mode:row?JSON.parse(row.content).mode:"off",next:row?.due_at??null,...JSON.parse(stats?.content??"{}")};
}

export async function deliverSocial(db,now,api,allowed,ai,newsSource=agentNews,room=null,excludedChat=null){
  const {results}=await db.prepare("SELECT id,owner_id,content,due_at FROM everyday_items WHERE kind='note' AND state='saved' AND owner_id<0 AND title=? AND message_id=-8 AND due_at<=? AND (? IS NULL OR owner_id=?) AND (? IS NULL OR owner_id<>?) ORDER BY due_at LIMIT 5").bind(title,now,room?.chat??null,room?.chat??null,excludedChat,excludedChat).all();
  for(const r of results){
    const c=JSON.parse(r.content),chat=r.owner_id;
    if(room&&(chat!==room.chat||c.user!==room.owner||c.thread!==0||c.topic!=="ии"||
      !newsMode(c.mode)))continue;
    if(!Object.hasOwn(modes,c.mode)||(!room&&c.mode==="воскресенье"))continue;
    const next=nextSlot(now,c.mode);
    const move=async due=>(await db.prepare("UPDATE everyday_items SET due_at=? WHERE id=? AND due_at=? AND content=?").bind(due,r.id,r.due_at,r.content).run()).meta.changes;
    const news=newsMode(c.mode);
    const slotState=state=>news?newsSlot(db,chat,r.due_at,c.mode,state):Promise.resolve();
    if(c.mode==="воскресенье"&&r.due_at!==nextSlot(r.due_at-1,c.mode)){
      if(await move(next))await slotState("missed");
      continue;
    }
    if(!allowed.includes(String(c.user))||c.silent>=2){if(await move(null))await slotState("paused");continue;}
    if(now-r.due_at>=15*60000){if(await move(next))await slotState("missed");continue;}
    if(!await admin(api,chat,c.user)){if(await move(next))await slotState("not-authorized");continue;}
    if(!await move(next))continue;
    await slotState("started");
    const seen=news?new Set([...(c.seen??[]),...await newsReceipts(db,chat,now)]):null;
    const prompt=news?await newsSource({...c,seen:[...seen]},now):await promptFor(c,topics[c.topic],ai);
    if(!prompt){await slotState("no-source-or-release");continue;}
    if(news&&(!await admin(api,chat,c.user)||!await claimNews(db,chat,prompt.id,now,r,next))){await slotState("not-sent");continue;}
    const current=await db.prepare("SELECT id FROM everyday_items WHERE id=? AND due_at=? AND content=?").bind(r.id,next,r.content).first();
    if(!current){
      if(news)await finishNews(db,chat,prompt.id,now,"failed");
      await slotState("cancelled");
      continue;
    }
    const text="🟢 RobotCYB · "+c.topic+"\n"+prompt.q;
    try{
      const sent=await api("sendMessage",{chat_id:chat,text,...(c.thread?{message_thread_id:c.thread}:{})});
      if(news){
        if(!positiveId(sent?.message_id)||sent.chat?.id!==chat){await finishNews(db,chat,prompt.id,now,"unknown");await slotState("unknown");continue;}
        const recorded=await finishNews(db,chat,prompt.id,now,"confirmed",sent.message_id);
        if(!recorded){await slotState("unknown");continue;}
        await slotState("confirmed");
        c.seen=[...(c.seen||[]),prompt.id].slice(-30);
      }
      else recordPrompt(c,prompt);
      c.index++;if(c.mode!=="дайджест"&&c.mode!=="воскресенье")c.silent++;c.last=sent?.message_id??null;
      await db.prepare("UPDATE everyday_items SET content=?,due_at=? WHERE id=? AND content=? AND due_at=?").bind(JSON.stringify(c),c.silent>=2?null:next,r.id,r.content,next).run();
    }catch(error){
      const state=Number.isSafeInteger(error?.telegramCode)&&error.telegramCode>=400&&error.telegramCode<500?"failed":"unknown";
      if(news)await finishNews(db,chat,prompt.id,now,state);
      await slotState(state);
      console.warn("social_post_failed");
    }
  }
}
export async function groupTone(db,m){
  if(!db||!m?.chat||m.chat.id>=0)return "";
  try{
    const row=await db.prepare("SELECT content FROM everyday_items WHERE "+scope).bind(m.chat.id,title).first();
    const c=row&&JSON.parse(row.content);
    return c&&c.thread===(m.is_topic_message?m.message_thread_id:0)?tone(c.style):"";
  }catch{return "";}
}
