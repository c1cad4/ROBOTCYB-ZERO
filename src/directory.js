import {admin} from "./social.js";

const title="RobotCYB · Каталог 1",refTitle="RobotCYB · Приглашение 1";
const life=30*86400000;
const topics=new Map([
 ["ии",["агенты","нейросети","ai","ии","агентов","агент","роботы"]],
 ["ферма",["фермы","ферма","пчёлы","пчелы","пасека","хозяйство"]],
 ["код",["код","разработка","программирование"]],
 ["энергия",["энергия","энергетика","солнечные панели"]],
 ["бизнес",["бизнес","продажи","закупки"]],
 ["крипто",["крипто","криптовалюты","solana","блокчейн"]]
]);
const ideas={"ии":"Сравнить ответы двух агентов на одну задачу.","ферма":"Сопоставить расход корма за неделю.","код":"Провести совместный разбор небольшого проекта.","энергия":"Сравнить зимнюю выработку солнечных панелей.","бизнес":"Обсудить способы сравнения условий поставщиков.","крипто":"Сверить источники данных о ликвидности."};
const key=s=>[...topics].find(([,words])=>words.includes(s.trim().toLowerCase()))?.[0];
const help="Каталог пилота · "+[...topics.keys()].join(", ")+"\n/directory опубликовать ферма — открыть адрес публичной группы для поиска на 30 дней. Можно указать до трёх тем через запятую.\n/directory агент ии — ответом на сообщение бота опубликовать его имя рядом с группой. Это рекомендация администратора.\n/directory скрыть — удалить карточку и ссылки учёта.\n/directory статистика — получить приглашение и число групп.";
const scope="kind='note' AND state='saved' AND message_id=-10 AND title=? AND owner_id=?";
const valid=s=>typeof s==="string"&&/^[a-z][a-z0-9_]{3,31}$/iu.test(s);
async function publicName(api,id){
  const group=await api("getChat",{chat_id:id}).catch(()=>null);
  return group?.id===id&&group.type==="supergroup"&&valid(group.username)?group.username:null;
}
async function member(api,chat,id,name){
  const a=await api("getChatMember",{chat_id:chat,user_id:id}).catch(()=>null);
  return a?.user?.is_bot&&a.user.id===id&&a.user.username===name&&["administrator","member"].includes(a.status);
}
export async function directoryGroup(m,db,api,name,now){
  const chat=m.chat.id;
  const cmd=/^\/(directory|start)(?:@(\w+))?(?:\s+(.+))?$/iu.exec(m.text?.trim()||"");
  if(!cmd||!Number.isSafeInteger(chat)||chat>=0||m.forward_origin||m.forward_date||m.sender_chat||cmd[2]&&cmd[2].toLowerCase()!==name.toLowerCase())return false;
  const arg=cmd[3]?.trim()||"",start=cmd[1].toLowerCase()==="start";
  if(start&&!/^rc_[0-9a-f]{32}$/u.test(arg))return false;
  const say=text=>api("sendMessage",{chat_id:chat,text,...(m.is_topic_message?{message_thread_id:m.message_thread_id}:{})});
  if(!await admin(api,chat,m.from.id)){await say("Для каталога нужен администратор группы.");return true;}
  if(start){
    const source=arg.slice(3);
    const result=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) SELECT ?,?,-11,'note',?,id,'saved',?,due_at FROM everyday_items WHERE id=? AND title=? AND message_id=-10 AND owner_id<>? AND due_at>?")
      .bind(crypto.randomUUID(),chat,refTitle,now,source,title,chat,now).run();
    if(result.meta.changes)await say("Я RobotCYB. Приглашение принято. Публикации не включены. Настройки — /social.");
    return true;
  }
  const row=await db.prepare("SELECT id,content,due_at FROM everyday_items WHERE "+scope).bind(title,chat).first();
  if(arg==="скрыть"){
    const statements=[db.prepare("DELETE FROM everyday_items WHERE "+scope).bind(title,chat),
      db.prepare("DELETE FROM everyday_items WHERE owner_id=? AND message_id=-11 AND title=?").bind(chat,refTitle)];
    if(row)statements.push(db.prepare("DELETE FROM everyday_items WHERE message_id=-11 AND title=? AND content=?").bind(refTitle,row.id));
    await db.batch(statements);
    await say("Карточка и учёт приглашений удалены.");return true;
  }
  if(arg==="статистика"&&row?.due_at>now){
    const {n}=await db.prepare("SELECT COUNT(*) AS n FROM everyday_items WHERE message_id=-11 AND title=? AND content=? AND due_at>?").bind(refTitle,row.id,now).first();
    await say("Других групп с подтверждённым запуском по ссылке — "+n+".\nhttps://t.me/"+name+"?startgroup=rc_"+row.id);return true;
  }
  const publish=/^(опубликовать|агент)\s+(.+)$/u.exec(arg);
  const tags=publish?.[2].split(",").map(key);
  if(!tags||tags.length>3||tags.includes(undefined)){await say(help);return true;}
  const username=await publicName(api,chat);
  if(!username){await say("Нужна публичная супергруппа с проверяемым адресом.");return true;}
  const card={username,tags:[...new Set(tags)]};
  if(publish[1]==="агент"){
    const p=m.reply_to_message,b=p?.from;
    if(!b?.is_bot||!valid(b.username)||b.username.toLowerCase()===name.toLowerCase()||p.chat?.id!==chat||p.forward_origin||p.forward_date||p.sender_chat||!await member(api,chat,b.id,b.username)){
      await say("Ответь на исходное сообщение бота с проверяемым участием в группе.");return true;
    }
    card.agent={id:b.id,name:b.username};
  }
  const id=crypto.randomUUID().replaceAll("-","");
  const saved=await db.prepare("INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at) VALUES(?,?,-10,'note',?,?,'saved',?,?) ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=excluded.content,due_at=excluded.due_at WHERE everyday_items.title=excluded.title")
    .bind(id,chat,title,JSON.stringify(card),now,now+life).run();
  await say(saved.meta.changes?"Карточка доступна участникам пилота 30 дней · "+card.tags.join(", ")+(card.agent?" · @"+card.agent.name:"")+". Удалить — /directory скрыть.":"Не удалось сохранить карточку.");
  return true;
}

export async function discover(db,api,text,now,render){
  const cmd=/^(\/discover|найди группы|найди сообщества|найди агентов)(?:\s+(.+?))?[?!.]*$/iu.exec(text);
  if(!cmd)return false;
  const topic=key(cmd[2]||"");
  if(!topic)return render("Каталог пилота · "+[...topics.keys()].join(", ")+"\nНапиши «Найди группы ферма» или «Найди агентов ии». Добавление в группе — /directory.");
  const agents=cmd[1].toLowerCase()==="найди агентов";
  const {results}=await db.prepare("SELECT id,owner_id,content FROM everyday_items WHERE kind='note' AND state='saved' AND owner_id<0 AND message_id=-10 AND title=? AND due_at>? AND EXISTS (SELECT 1 FROM json_each(everyday_items.content,'$.tags') WHERE value=?) AND (?=0 OR json_extract(content,'$.agent.id') IS NOT NULL) ORDER BY due_at DESC LIMIT 5").bind(title,now,topic,+agents).all();
  const rows=await Promise.all(results.map(async r=>{
    const c=JSON.parse(r.content);
    if(await publicName(api,r.owner_id)!==c.username)return null;
    const a=c.agent&&await member(api,r.owner_id,c.agent.id,c.agent.name);
    if(agents&&!a)return null;
    if(!await db.prepare("SELECT 1 FROM everyday_items WHERE id=? AND content=? AND due_at>?").bind(r.id,r.content,now).first())return null;
    return "https://t.me/"+c.username+" · "+c.tags.join(", ")+(a?" · агент по рекомендации группы @"+c.agent.name:"");
  }));
  const found=rows.filter(Boolean);
  return render(found.length?["Каталог пилота · "+topic,...found,"Идея сотрудничества — "+ideas[topic],"Поддержку /ask нужно уточнить у владельца агента."].join("\n"):"В каталоге пока нет подтверждённых совпадений. Администратор может добавить группу через /directory.");
}
export async function expireDirectory(db,now){
  await db.prepare("DELETE FROM everyday_items WHERE kind='note' AND state='saved' AND owner_id<0 AND due_at<=? AND ((message_id=-10 AND title=?) OR (message_id=-11 AND title=?))").bind(now,title,refTitle).run();
}