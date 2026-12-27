import { everydayStore, reminderDayEnd } from "./everyday.js";
import { actionable, blocked, meetingTitle } from "./project-clock.js";

const day = 86400000;
function duration(text) {
  const match=/(?:на|длительность|займ[её]т)\s+(\d{1,3})\s*(мин|час|ч(?=\s|$))/iu.exec(text);
  return match && +match[1] ? Math.min(1440,+match[1]*(match[2].toLowerCase()==="мин"?1:60)) : 1;
}

export async function agenda(db,owner,now,period=1,compact=false,raw=false) {
  const zone=await everydayStore(db).timezone(owner);
  let end=reminderDayEnd(now,zone);
  for(let i=1;i<period;i++) end=reminderDayEnd(end+12*3600000,zone);
  const [reminders,meetings]=await db.batch([
    db.prepare(`SELECT due_at,content FROM everyday_items WHERE owner_id=? AND kind='reminder'
      AND state='saved' AND due_at<? AND title NOT LIKE 'Автоплан · % digest'
      AND title!='Капсула времени' ORDER BY due_at LIMIT 101`).bind(owner,end),
    db.prepare(`SELECT content FROM everyday_items WHERE owner_id=? AND kind='note' AND title=?
      AND state='saved' AND json_valid(content) ORDER BY created_at DESC LIMIT 101`).bind(owner,meetingTitle),
  ]);
  const items=reminders.results.slice(0,100).map(row=>({at:row.due_at,text:row.content}));
  let waiting=0;
  for(const row of meetings.results.slice(0,100)) {
    const m=JSON.parse(row.content);
    if(m.version!==1) continue;
    for(const p of m.parts) {
      if(!actionable(p)||p.done||!p.due||p.due>=end) continue;
      if(blocked(m.parts,p)) {waiting++;continue;}
      items.push({at:p.due,text:m.name+" · "+p.text});
    }
  }
  items.sort((a,b)=>a.at-b.at);
  let latest=null,hits=0;
  for(const item of items) {
    item.end=item.at+duration(item.text)*60000;
    if(latest && latest.end>item.at) {latest.conflict=item.conflict=true;hits++;}
    if(!latest || latest.end<item.end) latest=item;
  }
  if(raw) return {items,zone,truncated:meetings.results.length>100 || reminders.results.length>100};
  const clock=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
  const lines=[period===1?"План на сегодня · "+zone:"Ближайшие "+period+" дн. · "+zone];
  const first=items.find(r=>r.at>=now)??items[0];
  if(first) lines.push((first.at<now?"Проверь пропущенное":"Ближайшее")+" — "+clock.format(first.at)+" · "+first.text.slice(0,100));
  if(hits) lines.push("⚠ Есть пересечения. Проверь отмеченные сроки в /plan.");
  if(waiting) lines.push("Ждут предыдущего шага — "+waiting+" · /projects");
  if(compact) return hits ? lines.slice(2).join("\n") : "";
  if(!items.length) lines.push("На этот период нет доступных дел со сроком.");
  for(const r of items.slice(0,16)) lines.push((r.conflict?"⚠ ":"• ")+clock.format(r.at)+(r.at<now?" · срок прошёл":"")+" · "+r.text.slice(0,126));
  if(items.length>16 || meetings.results.length>100 || reminders.results.length>100) lines.push("Список сокращён. Проверяю первые 100 напоминаний и последние 100 протоколов.");
  lines.push("Учитываю ближайший повтор каждой серии. Для проверки пересечений укажи длительность, например «на 30 минут». Перенос — «Проверить насос перенеси на завтра в 10».");
  return lines.join("\n");
}
