import { everydayStore, parseReminder } from "./everyday.js";
import { meetingTitle, stamp, actionable } from "./project-clock.js";

const prefix="Автоплан · календарь ";
const btn=(text,callback_data)=>({text,callback_data});
const examples=[
  "Семья: забрать посылку завтра в 12:30; купить корм",
  "Список покупок: молоко, хлеб, 1,5 кг яблок",
  "Авто Эльгранд: заменить масло завтра в 10:00",
  "Поездка Владивосток: купить билеты; собрать документы",
  "Цель Пасека: выбрать ульи; после №1 заказать рамки",
  "День рождения Маша 14.05 в 09:00",
  "Платёж интернет 800 ₽ каждый месяц 15 числа в 10:00",
];
const pad=n=>String(n).padStart(2,"0");

// A nominal day of 31 stays 31 even after a shorter month.
export function calendarNext(title,now,zone) {
  const [month,day,time]=title.slice(prefix.length).split(" ");
  const parts=new Intl.DateTimeFormat("en",{timeZone:zone,year:"numeric",month:"numeric"}).formatToParts(now);
  const local=Object.fromEntries(parts.map(p=>[p.type,+p.value]));
  for(let offset=0;offset<=24;offset++) {
    const last=new Date(Date.UTC(local.year,local.month+offset,0));
    const m=last.getUTCMonth()+1;
    if(+month && +month!==m) continue;
    const d=Math.min(+day,last.getUTCDate());
    const date=pad(d)+"."+pad(m)+"."+last.getUTCFullYear();
    let due=parseReminder(date+" в "+time+" дело",now,zone)?.due;
    // A spring-forward gap should not skip the birthday or the monthly bill.
    for(let hour=Number(time.slice(0,2))+1; due==null && hour<=23; hour++) {
      due=parseReminder(date+" в "+pad(hour)+":00 дело",now,zone)?.due;
    }
    if(due>now) return due;
  }
  return null;
}

export function calendarDelivery(item,now) {
  if(!item.title.startsWith(prefix)) return null;
  const next=calendarNext(item.title,now,item.timezone);
  if(!next) throw new Error("No next calendar date");
  return {next,text:"🔔 "+item.content+"\nСледующее напоминание — "+stamp(next,item.timezone)};
}

export async function lifeMenu(db,owner,render,page=0) {
  const {results}=await db.prepare(`SELECT id,kind,content,due_at,timezone FROM everyday_items
    WHERE owner_id=? AND state='saved' AND ((kind='reminder' AND title LIKE ?)
      OR (kind='note' AND title=? AND CASE WHEN json_valid(content) THEN json_extract(content,'$.personalList') END=1))
    ORDER BY created_at DESC,message_id DESC LIMIT 9 OFFSET ?`).bind(owner,prefix+"%",meetingTitle,page*8).all();
  const lines=["Личные дела · /life","Примеры сообщений",...examples];
  const rows=[];
  for(const [index,row] of results.slice(0,8).entries()) {
    const n=index+1;
    if(row.kind==="reminder") {
      lines.push(n+". "+row.content+" · "+stamp(row.due_at,row.timezone)+" · "+row.timezone);
      rows.push([btn("Отключить №"+n,"stopreminder:"+row.id)]);
    } else {
      const m=JSON.parse(row.content);
      const left=m.parts.filter(p=>actionable(p)&&!p.done).length;
      rows.push([btn(n+". "+m.name+" · "+(left?"осталось "+left:"готово"),"sec:open:"+row.id)]);
    }
  }
  const nav=[];
  if(page) nav.push(btn("Назад","life:"+(page-1)));
  if(results.length>8) nav.push(btn("Дальше","life:"+(page+1)));
  if(nav.length) rows.push(nav);
  return render(lines.join("\n"),rows);
}

export async function lifeCalendar(db,message,text,now,render) {
  const owner=message.from.id;
  if(/^(?:\/life|личные дела|мои списки|мои платежи|дни рождения)$/iu.test(text)) return lifeMenu(db,owner,render);
  const birthday=/^день рождения\s+(.{1,80}?)\s+(\d{1,2})\.(\d{1,2})(?:\s+в\s+(\d{1,2})[:–-](\d\d))?$/iu.exec(text);
  const payment=/^плат[её]ж\s+(.{1,100}?)\s+каждый месяц\s+(\d{1,2})(?:\s+числа)?(?:\s+в\s+(\d{1,2})[:–-](\d\d))?$/iu.exec(text);
  if(!birthday && !payment) return false;
  const month=birthday?+birthday[3]:0;
  const day=+(birthday??payment)[2];
  const hour=+((birthday?birthday[4]:payment[3])??9);
  const minute=+((birthday?birthday[5]:payment[4])??0);
  if((birthday && (month<1||month>12)) || day<1 || day>(birthday?new Date(Date.UTC(2000,month,0)).getUTCDate():31) || hour>23 || minute>59)
    return render("Проверь дату и время. Примеры — /life.");
  const name=(birthday?"День рождения · ":"Платёж · ")+(birthday??payment)[1].trim();
  const title=prefix+month+" "+day+" "+pad(hour)+":"+pad(minute);
  const zone=await everydayStore(db).timezone(owner);
  const due=calendarNext(title,now,zone);
  if(!due) return render("Не удалось определить ближайшую дату. Проверь время.");
  const id=crypto.randomUUID();
  await db.prepare(`INSERT OR IGNORE INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at,due_at,timezone)
    SELECT ?,?,?,'reminder',?,?,'saved',?,?,? WHERE NOT EXISTS
    (SELECT 1 FROM everyday_items WHERE owner_id=? AND kind='reminder' AND state='saved' AND title=? AND content=? AND timezone=?)`)
    .bind(id,owner,message.message_id,title,name,now,due,zone,owner,title,name,zone).run();
  const row=await db.prepare(`SELECT id,due_at FROM everyday_items WHERE owner_id=? AND state='saved'
    AND kind='reminder' AND title=? AND content=? AND timezone=?`).bind(owner,title,name,zone).first();
  if(!row) return render("Проверь список напоминаний в /life.");
  return render((row.id===id?name:"Уже есть · "+name)+"\n"+(birthday?"Каждый год":"Каждый месяц · только уведомление")+
    " · "+stamp(row.due_at,zone)+" · "+zone+((payment&&day>28)||(birthday&&month===2&&day===29)?"\nВ коротком месяце напомню в последний день.":""),
    [[btn("Отключить серию","stopreminder:"+row.id)]]);
}

export function personalList(text) {
  const m=/^(семья|семейные дела|список покупок|авто|поездка|цель)(?:[ \t]+([^:\n]{1,35}))?\s*:\s*([\s\S]+)$/iu.exec(text);
  if(!m || /\d$/.test(m[2]??"") && /^\d{2}(?:\s|$)/u.test(m[3])) return null;
  const shopping=m[1].toLowerCase()==="список покупок";
  const name=m[1]+(m[2]?" "+m[2].trim():"");
  return {name,shopping,source:shopping?m[3].replace(/(?<!\d),|,(?!\d)/gu,";"):m[3]};
}
