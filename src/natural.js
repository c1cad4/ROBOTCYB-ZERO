import { everydayStore, parseReminder } from "./everyday.js";
import { meetingTitle, stamp } from "./project-clock.js";
import { preview } from "./secretary.js";

const pending = "Уточнение времени RobotCYB";
const ttl = 600000;
const day = "сегодня|завтра|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье|\\d{2}\\.\\d{2}\\.\\d{4}";
const time = "(?:в\\s+)?\\d{1,2}(?:\\s*[:.—–−-]\\s*|\\s+)\\d{2}";
const delay = "через\\s+(?:\\d{1,3}\\s+(?:минут[уы]?|час(?:а|ов)?)|час|полчаса)";
const exact = new RegExp("^(?:(?:(?:в )?(?:"+day+")\\s+)?"+time+"|"+delay+")$","iu");
const cancel = /^(?:отмена|отмени|не надо|\/cancel)[.!]?$/iu;
const intro = /^(?:напомни(?:\s+мне)?|\/remind(?:@\w+)?)[\s,:]+/iu;
const help = "Напиши «Напомни купить корм», а затем время. Несколько дел разделяй точкой с запятой.";

// Limit corrections to explicit command words, leaving names and payload intact.
export function correctCommand(text) {
  return text.replace(/^(?:(?:циб|роботциб|robotcyb|cyb|пожалуйста)[,\s]+){1,3}(?=напомн|нопомни|напонми|напмни)/iu,"")
    .replace(/^(?:циб|роботциб|robotcyb|cyb)[,\s]+(?=напомн|нопомни|напонми|проверь мои дела|журнал агентов|расходы за прошлую неделю)/iu,"")
    .replace(/^(?:роботциб|robotcyb|пожалуйста)[,\s]+(?=напомни\s)/iu,"")
    .replace(/^(?:напомнги|напомнни|напонми|нопомни|напомнм|напомниь|напомнт|напомн|напмни|напомни мне мне)(?=[\s,:])/iu,"Напомни")
    .replace(/^напомни[,\s]+пожалуйста[,\s]+/iu,"Напомни ")
    .replace(/^напомни\s+мне\s+(?:сегодя|сегоня|севодня)\s+/iu,"Напомни мне сегодня ")
    .replace(/^(?:список пакупок|список покупк|список покупокк)(?=\s*:)/iu,"Список покупок")
    .replace(/^запомн[иь]и(?=\s)/iu,"Запомни");
}

export function normalizeTime(text) {
  const value=text.trim().replace(/[.!?]+$/u,"").replace(/\s+/gu," ")
    .replace(/^(?:давай|тогда|лучше)\s+/iu,"")
    .replace(/^(сегодя|сегоня|севодня)(?=\s)/iu,"сегодня")
    .replace(/^(завтро|завтр)(?=\s)/iu,"завтра")
    .replace(/(^|\s)в (\d{1,2})(?=$|[,]| [а-яёa-z])/iu,"$1в $2:00")
    .replace(/^(\d{1,2})$/u,"$1:00");
  if(exact.test(value)) return value;
  const apart=new RegExp("^("+day+")\\s+(.+?)\\s+("+time+")$","iu").exec(value);
  return apart ? apart[1]+" "+apart[3]+" "+apart[2] : value;
}

function splitTasks(body) {
  const chunks=[];
  let inherited="";
  const explicitDay=new RegExp("(?:^|\\s)("+day+")(?=\\s|$)","iu");
  for(const clause of body.split(/[;\n]+/u)) {
    const pieces=clause.trim().split(/(?:,\s*(?:(?:а|и)\s+)?|\s+(?:а|и)\s+)(?=напомни\s|(?:сегодня|завтра|через)\s|в\s+\d)/iu);
    for(const piece of pieces) {
      let text=piece.trim().replace(intro,"");
      if(!text) continue;
      const date=explicitDay.exec(text)?.[1];
      if(date) inherited=date;
      else if(inherited && /^в\s+\d/iu.test(text)) text=inherited+" "+text;
      chunks.push(text);
    }
  }
  return chunks;
}

function parsePart(raw,now,zone) {
  const part=normalizeTime(raw);
  if(exact.test(part)) {
    const due=parseReminder(part+" дело",now,zone)?.due;
    return due ? {text:"",due} : {invalid:true};
  }
  const parsed=parseReminder(part,now,zone);
  if(parsed && parsed.task) return {text:parsed.task,due:parsed.due};
  const m=new RegExp("^(?:(?:"+day+")(?:\\s+|$))|(?:\\s+(?:"+day+"))$","iu").exec(part);
  const text=m ? part.replace(m[0],"").trim() : part;
  if(!text || /\d\s*[:–—-]\s*\d|(?:^|\s)через\s|кажд(?:ый|ую|ое)|ежедневно/iu.test(text)) return {invalid:true};
  return {text,day:m?.[0].trim()||""};
}

function ask(render,row,parts) {
  const i=parts.findIndex(p=>!p.due || !p.text);
  const p=parts[i];
  if(!p.text) return render("О чём напомнить "+stamp(p.due,row.timezone)+"? Напиши, например, «купить корм» или ответь на это сообщение. Жду 10 минут.",
    [[{text:"Отмена",callback_data:"cancelitem:"+row.id}]]);
  return render("Когда напомнить"+(parts.length>1?" по пункту №"+(i+1):"")+" — «"+p.text+"»?"+
    (p.day?" День — "+p.day+".":"")+"\nОтветь, например, «в 12:30» или «через 20 минут». Жду 10 минут.",
    [[{text:"Отмена",callback_data:"cancelitem:"+row.id}]]);
}

const scope="owner_id=? AND kind='reminder' AND title=? AND state='draft'";
export function expireQuestions(db,now) {
  return db.prepare("DELETE FROM everyday_items WHERE kind='reminder' AND title=? AND state='draft' AND created_at<=?")
    .bind(pending,now-ttl).run();
}

export async function naturalReminder(db,message,dialogs,source,now,render) {
  const owner=message.from.id;
  const command=intro.test(source);
  const answer=normalizeTime(source);
  const taskAnswer=!command && source.length<=350 && !/[?]/u.test(source) && !source.startsWith("/") &&
    (/^(?:купить|позвонить|забрать|сделать|проверить|написать|взять|полить|оплатить|заказать|отправить|выключить|включить|зайти|съездить|покормить)\s+/iu.test(source)
    || message.reply_to_message?.from?.is_bot && message.reply_to_message?.text?.startsWith("О чём напомнить "));
  if(!command && !taskAnswer && !exact.test(answer) && !cancel.test(source)) return false;
  if(!command && message.reply_to_message && !message.reply_to_message.from?.is_bot) return false;
  const body=command ? source.replace(intro,"").trim() : "";
  const chunks=command ? splitTasks(body) : [];
  if(command) {
    await db.prepare("DELETE FROM everyday_items WHERE "+scope+" AND message_id<?").bind(owner,pending,message.message_id).run();
    if(!body || /^(?:кажд|ежедневно)/iu.test(body)) return false;
    if(chunks.length>8 || body.length>1500) return render("Раздели сообщение на группы до 8 поручений и 1500 символов.");
    if(!chunks.length) return render(help);
  }
  const zone=await everydayStore(db).timezone(owner);
  let row,parts;
  if(command) {
    // Do not turn a replay of a converted checklist into a fresh reminder.
    if(chunks.length>1 && await db.prepare("SELECT id FROM everyday_items WHERE owner_id=? AND message_id=? AND kind='note' AND title=?")
        .bind(owner,message.message_id,meetingTitle).first()) return true;
    parts=chunks.map(raw=>parsePart(raw,now,zone));
    if(parts.length===1 && parts[0].text && parts[0].due) {
      // Preserve the existing single-reminder route, including repeats and calendar export.
      return false;
    }
    if(parts.some(p=>p.invalid || p.text.length>350)) return render("Проверь время и текст каждого дела (до 350 символов). "+help);
    if(parts.some(p=>p.due && p.due<=now)) return render("Один из сроков уже прошёл. Укажи будущее время. Пока ничего не сохранено.");
    const dialog=(await dialogs.active(owner))?.id??null;
    row=await everydayStore(db).draft(owner,message.message_id,"reminder",pending,JSON.stringify({dialog,parts}),now,null,zone);
    if(row.title!==pending || row.state!=="draft") return true;
    if(parts.some(p=>!p.due || !p.text)) return ask(render,row,parts);
  } else {
    row=await db.prepare("SELECT * FROM everyday_items WHERE "+scope+" AND created_at>? AND message_id<? ORDER BY message_id DESC LIMIT 1")
      .bind(owner,pending,now-ttl,message.message_id).first();
    if(!row) return false;
    const saved=JSON.parse(row.content);
    if(saved.dialog!==((await dialogs.active(owner))?.id??null)) return false;
    if(cancel.test(source)) {
      await everydayStore(db).cancel(owner,row.id);
      return render("Отменено. Напоминаний не добавил.");
    }
    if(row.timezone!==zone) return render("Часовой пояс изменился. Пришли поручение заново.");
    parts=saved.parts;
    const p=parts.find(p=>!p.due || !p.text);
    if(!p || saved.last>=message.message_id) return true;
    if(!p.text) {
      if(!taskAnswer || exact.test(answer)) return ask(render,row,parts);
      p.text=source;
      saved.confirm=true;
    } else {
      if(!exact.test(answer)) return false;
      const when=p.day && new RegExp("^"+time+"$","iu").test(answer) ? p.day+" "+answer : answer;
      const parsed=parseReminder(when+" дело",now,zone);
      if(!parsed || parsed.due<=now) return render("Это время уже прошло или не существует. Укажи другой срок, например «завтра в 10:00».");
      p.due=parsed.due;
    }
    if(saved.confirm) row.confirm=true;
    if(parts.some(part=>!part.due || !part.text)) {
      saved.last=message.message_id;
      const result=await db.prepare("UPDATE everyday_items SET content=?,created_at=? WHERE "+scope+" AND id=? AND content=?")
        .bind(JSON.stringify(saved),now,owner,pending,row.id,row.content).run();
      return result.meta.changes ? ask(render,row,parts) : true;
    }
  }
  if(parts.some(p=>p.due<=now)) {
    await everydayStore(db).cancel(owner,row.id);
    return render("Пока уточняли время, один из сроков прошёл. Пришли обновлённый список.");
  }
  const where=scope+" AND id=? AND content=?";
  if(parts.length===1 && !row.confirm) {
    const p=parts[0];
    const result=await db.prepare("UPDATE everyday_items SET state='saved',title='Напоминание',content=?,due_at=?,repeats_left=2 WHERE "+where)
      .bind(p.text,p.due,owner,pending,row.id,row.content).run();
    if(!result.meta.changes) return true;
    return render("🔔 Готово, напомню: "+p.text+"\n"+stamp(p.due,zone)+" · "+zone+"\nТри уведомления с интервалом 10 минут.",
      [[{text:"Отменить",callback_data:"stopreminder:"+row.id},{text:"В календарь",callback_data:"calendaritem:"+row.id}]]);
  }
  const content=JSON.stringify({version:1,name:"Поручения",key:"поручения",zone,personalList:true,
    parts:parts.map(p=>({text:p.text,due:p.due,type:"Задача",done:false}))});
  const result=await db.prepare("UPDATE everyday_items SET kind='note',title=?,content=? WHERE "+where)
    .bind(meetingTitle,content,owner,pending,row.id,row.content).run();
  if(!result.meta.changes) return true;
  return preview({...row,content},render,"Проверь время. По одному уведомлению на каждый срок.");
}
