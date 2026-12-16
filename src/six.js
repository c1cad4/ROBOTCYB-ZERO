import {stockRisks} from "./analytics.js";
import {personalityStore} from "./personality.js";
import {everydayStore,reminderDayEnd,parsePurchase,purchaseTitle} from "./everyday.js";
import {meetingTitle,actionable,blocked,stamp} from "./project-clock.js";
import {followupTitle} from "./followups.js";

const normal=s=>s.toLowerCase().replaceAll("ё","е").replace(/\s+/gu," ").trim();
async function projects(db,owner){
  return (await db.prepare("SELECT content FROM everyday_items WHERE owner_id=? AND kind='note' AND title=? AND state='saved' AND json_valid(content) ORDER BY created_at DESC,id DESC LIMIT 101").bind(owner,meetingTitle).all()).results;
}
export async function priorities(db,owner,now,zone,evening){
  const rows=await projects(db,owner);
  const end=reminderDayEnd(now,zone),start=reminderDayEnd(end-36*3600000,zone);
  const work=[],done=[];
  let waiting=0;
  for(const row of rows.slice(0,100)){
    const m=JSON.parse(row.content);
    if(m.version!==1||!Array.isArray(m.parts))continue;
    for(const p of m.parts.filter(actionable)){
      const line=m.name+" · "+p.text.slice(0,100);
      if(p.done){if(p.completedAt>=start&&p.completedAt<=now)done.push(line);continue;}
      if(blocked(m.parts,p)){waiting++;continue;}
      if(p.due>=end)continue;
      work.push({at:p.due||Infinity,line:line+(p.due?" · "+(p.due<now?"просрочено ":"")+stamp(p.due,zone):" · без срока")});
    }
  }
  work.sort((a,b)=>a.at-b.at);
  const lines=[];
  if(evening&&done.length)lines.push("Закрыто сегодня — "+done.length,...done.slice(0,2));
  if(work.length)lines.push(evening?"Осталось на контроле · /projects":"С чего начать · /projects",...work.slice(0,3).map(x=>x.line));
  if(waiting)lines.push("Ждут предыдущего шага — "+waiting);
  if(rows.length>100)lines.push("По последним 100 записям проектов.");
  return lines.join("\n");
}

async function topicCard(db,owner,input,zone){
  const key=normal(input);
  if(key.length<2)return "Уточни тему.";
  const [notes,rows]=await Promise.all([projects(db,owner),db.prepare("SELECT title,content,created_at FROM everyday_items WHERE owner_id=? AND ((kind='note' AND title=? AND state='saved') OR (kind='reminder' AND title=? AND state IN ('saved','sent'))) ORDER BY created_at DESC,id DESC LIMIT 201").bind(owner,purchaseTitle,followupTitle).all()]);
  const names=new Set(),buys=[],pending=[];
  let total=0;
  for(const row of notes.slice(0,100)){
    const m=JSON.parse(row.content);
    if(m.version===1&&Array.isArray(m.parts)&&normal([m.name,...m.parts.map(p=>p.text)].join(" ")).includes(key))names.add(m.name);
  }
  for(const row of rows.results.slice(0,200)){
    if(!normal(row.content).includes(key))continue;
    if(row.title===followupTitle){pending.push(row.content.slice(0,120));continue;}
    const p=parsePurchase(row.content);
    if(!p)continue;
    total+=p.total;
    buys.push(stamp(row.created_at,zone)+" · "+p.item.slice(0,65)+" · "+(p.total/100).toLocaleString("ru-RU")+" ₽"+(p.supplier?" · "+p.supplier.slice(0,60):""));
  }
  const lines=["По теме «"+input+"»"];
  if(names.size)lines.push("Проекты · /projects",...Array.from(names).slice(0,5));
  if(buys.length)lines.push("Покупки · "+buys.length+" на "+(total/100).toLocaleString("ru-RU")+" ₽",...buys.slice(0,5));
  if(pending.length)lines.push("Жду ответа · /waiting",...pending.slice(0,3));
  lines.push(lines.length===1?"Совпадений нет.":"Совпадения по тексту. Сумма относится ко всем найденным покупкам.");
  if(notes.length>100||rows.results.length>200)lines.push("По последним 100 протоколам и 200 покупкам и ожиданиям.");
  return lines.join("\n");
}

export async function six(db,owner,text,now,render){
  const topic=/^(?:сводка по теме|всё по теме|все по теме)\s*:?\s+(.{2,60})$/iu.exec(text);
  const cmd=normal(text).replace(/[!?\.]+$/u,"");
  if(!topic&&!["приоритеты проектов","что осталось на сегодня","итог моих дел","чего не хватит на три дня"].includes(cmd))return false;
  if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  const zone=await everydayStore(db).timezone(owner);
  if(topic)return render(await topicCard(db,owner,topic[1],zone));
  if(cmd==="чего не хватит на три дня")return render(await stockRisks(db,owner,now)||"Нет подтверждённых предупреждений. Проверь полноту записей — /stock.");
  return render(await priorities(db,owner,now,zone,cmd==="итог моих дел")||"В проектах нет подходящих дел. Все планы — /projects.");
}