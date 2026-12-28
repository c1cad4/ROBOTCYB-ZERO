import {multiList} from "./intent-pack.js";
import { personalList } from "./life.js";
import { actionable, blocked, changeMeeting, deadlines, meetingTitle as title, projectReport, stamp } from "./project-clock.js";
import { personalityStore } from "./personality.js";
import { everydayStore } from "./everyday.js";


const button = (text, callback_data) => ({text,callback_data});
const help = "Напиши «Проект Пасека: Иван пришлёт цену завтра; мне нужно уточнить количество». Можно ответить на сообщение словами «Разбери переговоры» или «Проект Пасека». Связь задач — «После №1 заказать доставку завтра в 12:30». Отчёт — /progress. Для обзора напиши «Покажи проект Пасека».";
const scope = "owner_id=? AND kind='note' AND title=? AND json_valid(content) AND json_extract(content,'$.version')=1";
const day = 86400000;

function classify(text) {
  if (/\?|возможно|наверное|не договорились|не решили|не утвердили|пока не|не (?:соглас|подтвер|могу|буд|пришл)|отмен|предварительн|если |под вопросом|ориентировочн|неизвестно/iu.test(text)) return "Уточнить";
  if (/не нужно|не надо|не смогу|не получится|не будет|не достав|не отправ|не привез/iu.test(text)) return "Уточнить";
  if (/нужно|надо|прошу|пришлите|^пришли |уточни(?:те)?(?![а-я])|проверь|подтверди(?:те)?(?![а-я])|согласуй|закажи|мне до |отправь/iu.test(text)) return "Задача";
  if (/договорились|решили|согласова|подтверждаю|подтвержд[её]н[аыо]?|утвердили/iu.test(text)) return "Решение";
  if (/обеща|пришлю|пришл[её]т|пришлют|отправл|отправит|позвон|доставит|привез|сообщ|уточню|сделаю|подтвержу/iu.test(text)) return "Обещание";
  return "К сведению";
}

export function preview(row, render, notice) {
  const {name,parts,zone,alerts,personalList:personal,shopping} = JSON.parse(row.content);
  const draft = row.state === "draft";
  const actions = parts.filter(actionable);
  const lines = [name + (draft ? (personal ? " · проверь список" : " · проверь разбор") : " · выполнено " + actions.filter(p=>p.done).length + "/" + actions.length)];
  if (notice) lines.unshift(notice);
  const timed=parts.some(p=>p.due);
  if (timed) lines.push(zone + (draft ? " · проверь сроки" : alerts ? " · напоминания включены" : " · без напоминаний"));
  const rows = [];
  parts.forEach((p,i)=>{
    const task = actions.includes(p);
    lines.push((i+1) + ". " + (p.done ? "✓ " : "") + (personal ? "" : p.type + " — ") + p.text +
      (p.due ? " · " + stamp(p.due,zone) : "") + (blocked(parts,p) ? " · ждёт №"+(p.after+1) : ""));
    if (!draft && task && !blocked(parts,p)) rows.push([button((p.done ? "Вернуть " : shopping ? "Куплено " : "Готово ") + "№" + (i+1), "sec:" + (p.done ? "undo" : "done") + i + ":" + row.id)]);
  });
  const open = actions.filter(p=>!p.done);
  if (!personal && open.length) {
    const subject = open.slice(0,3).map(p=>"«"+p.text.slice(0,120).replace(/[.]+$/u,"")+"»").join(", ");
    const reply = "Спасибо! Хочу сверить детали. " + subject + ". Подскажите, пожалуйста, кто отвечает за каждый пункт и какие сроки в силе?";
    lines.push("\nЧерновик ответа\n" + reply);
    if (reply.length <= 256) rows.push([{text:"Скопировать ответ",copy_text:{text:reply}}]);
  } else if (draft && !personal) lines.push("\nЧерновик ответа\nСпасибо! Верно ли я понял, что актуально следующее — «"+parts[0].text+"»?");
  if (draft) rows.unshift([button(personal?"Сохранить список":"Сохранить проект","sec:save:"+row.id),button("Отмена","cancelitem:"+row.id)]);
  else rows.push([personal?button("Личные дела","life:0"):button("Все протоколы","sec:list0")]);
  if (draft && timed) {
    rows[0][0].text="Без напоминаний";
    rows.unshift([button("Сохранить с напоминаниями","sec:alarm:"+row.id)]);
  }
  if (!draft && alerts) rows.push([button("Отключить напоминания","sec:mute:"+row.id)]);
  return render(lines.join("\n"),rows);
}

async function list(db,owner,page,render) {
  const {results} = await db.prepare(`SELECT id,content FROM everyday_items WHERE ${scope}
    AND state='saved' ORDER BY created_at DESC,id DESC LIMIT 7 OFFSET ?`).bind(owner,title,page*6).all();
  if (!results.length) return render("Здесь пока нет протоколов. "+help);
  const rows = results.slice(0,6).map(row=>{
    const {name,parts}=JSON.parse(row.content);
    const open=parts.filter(p=>!p.done && actionable(p));
    return [button(name+" · открыто "+open.length+" · "+parts[0].text.slice(0,22),"sec:open:"+row.id)];
  });
  const nav=[];
  if (page) nav.push(button("Назад","sec:list"+(page-1)));
  if (results.length>6) nav.push(button("Дальше","sec:list"+(page+1)));
  if (nav.length) rows.push(nav);
  return render("Проекты · выбери протокол\n"+help,rows);
}

export async function secretary(db,message,text,now,render) {
  const owner=message.from.id;
  if (/^(?:\/progress|отч[её]т по проектам|как идут проекты)[?!.]*$/iu.test(text)) {
    const report=await projectReport(db,owner,now,await everydayStore(db).timezone(owner));
    return render((report || "Нет сохранённых проектов.")+"\nДля ежедневной сводки напиши «Включи отчёты по проектам». Расписание — /brief.");
  }
  if (/^(включи|выключи) отч[её]ты по проектам$/iu.test(text)) {
    const enabled=/^включи/iu.test(text);
    await personalityStore(db).set(owner,"projectReports",enabled,now);
    return render(enabled ? "Отчёты добавлены в вечерние итоги. Для доставки задай время, например «Вечерние итоги в 20:00». Расписание — /brief." : "Отчёты отключены. Разовая проверка — /progress.");
  }
  if (/^(?:\/projects|мои проекты|проекты)$/iu.test(text)) return list(db,owner,0,render);
  const project=/^(?:дела проекта|покажи проект|\/projects)\s+([^\n]{1,48})$/iu.exec(text);
  if (project) {
    const {results}=await db.prepare(`SELECT id,content FROM everyday_items WHERE ${scope}
      AND state='saved' AND json_extract(content,'$.key')=? ORDER BY created_at DESC,id DESC LIMIT 11`)
      .bind(owner,title,project[1].trim().toLowerCase()).all();
    if (!results.length) return render("Проект не найден. Проверь название в /projects.");
    const lines=[project[1]+" · открытые пункты"];
    const rows=[];
    for (const [i,row] of results.slice(0,10).entries()) {
      const tasks=JSON.parse(row.content).parts.filter(p=>actionable(p) && !p.done);
      lines.push((i+1)+". "+(tasks.length ? tasks.slice(0,2).map(p=>p.text.slice(0,110)).join(" · ") : "Открытых пунктов нет."));
      rows.push([button("Протокол №"+(i+1)+" · открыто "+tasks.length,"sec:open:"+row.id)]);
    }
    if (results.length>10) lines.push("Показаны 10 последних протоколов. Остальные — /projects.");
    return render(lines.join("\n"),rows);
  }
  const match=/^(?:\/meeting|разбери (?:переговоры|переписку|договорённости)|проект[ \t]+([^:\n]{1,48}))(?:(?:[ \t]*:|\n)[ \t]*([\s\S]+))?$/iu.exec(text);
  const personal=personalList(text)??(!message.reply_to_message?multiList(text):null);
  if (!match && !personal) return false;
  const reply=message.reply_to_message;
  const source=(personal?.source || match?.[2] || (reply?.chat?.id===owner && (reply.text || reply.caption)) || "").trim();
  if (!source) return match?.[1] && !reply ? false : render(help);
  const name=personal?.name || match?.[1]?.trim() || "Переговоры";
  const chunks=source.split(/[;\n]+|(?<=[.!?])\s+/u).map(s=>s.trim()).filter(Boolean);
  if (!chunks.length || source.length>1600 || chunks.length>10 || chunks.some(s=>s.length>350))
    return render("Раздели текст на части до 10 пунктов и 1600 символов. Каждый пункт до 350 символов.");
  const parts=chunks.map(text=>({text,type:personal?"Задача":classify(text),done:false}));
  const zone=await everydayStore(db).timezone(owner);
  const problem=personal?.shopping ? null : deadlines(parts,now,zone);
  if (problem) return render(problem);
  const row=await everydayStore(db).draft(owner,message.message_id,"note",title,JSON.stringify({version:1,name,zone,...(personal?{personalList:true,shopping:personal.shopping}:{}),key:name.toLowerCase(),parts}),now);
  if (row.title!==title || row.state!=="draft") return render("Проверь сохранённые протоколы в /projects.");
  return preview(row,render,personal?.multi && parts.some(p=>!p.due)?"Пункты без точного времени останутся в списке без уведомлений.":undefined);
}

export async function secretaryAction(db,owner,data,now,render) {
  const page=/^sec:list(\d{1,6})$/u.exec(data);
  if (page) return list(db,owner,Number(page[1]),render);
  const match=/^sec:(save|alarm|mute|open|done\d|undo\d):([a-f0-9-]{36})$/u.exec(data);
  const unavailable=()=>render("Протокол недоступен. Открой /projects.");
  if (!match) return unavailable();
  const [,op,id]=match;
  const where=scope+" AND id=?";
  const notice=op==="open" ? null : await changeMeeting(db,owner,id,op,now);
  const row=await db.prepare(`SELECT id,state,content FROM everyday_items WHERE ${where} AND state='saved'`)
    .bind(owner,title,id).first();
  return row ? preview(row,render,notice) : unavailable();
}

export function expireMeetingDrafts(db,now) {
  return db.prepare("DELETE FROM everyday_items WHERE kind='note' AND title=? AND state='draft' AND created_at<=? AND json_valid(content) AND json_extract(content,'$.version')=1")
    .bind(title,now-day).run();
}
