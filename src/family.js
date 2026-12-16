import {personalityStore} from "./personality.js";

const title="Общий список RobotCYB", request="Заявка на список RobotCYB";
const day=86400000;
const button=(text,action)=>({text,callback_data:"fam:"+action});
const unavailable="Доступ закрыт или приглашение устарело. Открой /family.";
const scope="kind='note' AND state='saved'";
const link="https://t.me/robotcyb_bot?start=fam_";
const guide="Создай отдельный список, например «Общий список: купить корм; забрать посылку». Перешли ссылку одному человеку. После заявки открой /family и сверь его Telegram ID. Личные списки останутся закрыты.";
const guestSQL="SELECT owner_id FROM everyday_items WHERE "+scope+" AND title=? AND content=? AND owner_id=?";
async function directory(db,user,render,page=0){
  const {results}=await db.prepare(`SELECT a.id,a.title,a.content,b.content AS shared FROM everyday_items a
    LEFT JOIN everyday_items b ON a.title=? AND b.id=a.content AND b.title=? AND b.state='saved' AND b.kind='note'
    WHERE a.owner_id=? AND a.kind='note' AND a.state='saved' AND a.title IN (?,?)
    ORDER BY a.created_at DESC,a.id LIMIT 21 OFFSET ?`).bind(request,title,user,title,request,page*20).all();
  const buttons=[];
  for(const row of results.slice(0,20)){
    if(row.title===request && !row.shared)continue;
    const list=JSON.parse(row.shared||row.content);
    const mine=row.title===title;
    const label=mine?"Мой":list.member===user?"Общий":"Заявка";
    const text=mine||list.member===user?list.tasks[0].slice(0,30):"ожидает решения";
    buttons.push([button(label+" · "+text,"open:"+(mine?row.id:row.content))]);
  }
  if(page)buttons.push([button("Назад","page:"+ (page-1))]);
  if(results.length>20)buttons.push([button("Дальше","page:"+(page+1))]);
  return render("Семейные дела · твой ID "+user+"\n"+guide,buttons);
}
async function view(db,user,id,now,render){
  const row=await db.prepare("SELECT owner_id,content,created_at,EXISTS ("+guestSQL+") AS joined FROM everyday_items WHERE "+scope+" AND title=? AND id=?").bind(request,id,user,title,id).first();
  if(!row)return render(unavailable);
  const own=row.owner_id===user;
  const list=JSON.parse(row.content);
  const member=!own&&row.joined;
  if(!own && !member)return render(unavailable);
  if(!own && list.member!==user)return render(list.closed||now-row.created_at>=day?"Приглашение закрыто. Удали заявку.":"Заявка отправлена в раздел /family владельца. Сообщи ему свой ID "+user+". Пока список закрыт.",[[button("Отозвать заявку","leave:"+id)]]);
  const lines=["Общий список · "+list.done.length+" из "+list.tasks.length];
  const rows=list.tasks.map((task,i)=>{
    const done=list.done.includes(i);
    lines.push((i+1)+". "+(done?"✓ ":"")+task);
    return [button((done?"Вернуть":"Готово")+" №"+(i+1),(done?"back":"done")+":"+id+":"+i)];
  });
  rows.push([button("Обновить","open:"+id)]);
  if(own){
    if(list.member){
      lines.push("Участник · "+list.member);
      rows.push([button("Закрыть доступ","revoke:"+id+":"+list.member)]);
    }else if(!list.closed && now-row.created_at<day){
      lines.push("Приглашение на 24 часа. Содержимое откроется после твоего подтверждения.",link+id.replaceAll("-",""));
      const pending=await db.prepare("SELECT owner_id FROM everyday_items WHERE "+scope+" AND title=? AND content=? ORDER BY created_at LIMIT 4").bind(request,id).all();
      for(const r of pending.results)rows.push([button("Разрешить ID "+r.owner_id,"allow:"+id+":"+r.owner_id)]);
      if(pending.results.length)lines.push("Разрешай доступ только после сверки ID. Участник сможет читать и отмечать пункты.");
      rows.push([button("Отключить ссылку","close:"+id)]);
    }else lines.push("Ссылка закрыта. Список доступен только тебе.");
    rows.push([button("Удалить список","ask:"+id)]);
  } else rows.push([button("Выйти из списка","leave:"+id)]);
  return render(lines.join("\n"),rows);
}
export async function family(db,user,action,now,render,messageId){
  if((await personalityStore(db).read(user)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  if(/^page:\d{1,5}$/u.test(action))return directory(db,user,render,Number(action.slice(5)));
  if(action==="menu")return directory(db,user,render);
  const [,op,id,arg]=/^([a-z]+):([a-f0-9-]{36})(?::(\d{1,16}))?$/u.exec(action)??[];
  if(!id)return render(unavailable);
  const where="id=? AND title=? AND "+scope;
  const owner=where+" AND owner_id=?";
  const args=[id,title,user];
  const guest=Number(arg);
  if(op==="join" && Number.isSafeInteger(messageId)){
    await db.prepare(`INSERT OR IGNORE INTO everyday_items (id,owner_id,message_id,kind,title,content,state,created_at)
      SELECT ?,?,?,'note',?,?,'saved',? WHERE EXISTS (SELECT 1 FROM everyday_items WHERE ${where}
        AND owner_id!=? AND created_at>? AND json_extract(content,'$.closed')=0)
      AND NOT EXISTS (${guestSQL})
      AND (SELECT count(*) FROM everyday_items WHERE title=? AND content=? AND kind='note')<4`)
      .bind(crypto.randomUUID(),user,messageId,request,id,now,id,title,user,now-day,request,id,user,request,id).run();
  }
  if(op==="ask"){
    if(!await db.prepare("SELECT id FROM everyday_items WHERE "+owner).bind(...args).first())return render(unavailable);
    return render("Удалить список у обоих участников? Копии сообщений в Telegram останутся.",[[button("Удалить","delete:"+id),button("Назад","open:"+id)]]);
  }
  if(op==="delete"){
    const rows=await db.batch([
      db.prepare("DELETE FROM everyday_items WHERE title=? AND content=? AND kind='note' AND EXISTS (SELECT 1 FROM everyday_items WHERE "+owner+")").bind(request,id,...args),
      db.prepare("DELETE FROM everyday_items WHERE "+owner).bind(...args)
    ]);
    return render(rows[1].meta.changes?"Список удалён.":unavailable);
  }
  if(op==="allow"&&Number.isSafeInteger(guest)&&guest!==user){
    const res=await db.prepare("UPDATE everyday_items SET content=json_set(content,'$.member',?,'$.closed',1) WHERE "+owner+
      " AND created_at>? AND json_extract(content,'$.closed')=0 AND EXISTS ("+guestSQL+")")
      .bind(guest,...args,now-day,request,id,guest).run();
    if(!res.meta.changes)return render(unavailable);
  }
  if(op==="leave"){
    await db.batch([
      db.prepare("UPDATE everyday_items SET content=json_remove(content,'$.member') WHERE "+where+" AND json_extract(content,'$.member')=?").bind(id,title,user),
      db.prepare("DELETE FROM everyday_items WHERE owner_id=? AND title=? AND content=? AND kind='note'").bind(user,request,id)
    ]);
    return render("Заявка или доступ отозваны.");
  }
  if(op==="revoke"&&!Number.isSafeInteger(guest))return render(unavailable);
  if(op==="close"||op==="revoke"){
    const match=owner+(op==="revoke"?" AND json_extract(content,'$.member')=?":" AND json_extract(content,'$.closed')=0");
    const params=op==="revoke"?[...args,guest]:args;
    await db.batch([
      db.prepare("DELETE FROM everyday_items WHERE title=? AND content=? AND kind='note' AND EXISTS (SELECT 1 FROM everyday_items WHERE "+match+")").bind(request,id,...params),
      db.prepare("UPDATE everyday_items SET content=json_set(json_remove(content,'$.member'),'$.closed',1) WHERE "+match).bind(...params)
    ]);
  }
  if((op==="done"||op==="back")&&Number.isInteger(guest)&&guest>=0&&guest<8){
    const index="SELECT key FROM json_each(everyday_items.content,'$.done') WHERE value=?";
    const change=op==="done"?"json_insert(content,'$.done[#]',?)":"json_remove(content,'$.done['||("+index+")||']')";
    await db.prepare("UPDATE everyday_items SET content="+change+" WHERE "+where+
      " AND (owner_id=? OR (json_extract(content,'$.member')=? AND EXISTS ("+guestSQL+"))) AND json_array_length(content,'$.tasks')>? AND "+
      (op==="done"?"NOT ":"")+"EXISTS ("+index+")").bind(guest,id,title,user,user,request,id,user,guest,guest).run();
  }
  return view(db,user,id,now,render);
}
export async function familyMessage(db,message,text,now,render){
  if(message.forward_origin||message.forward_date||message.chat.type!=="private"||message.chat.id!==message.from.id)return false;
  const user=message.from.id;
  if(/^(?:\/family|общие списки|семейные дела)$/iu.test(text))return family(db,user,"menu",now,render);
  const invite=/^\/start(?:@robotcyb_bot)? fam_([a-f0-9]{32})$/u.exec(text);
  const create=/^общий список\s*:\s*([\s\S]*)$/iu.exec(text);
  if(!invite&&!create)return false;
  if((await personalityStore(db).read(user)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  if(invite){
    const id=invite[1].replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u,"$1-$2-$3-$4-$5");
    const row=await db.prepare("SELECT owner_id,created_at,content FROM everyday_items WHERE id=? AND title=? AND "+scope).bind(id,title).first();
    if(!row)return render(unavailable);
    if(row.owner_id===user||await db.prepare(guestSQL).bind(request,id,user).first())return view(db,user,id,now,render);
    if(JSON.parse(row.content).closed||row.created_at<=now-day)return render(unavailable);
    return render("Запросить доступ к одному списку? Владелец увидит твой Telegram ID "+user+". Список откроется после одобрения. Ничего из твоих записей не передаётся.",[[button("Запросить доступ","join:"+id)]]);
  }
  const tasks=create[1].split(/[;\n]+/u).map(s=>s.trim()).filter(Boolean);
  if(!tasks.length||tasks.length>8||tasks.some(s=>s.length>120))return render("Укажи от 1 до 8 пунктов через точку с запятой, каждый до 120 символов.");
  const id=crypto.randomUUID();
  await db.prepare("INSERT OR IGNORE INTO everyday_items (id,owner_id,message_id,kind,title,content,state,created_at) VALUES (?,?,?,'note',?,?,'saved',?)")
    .bind(id,user,message.message_id,title,JSON.stringify({tasks,done:[],closed:0}),now).run();
  const saved=await db.prepare("SELECT id FROM everyday_items WHERE owner_id=? AND message_id=? AND title=? AND "+scope).bind(user,message.message_id,title).first();
  return saved?view(db,user,saved.id,now,render):render(unavailable);
}
