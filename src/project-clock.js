import { parseReminder, reminderDayEnd } from "./everyday.js";

export const meetingTitle = "Протокол RobotCYB";
export const actionable = p => ["Задача","Обещание","Уточнить"].includes(p.type);
export const blocked = (parts,p) => p.after != null && !parts[p.after]?.done;
export const stamp = (due,zone) => new Date(due).toLocaleString("ru-RU",{timeZone:zone,dateStyle:"short",timeStyle:"short"});

export function deadlines(parts,now,zone) {
  for (const [i,p] of parts.entries()) {
    const links=[...p.text.matchAll(/после\s*(?:пункта\s*)?№\s*(\d+)/giu)];
    if (links.length) {
      const index=Number(links[0][1])-1;
      if (links.length!==1 || index<0 || index>=i || !actionable(parts[index]))
        return "Пункт №"+(i+1)+" должен ссылаться на одну предыдущую задачу. Например, «После №1 заказать доставку».";
      p.after=index;
      if (!actionable(p)) p.type="Задача";
    }
    const clean=p.text.replace(/после\s*(?:пункта\s*)?№\s*\d+/giu,"").trim();
    // Require a time marker. Quantities, prices and bare dates are not deadlines.
    const times=[...clean.matchAll(/(?:^|\s)((?:(?:сегодня|завтра|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье|\d{2}\.\d{2}\.\d{4})\s+)?(?:в\s+|до\s+|к\s+)?\d{1,2}\s*[:–—-]\s*\d{2}|через\s+(?:\d{1,3}\s+(?:минут[уы]?|час(?:а|ов)?)|час|полчаса))(?=$|[\s,.!?])/giu)];
    if (!times.length) continue;
    if (times.length>1) return "В пункте №"+(i+1)+" несколько сроков. Раздели его на два пункта.";
    const time=times[0][1].replace(/(?:до|к)\s+/iu,"в ");
    if (time.includes("-") && !/в\s+\d/iu.test(time)) continue;
    const due=parseReminder(time+" дело",now,zone)?.due;
    if (!due) return "Проверь время в пункте №"+(i+1)+". Например, «завтра в 12:30».";
    if (!actionable(p)) p.type="Задача";
    p.due=due;
  }
  return null;
}

function pending(m) {
  return m.parts.filter(p=>m.alerts && p.due && !p.sent && !p.done && !blocked(m.parts,p));
}
export function nextDue(m) {
  const active=pending(m);
  return active.length ? Math.min(...active.map(p=>p.due)) : null;
}

// Serialize edits and delivery using the previously read document as a version.
export async function changeMeeting(db,owner,id,operation,now) {
  for (let attempt=0;attempt<4;attempt++) {
    const row=await db.prepare(`SELECT content,state,created_at FROM everyday_items
      WHERE owner_id=? AND id=? AND kind='note' AND title=?`).bind(owner,id,meetingTitle).first();
    if (!row) return;
    const m=JSON.parse(row.content);
    if (m.version!==1) return;
    if (operation==="save" || operation==="alarm") {
      if (row.state!=="draft" || row.created_at<=now-86400000) return;
      m.alerts=operation==="alarm";
    } else {
      if (row.state!=="saved") return;
      if (operation==="mute") m.alerts=false;
      else {
        const i=Number(operation.at(-1)), p=m.parts[i];
        if (!p || !actionable(p)) return;
        const done=operation.startsWith("done");
        if (Boolean(p.done)===done) return;
        if (done && blocked(m.parts,p)) return "Сначала заверши №"+(p.after+1)+".";
        if (!done && m.parts.some(q=>q.after===i && q.done)) return "Сначала верни в работу зависимый пункт.";
        p.done=done;
        p.completedAt=done ? now : null;
      }
    }
    const result=await db.prepare(`UPDATE everyday_items SET state='saved',content=?,due_at=?
      WHERE owner_id=? AND id=? AND state=? AND content=?`)
      .bind(JSON.stringify(m),nextDue(m),owner,id,row.state,row.content).run();
    if (result.meta.changes) return;
  }
  return "Проект обновился. Повтори действие.";
}

export async function deliverProjects(db,now,api,access) {
  const {results}=await db.prepare(`SELECT id,owner_id,content FROM everyday_items
    WHERE kind='note' AND state='saved' AND title=? AND due_at<=? AND (lease_until IS NULL OR lease_until<=?)
    ORDER BY due_at LIMIT 12`).bind(meetingTitle,now,now).all();
  await Promise.all(results.map(async row=>{
    const owner=row.owner_id;
    const lease=now+300000;
    const claim=await db.prepare(`UPDATE everyday_items SET lease_until=? WHERE owner_id=? AND id=? AND content=?
      AND state='saved' AND due_at<=? AND (lease_until IS NULL OR lease_until<=?)`)
      .bind(lease,owner,row.id,row.content,now,now).run();
    if (!claim.meta.changes) return;
    const m=JSON.parse(row.content);
    const due=pending(m).filter(p=>p.due<=now);
    const indices=due.map(p=>m.parts.indexOf(p));
    if (!access.includes(String(owner))) {
      await db.prepare("UPDATE everyday_items SET lease_until=? WHERE id=? AND lease_until=?").bind(now+3600000,row.id,lease).run();
      return;
    }
    try {
      if (indices.length) await api("sendMessage",{chat_id:owner,
        text:"🔔 "+m.name+" · "+m.zone+"\n"+indices.map(i=>"№"+(i+1)+" · "+stamp(m.parts[i].due,m.zone)+" · "+m.parts[i].text).join("\n"),
        reply_markup:{inline_keyboard:indices.map(i=>[{text:"Готово №"+(i+1),callback_data:"sec:done"+i+":"+row.id}])}});
    } catch (error) {
      await db.prepare("UPDATE everyday_items SET lease_until=? WHERE id=? AND lease_until=?")
        .bind(now+Math.max(60000,(error.retryAfter||60)*1000),row.id,lease).run();
      console.warn("project_delivery_failed");
      return;
    }
    // Preserve concurrent completion edits while recording just the notices sent.
    for(let retry=0;retry<4;retry++) {
      const latest=await db.prepare("SELECT content FROM everyday_items WHERE id=? AND owner_id=? AND lease_until=?").bind(row.id,owner,lease).first();
      if (!latest) return;
      const current=JSON.parse(latest.content);
      for(const i of indices) current.parts[i].sent=true;
      const result=await db.prepare(`UPDATE everyday_items SET content=?,due_at=?,lease_until=NULL
        WHERE id=? AND owner_id=? AND lease_until=? AND content=?`)
        .bind(JSON.stringify(current),nextDue(current),row.id,owner,lease,latest.content).run();
      if (result.meta.changes) return;
    }
  }));
}

export async function projectReport(db,owner,now,zone,compact=false) {
  const end=reminderDayEnd(now,zone);
  const start=reminderDayEnd(end-36*3600000,zone);
  const {results}=await db.prepare(`SELECT content FROM everyday_items WHERE owner_id=? AND kind='note'
    AND title=? AND state='saved' AND json_valid(content) ORDER BY created_at DESC LIMIT 101`).bind(owner,meetingTitle).all();
  const projects=new Map();
  for(const row of results.slice(0,100)) {
    const m=JSON.parse(row.content);
    if(m.version!==1) continue;
    const stats=projects.get(m.key) ?? {name:m.name,total:0,done:0,today:0,blocked:0,late:0};
    for(const p of m.parts.filter(actionable)) {
      stats.total++;
      if(p.done) {
        stats.done++;
        if(p.completedAt>=start && p.completedAt<end) stats.today++;
      } else {
        if(blocked(m.parts,p)) stats.blocked++;
        if(p.due && p.due<now) stats.late++;
      }
    }
    projects.set(m.key,stats);
  }
  if(!projects.size) return "";
  const lines=["Проекты · /projects"];
  const max=compact?4:26;
  for(const s of [...projects.values()].slice(0,max)) {
    lines.push(s.name+" · готово "+s.done+"/"+s.total+" · сегодня +"+s.today+
      (s.blocked?" · ждут "+s.blocked:"")+(s.late?" · срок прошёл "+s.late:""));
  }
  if(projects.size>max || results.length>100) lines.push("Показана часть проектов по последним 100 протоколам. Все протоколы — /projects.");
  return lines.join("\n");
}
