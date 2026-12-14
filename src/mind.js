import { agenda } from "./agenda.js";
import { everydayStore, localWallClock, toInstant, purchaseTitle } from "./everyday.js";
import { personalityStore } from "./personality.js";
import { decode, noteTitle } from "./contacts.js";
import { followupTitle } from "./followups.js";
import { meetingTitle } from "./project-clock.js";

const day=86400000, minute=60000;
const fold=s=>s.toLowerCase().replace(/ё/gu,"е").trim();
const guide="Личный помощник\n\n«Распланируй: звонок 20 мин; закупка 1 час»\n/facts — проверить память\n\n«Когда я свободен на 45 минут?»\n«Рабочее время 09:00–18:00»\n«Что связано с Север?»\n«Сравни затраты: А 5000 + 300/мес; Б 2000 + 800/мес; 12 мес»\n«Отвечай кратко» · «Отвечай подробно» · «Отвечай обычно»\n\n/review — дела и расходы · /history — изменения профиля";

async function windows(db,id,now,profile,minutes) {
  const {items,zone,truncated}=await agenda(db,id,now,2,false,true);
  if(truncated) return "Слишком много записей для надёжной проверки свободного времени. Открой /plan.";
  const {start=540,end=1080}=profile.workHours??{};
  const date=Math.floor(localWallClock(now,zone)/day)*day;
  const fmt=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,hour:"2-digit",minute:"2-digit"});
  const lines=["Окна от "+minutes+" мин · "+zone];
  for(let i=0;i<2;i++){
    const wall=date+i*day;
    const from=toInstant(wall+start*minute,zone),until=toInstant(wall+end*minute,zone);
    if(from===null||until===null) {lines.push("Смена часового пояса — проверь время вручную."); continue;}
    let cursor=Math.max(from,Math.ceil(now/minute)*minute);
    const slots=[];
    for(const item of [...items,{at:until,end:until}]){
      if(item.end<=cursor) continue;
      const right=Math.min(item.at,until);
      if(right-cursor>=minutes*minute) slots.push(fmt.format(cursor)+"–"+fmt.format(right));
      cursor=Math.max(cursor,Math.ceil(item.end/minute)*minute);
      if(cursor>=until) break;
    }
    lines.push((i?"Завтра":"Сегодня")+" · "+(slots.length?slots.slice(0,4).join(", "):"подходящих окон нет"));
  }
  return lines.concat("Оценка по /plan. Без длительности учитываю 1 минуту. Для серии вижу ближайший повтор. Изменить часы — «Рабочее время 08:00–17:00».").join("\n");
}

async function links(db,id,query,now) {
  const store=everydayStore(db), zone=await store.timezone(id);
  const date=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,dateStyle:"short"});
  const needle=fold(query), found=[];
  const add=(row,source,body)=>{
    if(!body || !fold(body).includes(needle)) return;
    found.push({at:row.created_at,line:date.format(row.created_at)+" · "+source+"\n"+body.slice(0,170)});
  };
  const {results}=await db.prepare(`SELECT title,content,created_at,state FROM everyday_items
    WHERE owner_id=? AND created_at<=? AND
    ((kind='note' AND state='saved' AND title IN (?,?,?)) OR
    (kind='reminder' AND due_at IS NOT NULL AND state IN ('saved','sent') AND title=?))
    ORDER BY created_at DESC LIMIT 300`).bind(id,now,noteTitle,meetingTitle,"Операции RobotCYB",followupTitle).all();
  for(const row of results){
    if(row.title===followupTitle) add(row,"Обещание · /waiting",row.content);
    else if(row.title===noteTitle){
      const c=decode(row);
      if(c) add(row,"Условия · /contacts",c.name+" — "+c.terms);
    } else {
      let e; try{e=JSON.parse(row.content);}catch{continue;}
      if(row.title===meetingTitle && Array.isArray(e?.parts)){
        const part=e.parts.find(p=>fold(String(p?.text)).includes(needle));
        add(row,"Проект · /projects",e.name+(part?" · "+part.text:""));
      } else if(e?.type==="order") add(row,"Заказ · /orders",e.customer+" — "+e.description+" · "+(e.paid?"оплачен":"ждёт оплаты"));
    }
  }
  for(const row of await store.search(id,query)) add(row,row.title===purchaseTitle?"Покупка":row.kind==="document"?"Документ":"Запись",row.content);
  found.sort((a,b)=>b.at-a.at);
  if(!found.length) return "В недавних записях совпадений нет. Попробуй короткое название.";
  const lines=["По записям · "+query,...found.slice(0,8).map(x=>x.line)];
  if(now-found[0].at>30*day) lines.push("Последней найденной записи больше 30 дней. Уточни, действуют ли условия.");
  return lines.join("\n\n");
}

function costs(text) {
  const parts=text.split(";").map(s=>s.trim());
  const months=Number(/^(\d{1,3})\s*мес(?:яц(?:а|ев)?)?\.?$/iu.exec(parts.pop())?.[1]);
  const options=parts.map(s=>/^(.{1,50}?)\s+(\d{1,9})\s*₽?\s*\+\s*(\d{1,9})\s*₽?\s*\/мес\.?$/iu.exec(s));
  if(!months||months>120||options.length<2||options.length>6||options.some(x=>!x)) return "Укажи разовую и ежемесячную суммы в рублях. Пример — Сравни затраты: А 5000 + 300/мес; Б 2000 + 800/мес; 12 мес";
  const sorted=options.map(([,name,a,b])=>({name,a:+a,b:+b,total:+a+months*b})).sort((a,b)=>a.total-b.total);
  const [x,y]=sorted;
  const lines=["Затраты за "+months+" мес. · ₽",...sorted.map(o=>o.name+" — "+o.a+" + "+o.b+" × "+months+" = "+o.total)];
  lines.push(x.total===y.total?"Минимальные суммы равны.":"«"+x.name+"» дешевле «"+y.name+"» на "+(y.total-x.total)+" ₽.");
  if(sorted.length===2 && x.b!==y.b){
    const t=(y.a-x.a)/(x.b-y.b);
    if(t>0) lines.push("С первого полного месяца после точки равенства ("+(Math.floor(t)+1)+"-й месяц) выгоднее «"+(x.b<y.b?x.name:y.name)+"».");
  }
  return lines.concat("Только указанные суммы. Доплаты и изменение тарифов не учтены.").join("\n");
}

export async function mind(db,id,text,now,render){
  if(text==="/mind") return render(guide);
  const choice=/^(?:сравни затраты:|\/cost)\s*(.*)$/iu.exec(text);
  if(choice) return render(costs(choice[1]));
  const length=/^отвечай (кратко|подробно|обычно)[.!]?$/iu.exec(text);
  const hours=/^рабочее время (\d{1,2}):(\d\d)\s*[-–—]\s*(\d{1,2}):(\d\d)$/iu.exec(text);
  const free=/^(?:\/free|когда я свобод(?:ен|на)|найди окно)(?:\s+(?:на )?(\d{1,4})(?:\s*мин(?:ут[уы]?)?)?)?[?.!]*$/iu.exec(text);
  const search=/^(?:\/links|что связано с|связи по)\s+([^?!]{3,80})[?!]*$/iu.exec(text);
  if(!length&&!hours&&!free&&!search) return false;
  const store=personalityStore(db);
  if(length){
    await store.set(id,"answerLength",fold(length[1]),now);
    return render("Стиль ответа в чате — "+fold(length[1])+".");
  }
  if(hours){
    const [a,b,c,d]=hours.slice(1).map(Number), start=60*a+b,end=60*c+d;
    if(a>23||c>23||b>59||d>59||start>=end) return render("Укажи часы в пределах одного дня, например 09:00–18:00.");
    await store.set(id,"workHours",{start,end},now);
    return render("Часы для поиска окон сохранены. Проверить — /free. Уведомления не менял.");
  }
  const profile=await store.read(id);
  if(profile.memoryPaused) return render("Память на паузе. Настройки — /profile.");
  if(search) return render(search[1].trim().length<3?"Уточни название.":await links(db,id,search[1].trim(),now));
  const minutes=Number(free[1]??30);
  return render(minutes>0&&minutes<=1440?await windows(db,id,now,profile,minutes):"Укажи от 1 до 1440 минут.");
}
