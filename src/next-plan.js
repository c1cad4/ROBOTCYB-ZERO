import { agenda } from "./agenda.js";
import { localWallClock, toInstant } from "./everyday.js";
import { personalityStore } from "./personality.js";

const minute=60000,day=86400000;
export async function planDraft(db,id,now,profile,tasks,compact=false) {
  const {items,zone,truncated}=await agenda(db,id,now,2,false,true);
  if(truncated) return "Слишком много записей. Сначала проверь /plan.";
  const {start=540,end=1080}=profile.workHours??{};
  const date=Math.floor(localWallClock(now,zone)/day)*day;
  const fmt=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,hour:"2-digit",minute:"2-digit"});
  const gaps=[];
  for(let i=0;i<2;i++){
    const wall=date+i*day;
    const from=toInstant(wall+start*minute,zone),until=toInstant(wall+end*minute,zone);
    if(from===null||until===null) continue;
    let cursor=Math.max(from,Math.ceil(now/minute)*minute);
    for(const entry of [...items,{at:until,end:until}]){
      if(entry.end<=cursor) continue;
      const right=Math.min(entry.at,until);
      if(right>cursor) gaps.push({cursor,right,label:i?"Завтра":"Сегодня"});
      cursor=Math.max(cursor,Math.ceil(entry.end/minute)*minute);
      if(cursor>=until) break;
    }
  }
  const lines=[],missed=[];
  for(const task of tasks){
    const len=task.minutes*minute;
    const slot=gaps.find(g=>g.right-g.cursor>=len);
    if(!slot){missed.push(task.name);continue;}
    lines.push(slot.label+" "+fmt.format(slot.cursor)+"–"+fmt.format(slot.cursor+len)+" · "+task.name);
    slot.cursor+=len;
  }
  if(missed.length) lines.push("Не поместилось — "+missed.join(", "));
  if(compact) return "Предложение на 30 минут · "+lines.join("\n");
  return ["Черновик · "+zone,...lines,"Приоритет — порядок в запросе. Учитываю ближайший повтор, без длительности — 1 мин. Напоминания не созданы."].join("\n");
}

export async function scheduleRequest(db,id,text,now,render) {
  const request=/^(?:распланируй(?: день)?|\/schedule)(?:[ :]+([\s\S]+))?$/iu.exec(text);
  if(!request) return false;
  const profile=await personalityStore(db).read(id);
  if(profile.memoryPaused) return render("Память на паузе. Настройки — /profile.");
  const parts=request[1]?.split(/[;\n]/u).map(x=>x.trim()).filter(Boolean)??[];
  const tasks=[];
  if(!parts.length && profile.personal?.step) tasks.push({name:profile.personal.step,minutes:30});
  for(const item of parts){
    const m=/^(.{1,110}?)\s+(?:на )?(\d{1,3})\s*(мин(?:ут[уы]?)?|ч(?:ас(?:а|ов)?)?)\.?$/iu.exec(item);
    const minutes=m && Number(m[2])*(/^ч/iu.test(m[3])?60:1);
    if(!minutes||minutes>720||parts.length>10) return render("Укажи до 10 дел с длительностью от 1 до 720 минут. Например «Распланируй: закупка 1 час; звонок 20 мин».");
    tasks.push({name:m[1],minutes});
  }
  if(!tasks.length) return render("Напиши «Распланируй: закупка 1 час; звонок 20 мин» или задай следующий шаг в /profile.");
  return render(await planDraft(db,id,now,profile,tasks));
}
