import {agentNews} from "./agent-news.js";
import {validStyle,promptFor,recordPrompt,recordResponse,tone} from "./social-voice.js";
// Group-only settings: no transcript, member list or private profile.
const title="RobotCYB · Сообщество 1";
const hour=3600000;
const modes={"новости":[8,13,19],"тихо":[9,18],"активно":[8,12,16,20],"ведущий":[8,10,12,14,16,18,20]};
const topics={
 "идеи":["Какую задачу вы давно хотите автоматизировать?","Какой совет вы проверили на практике и передумали?","Что можно улучшить в нашем сообществе за один день?","Какой проект вы бы начали с нулевым бюджетом?","Какая мелочь экономит вам час в неделю?","Чему вы научились у человека из другой профессии?","Какой вопрос вы хотели бы задать всей группе?","Каким результатом недели хочется поделиться?"],
 "ферма":["Что первым делом проверяете утром в хозяйстве?","Как вы считаете запас корма до следующей поставки?","Какой датчик на ферме оказался действительно полезным?","Что бы вы автоматизировали при нехватке электричества?","Как сравниваете цену мешков разного веса?","Какую ошибку в начале сезона можно предотвратить зимой?","Что из самодельного служит дольше покупного?","Какие записи помогают вам планировать закупки?"],
 "ии":["Какую задачу вы бы доверили двум ИИ с разными мнениями?","По чему вы замечаете ошибку в уверенном ответе ИИ?","Как проверить полезность агента за пять минут?","Какой навык вы хотите оставить только людям?","Какой вопрос вы задали бы ИИ через десять лет?","Что помощник должен забывать сразу после разговора?","Где локальная модель оказалась удобнее облачной?","Какую повторяющуюся работу пора передать роботу?"]
};
const scope="owner_id=? AND message_id=-8 AND kind='note' AND title=? AND state='saved'";
export async function admin(api,chat,id){
  try{
    const list=await api("getChatAdministrators",{chat_id:chat});
    return Array.isArray(list)&&list.some(a=>a.user?.id===id&&["administrator","creator"].includes(a.status));
  }catch{return false;}
}
export function nextSlot(now,mode){
  const day=Math.floor((now+10*hour)/(24*hour))*24*hour-10*hour;
  const hours=modes[mode];
  return hours.map(h=>day+h*hour).find(t=>t>now)??day+(24+hours[0])*hour;
}
export async function socialCommand(m,env,api,name,now){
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
  if((mode==="новости"&&(topic!=="ии"||style!=="база"))||!Object.hasOwn(modes,mode)||!Object.hasOwn(topics,topic)||!validStyle(style)||extra){
    const row=await db.prepare("SELECT content FROM everyday_items WHERE "+scope).bind(chat,title).first();
    const c=row&&JSON.parse(row.content);
    await say((c?c.mode+" · "+c.topic+" · "+(c.style||"база")+"\nОтвечали на "+(c.answered||0)+" из "+c.index+" вопросов"+(!c.user?" · пауза до повторной настройки":c.silent>=2?" · пауза до ответа или повторной настройки":""):"Инициатива выключена")+
      "\n/social новости ии — релизы агентов в 08, 13 и 19 часов, если есть новые\n/social тихо идеи — 2 раза в день\n/social активно ферма — 4 раза\n/social ведущий ии — 7 раз\nДля генерации добавь характер: друг, философ, скептик или ведущий. Пример — /social активно ферма друг. Без характера использую готовые вопросы. Для новостей доступна только тема ии без характера. Время Владивостока. Одна ветка на группу.\n/social стоп — выключить.");
    return true;
  }
  const data={mode,topic,style,thread,user,index:0,silent:0};
  const result=await db.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,-8,'note',?,?,'saved',?,?) ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=excluded.content,created_at=excluded.created_at,due_at=excluded.due_at WHERE everyday_items.title=excluded.title")
    .bind(crypto.randomUUID(),chat,title,JSON.stringify(data),now,nextSlot(now,mode)).run();
  await say(result.meta.changes?"Режим «"+mode+"» · "+topic+" · "+style+" · Владивосток\n"+modes[mode].map(h=>String(h).padStart(2,"0")+":00").join(", ")+"\nПосле двух вопросов без ответа сделаю паузу. Отключить — /social стоп.":"Не удалось сохранить настройки.");
  return true;
}
export async function deliverSocial(db,now,api,allowed,ai){
  const {results}=await db.prepare("SELECT id,owner_id,content,due_at FROM everyday_items WHERE kind='note' AND state='saved' AND owner_id<0 AND title=? AND message_id=-8 AND due_at<=? ORDER BY due_at LIMIT 5").bind(title,now).all();
  for(const r of results){
    const c=JSON.parse(r.content),chat=r.owner_id;
    const next=nextSlot(now,c.mode);
    const move=async due=>(await db.prepare("UPDATE everyday_items SET due_at=? WHERE id=? AND due_at=? AND content=?").bind(due,r.id,r.due_at,r.content).run()).meta.changes;
    if(!allowed.includes(String(c.user))||c.silent>=2){await move(null);continue;}
    if(now-r.due_at>=15*60000||!await admin(api,chat,c.user)){await move(next);continue;}
    if(!await move(next))continue;
    const news=c.mode==="новости";
    let reservedId;
    try{
      let prompt;
      if(news){
        const {results}=await db.prepare("SELECT release_id FROM social_news_attempts WHERE chat_id=?").bind(chat).all();
        prompt=await agentNews({...c,seen:[...(c.seen||[]),...results.map(row=>row.release_id)]},now);
        if(!prompt||!await admin(api,chat,c.user))continue;
        // An unresolved reservation is not safe to retry: Telegram may have accepted the send.
        // Match the exact current job so reconfiguration while fetching a release cannot send it.
        const claim=await db.prepare(`INSERT INTO social_news_attempts(chat_id,release_id,state,attempted_at)
          SELECT ?,?,'started',? WHERE EXISTS (
            SELECT 1 FROM everyday_items WHERE id=? AND due_at=? AND content=?
          ) ON CONFLICT(chat_id,release_id) DO NOTHING`)
          .bind(chat,prompt.id,now,r.id,next,r.content).run();
        if(!claim.meta.changes)continue;
        reservedId=prompt.id;
      }else{
        prompt=await promptFor(c,topics[c.topic],ai);
        if(!prompt)continue;
        const current=await db.prepare("SELECT id FROM everyday_items WHERE id=? AND due_at=? AND content=?").bind(r.id,next,r.content).first();
        if(!current)continue;
      }
      const text="🟢 RobotCYB · "+c.topic+"\n"+prompt.q;
      const sent=await api("sendMessage",{chat_id:chat,text,...(c.thread?{message_thread_id:c.thread}:{})});
      if(news){
        if(!Number.isSafeInteger(sent?.message_id)||sent.message_id<=0)throw new Error("Missing Telegram delivery receipt");
        const receipt=await db.prepare(`UPDATE social_news_attempts SET state='confirmed',telegram_message_id=?
          WHERE chat_id=? AND release_id=? AND state='started'`).bind(sent.message_id,chat,reservedId).run();
        if(!receipt.meta.changes)throw new Error("Missing news reservation");
        c.seen=[...(c.seen||[]),reservedId].slice(-30);
      }else recordPrompt(c,prompt);
      c.index++;c.silent++;c.last=sent?.message_id??null;
      await db.prepare("UPDATE everyday_items SET content=?,due_at=? WHERE id=? AND content=? AND due_at=?").bind(JSON.stringify(c),c.silent>=2?null:next,r.id,r.content,next).run();
    }catch{
      if(reservedId!==undefined){
        try{
          await db.prepare(`UPDATE social_news_attempts SET state='unknown'
            WHERE chat_id=? AND release_id=? AND state='started'`).bind(chat,reservedId).run();
        }catch{console.warn("social_news_receipt_unavailable");}
      }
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
