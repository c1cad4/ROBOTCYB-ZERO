import {admin} from "./social.js";
const title="RobotCYB · Общая доска 1";
const help=["Общая доска · записи видны в этой теме группы. Сроки по Владивостоку, без рассылки.",
"/team создать Семья — администратор",
"/team задача Проверить насос",
"/team покупка Комбикорм",
"/team решение Доставка в пятницу",
"/team взять 1 · /team готово 1",
"/team срок 1 завтра 12:40",
"/team назначить 1 — администратор ответом участнику",
"/team дела · мои · покупки · календарь · решения · архив",
"/team найти корм · /team удалить 1",
"/team помощь"].join("\n");
const hour=3600000,offset=10*hour;
function deadline(s,now){
  const m=/^(сегодня|завтра|\d\d\.\d\d\.\d{4}) (?:в )?([01]?\d|2[0-3])[:\-]([0-5]\d)$/u.exec(s);
  if(!m)return null;
  const d=new Date(now+offset);
  if(m[1]==="завтра")d.setUTCDate(d.getUTCDate()+1);
  else if(m[1]!=="сегодня"){
    const [day,month,year]=m[1].split(".").map(Number);
    d.setUTCFullYear(year,month-1,day);
    if(day!==d.getUTCDate()||month!==d.getUTCMonth()+1||year!==d.getUTCFullYear())return null;
  }
  const due=d.setUTCHours(+m[2],+m[3],0,0)-offset;
  return due>now?due:null;
}
const stamp=t=>new Date(t+offset).toISOString().slice(0,16).replace("T"," ");
const who=u=>({id:u.id,label:(u.first_name||"Участник").replace(/[\p{C}@]/gu,"").slice(0,28)});
export async function team(m,db,api,name,allowed,now){
  const match=/^\/team(?:@(\w+))?(?:\s+([^\n]+))?$/iu.exec(m.text?.trim()||"");
  if(!match)return false;
  const chat=m.chat.id,user=m.from,topic=m.is_topic_message?m.message_thread_id:0;
  if((match[1]&&match[1].toLowerCase()!==name.toLowerCase())||m.forward_origin||m.forward_date||m.sender_chat||!Number.isSafeInteger(chat)||chat>=0||!Number.isSafeInteger(topic)||topic<0||!Number.isSafeInteger(user?.id)||user.is_bot||!allowed.includes(String(user.id)))return true;
  const say=async text=>{await api("sendMessage",{chat_id:chat,text,link_preview_options:{is_disabled:true},...(topic?{message_thread_id:topic}:{})});return true;};
  const arg=(match[2]||"дела").trim().replace(/\s+/gu," ");
  const [verb,...rest]=arg.split(" "),op=verb.toLowerCase(),body=rest.join(" ");
  if(op==="помощь")return say(help);
  const slot=-10000000000-topic;
  const scope="owner_id=? AND message_id=? AND kind='note' AND title=? AND state='saved'";
  const row=await db.prepare("SELECT id,content FROM everyday_items WHERE "+scope).bind(chat,slot,title).first();
  if(op==="создать"){
    if(!await admin(api,chat,user.id))return say("Доску создаёт администратор группы.");
    if(!body||body.length>50)return say("Пример — /team создать Пасека");
    const result=await db.prepare("INSERT OR IGNORE INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) VALUES(?, ?, ?, 'note', ?, ?, 'saved', ?)")
      .bind(crypto.randomUUID(),chat,slot,title,JSON.stringify({name:body,next:1,items:[],seen:[m.message_id]}),now).run();
    return say(result.meta.changes?"Доска «"+body+"» создана.\n"+help:"В этой теме уже есть доска. Открыть — /team.");
  }
  if(!row)return say("Здесь ещё нет общей доски. Администратор может написать /team создать Семья");
  const board=JSON.parse(row.content),items=board.items;
  if(board.seen.includes(m.message_id))return true;
  const line=p=>"№"+p.id+" · "+(p.done?"✓ ":"")+p.text+(p.owner?" · "+(p.owner.label):"")+(p.due?" · "+(!p.done&&p.due<now?"срок прошёл ":"")+stamp(p.due):"");
  if(["дела","мои","покупки","календарь","решения","архив","найти"].includes(op)){
    if(op==="найти"&&body.length<2)return say("Напиши /team найти корм");
    const list=items.filter(p=>{
      if(op==="найти")return p.text.toLowerCase().includes(body.toLowerCase());
      if(op==="архив")return p.done;
      if(op==="решения")return p.type==="решение";
      if(p.done||p.type==="решение")return false;
      return op==="мои"?p.owner?.id===user.id:op==="календарь"?!!p.due:op==="покупки"?p.type==="покупка":true;
    }).sort((a,b)=>op==="календарь"?a.due-b.due:b.id-a.id);
    const page=op!=="найти"&&/^[1-4]$/u.test(body)?Number(body):1;
    const view=list.slice((page-1)*10,page*10);
    return say([board.name+" · "+op+" · Владивосток",...view.map(line),!view.length?"Здесь пока пусто.":list.length>page*10?(op==="найти"?"Уточни запрос.":"Дальше — /team "+op+" "+(page+1)):"/team помощь"].join("\n"));
  }
  if(op==="очистить"){
    if(!await admin(api,chat,user.id))return say("Только администратор может удалить доску.");
    if(body!==board.name)return say("Для удаления всех записей этой темы напиши /team очистить "+board.name);
    const r=await db.prepare("DELETE FROM everyday_items WHERE id=? AND content=?").bind(row.id,row.content).run();
    return say(r.meta.changes?"Доска удалена. Сообщения в Telegram остались.":"Доска изменилась. Проверь /team.");
  }
  let result;
  if(["задача","покупка","решение"].includes(op)){
    if(!body||body.length>180)return say("Нужен текст пункта до 180 символов.");
    if(items.length>=40)return say("На доске 40 пунктов. Удали ненужные через /team удалить номер.");
    const p={id:board.next++,type:op,text:body,author:user.id,done:false};
    items.push(p);result="Добавлено · "+line(p);
  }else{
    const p=items.find(v=>String(v.id)===rest[0]);
    if(!p)return say(help);
    const manager=()=>admin(api,chat,user.id);
    if(op==="удалить"){
      if(p.author!==user.id&&!await manager())return say("Удалить может автор или администратор.");
      items.splice(items.indexOf(p),1);result="Удалён пункт №"+p.id;
    }else{
      if(p.type==="решение"||p.done)return say("Этот пункт не является открытым делом.");
      if(op==="взять"){
        if(p.owner)return say("У задачи уже есть исполнитель.");
        p.owner=who(user);
      }else if(op==="назначить"){
        if(!await manager())return say("Назначает администратор.");
        const prior=m.reply_to_message,u=prior?.from;
        if(!u||u.is_bot||prior.sender_chat||prior.forward_origin||prior.forward_date||prior.chat?.id!==chat||(prior.is_topic_message?prior.message_thread_id:0)!==topic||!allowed.includes(String(u.id)))return say("Ответь на сообщение участника пилота в этой теме.");
        p.owner=who(u);
      }else{
        if(!["срок","готово","освободить"].includes(op))return say(help);
        if((p.owner?.id??p.author)!==user.id&&!await manager())return say("Изменить может исполнитель или администратор.");
        if(op==="срок"){
          const due=deadline(rest.slice(1).join(" ").toLowerCase(),now);
          if(!due)return say("Нужен будущий срок по Владивостоку. Пример — /team срок "+p.id+" завтра 12:40");
          p.due=due;
        }else if(op==="освободить")delete p.owner;
        else p.done=true;
      }
      result=line(p);
    }
  }
  board.seen=[...board.seen,m.message_id].slice(-100);
  const saved=await db.prepare("UPDATE everyday_items SET content=? WHERE id=? AND content=?").bind(JSON.stringify(board),row.id,row.content).run();
  return say(saved.meta.changes?result:"Доска уже изменилась. Проверь /team и повтори действие.");
}