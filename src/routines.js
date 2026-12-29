import {priorities} from "./six.js";
import {stockRisks} from "./analytics.js";
import { focus, comparison } from "./compass.js";
import { planDraft } from "./next-plan.js";
import { attention } from "./review.js";
import { readFeed } from "./workbench.js";
import { agenda } from "./agenda.js";
import { calendarDelivery } from "./life.js";
import { projectReport } from "./project-clock.js";
import { insights, insightRequest } from "./insights.js";
import { everydayStore, parseReminder, reminderDayEnd } from "./everyday.js";
import { followupTitle } from "./followups.js";
import { personalityStore } from "./personality.js";

const series = "Автоплан · ";
const morning = "Утренний план";
const evening = "Вечерние итоги";
const capsule = "Капсула времени";
const days = ["воскресенье", "понедельник", "вторник", "среду", "четверг", "пятницу", "субботу"];
const repeat = /^(?:напомни(?: мне)? )?(?:ежедневно|каждый день|кажд(?:ый|ую|ое) (воскресенье|понедельник|вторник|среду|четверг|пятницу|субботу)) (?:в )?(\d{1,2})[:.-](\d\d)\s+(.+)$/iu;

export function nextOccurrence(title, now, zone) {
  const [day, time] = title.slice(series.length).split(" ");
  const prefix = day === "*" ? "" : days[Number(day)] + " ";
  // Skip a nonexistent local hour when clocks move forward.
  for (let offset = 0; offset <= 8; offset++) {
    const due = parseReminder(prefix + time + " дело", now + offset * 86400000, zone)?.due;
    if (due > now) return due;
  }
  return null;
}

async function digest(db, owner, now, zone, label) {
  const end = reminderDayEnd(now, zone);
  const [items, waiting] = await db.batch([
    db.prepare(`SELECT content, due_at FROM everyday_items
      WHERE owner_id = ? AND kind = 'reminder' AND state = 'saved' AND due_at < ?
      AND title NOT IN (?, ?) AND title NOT LIKE ? ORDER BY due_at LIMIT 9`)
      .bind(owner, end, capsule, followupTitle, series + "% digest"),
    db.prepare(`SELECT content, due_at FROM everyday_items
      WHERE owner_id = ? AND kind = 'reminder' AND state IN ('saved','sent')
      AND title = ? AND due_at < ? ORDER BY due_at LIMIT 4`).bind(owner, followupTitle, end),
  ]);
  const stamp = row => new Date(row.due_at).toLocaleString("ru-RU", {
    timeZone: zone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  const profile = await personalityStore(db).read(owner);
  const lines = [label + " · " + zone];
  if (!profile.memoryPaused && profile.personal?.goal) {
    lines.push("Цель — " + profile.personal.goal);
    if (profile.personal.progress) lines.push("Прогресс — " + profile.personal.progress);
  }
  if (!profile.memoryPaused && profile.personal?.step) lines.push("Следующий шаг — " + profile.personal.step);
  lines.push("Дела до конца дня");
  for (const row of items.results.slice(0, 8)) {
    lines.push((row.due_at < now ? "Срок прошёл · " : "• ") + stamp(row) + " " + row.content.slice(0, 145));
  }
  if (items.results.length > 8) lines.push("Ещё дела — /today");
  if (!items.results.length) lines.push("Свободно.");
  if (waiting.results.length) {
    lines.push("Жду ответа · /waiting");
    for (const row of waiting.results.slice(0, 3)) {
      lines.push((row.due_at <= now ? "Пора уточнить · " : "До ") + stamp(row) + " — " +
        row.content.replace(/^.*Обещание собеседника: /u, "").slice(0, 130));
    }
    if (waiting.results.length > 3) lines.push("Остальные — /waiting");
  }
  if (label === evening) {
    const start = reminderDayEnd(end - 36 * 3600000, zone);
    const totals = await db.prepare(`SELECT count(*) AS n FROM everyday_items
      WHERE owner_id = ? AND kind = 'journal' AND state = 'saved' AND created_at >= ? AND created_at < ?`)
      .bind(owner, start, end).first();
    lines.push("Записей в журнале за день — " + totals.n, "Что удалось сегодня? Напиши «Прогресс: …».");
  }
  if (profile.briefHints && !profile.memoryPaused) {
    const extra=await Promise.allSettled([priorities(db,owner,now,zone,label===evening),label===morning?stockRisks(db,owner,now):null]);
    for(const row of extra){
      if(row.status==="fulfilled"&&row.value&&lines.join("\n").length+row.value.length<3450)lines.push(row.value);
      if(row.status==="rejected")console.warn("daily_summary_source_failed");
    }
    try {
      const hints = await insights(db,owner,now);
      hints.push(...await focus(db,owner,profile,now,zone).catch(()=>[]));
      const offer=profile.comparisons?.[0];
      if(label===morning && offer && now-offer.at<30*86400000)hints.push("Последнее сравнение · проверь актуальность цен",comparison(offer));
      if (label===morning) hints.push(...await attention(db,owner,now).catch(()=>[]));
      const conflicts=await agenda(db,owner,now,1,true);
      if(conflicts) hints.unshift(conflicts);
      if(label===morning && profile.personal?.step) {
        const idea=await planDraft(db,owner,now,profile,[{name:profile.personal.step,minutes:30}],true).catch(()=>null);
        if(idea) hints.push(idea);
      }
      if (hints.length) lines.push("Подсказки · /insights",...hints);
    } catch { console.warn("brief_hints_unavailable"); }
  }
  if (label === evening && profile.projectReports && !profile.memoryPaused) {
    try {
      const report=await projectReport(db,owner,now,zone,true);
      if (report) lines.push(report);
    } catch { console.warn("project_report_unavailable"); }
  }
  if (label===morning && profile.morningFeed && profile.feed?.length && !profile.memoryPaused) {
    try {
      const feed=await readFeed(profile.feed,true);
      if (lines.join("\n").length+feed.length<3800) lines.push("Лента · /feed",feed);
      else lines.push("Лента — /feed");
    } catch { lines.push("Лента временно недоступна."); }
  }
  lines.push("Расписание — /brief");
  return lines.join("\n").slice(0,4000);
}

export async function planRequest(db, message, text, now, render) {
  const owner = message.from.id;
  if (await insightRequest(db,owner,text,now,render) !== false) return true;
  const items = everydayStore(db);
  if (/^(?:\/brief|мои сводки|расписание сводок)$/iu.test(text)) {
    const { results } = await db.prepare(`SELECT id, content, due_at, timezone FROM everyday_items
      WHERE owner_id = ? AND kind = 'reminder' AND state = 'saved' AND title LIKE ?
      ORDER BY due_at LIMIT 8`).bind(owner, series + "% digest").all();
    const lines = results.map(row => row.content + " · " +
      new Date(row.due_at).toLocaleString("ru-RU", { timeZone: row.timezone }) + " · " + row.timezone);
    return render(["Мои сводки", ...lines, !lines.length ? "Рассылка выключена." : "",
      "Чтобы включить или сменить время, напиши «Утренний план в 08:00» или «Вечерние итоги в 20:00».",
      "Разово — «С чего начать день?» или «Итоги дня»."].filter(Boolean).join("\n"),
      results.map(row => [{ text: "Отключить · " + row.content, callback_data: "stopreminder:" + row.id }]));
  }
  if (/^(?:с чего начать день|что у меня на день|план на день)[?!.]*$/iu.test(text)) text = morning;
  if (/^(?:как прошёл день|как прошел день|итоги дня)[?!.]*$/iu.test(text)) text = evening;
  const progress = /^прогресс\s*:\s*(.+)$/iu.exec(text);
  if (progress) {
    const store = personalityStore(db);
    if (!(await store.read(owner)).personal?.goal) return render("Сначала напиши «Запомни цель: открыть пасеку».");
    if (progress[1].length > 240) return render("Опиши прогресс в пределах 240 символов.");
    await store.set(owner, "personal", { progress: progress[1] }, now);
    return render("Обновил прогресс. Посмотреть цель — /profile.");
  }
  const summary = /^(утренний план|вечерние итоги)(?: в (\d{1,2})[:.-](\d\d))?$/iu.exec(text);
  const recurring = repeat.exec(text);
  const letter = /^капсула(?: времени)?\s+(.+)$/iu.exec(text);
  if (!summary && !recurring && !letter) return false;
  const zone = await items.timezone(owner);
  const label = summary?.[1].toLowerCase() === "утренний план" ? morning : evening;
  if (summary && !summary[2]) return render(await digest(db, owner, now, zone, label));
  let title = capsule;
  let task, due;
  if (letter) {
    const parsed = parseReminder(letter[1], now, zone);
    task = parsed?.task;
    due = parsed?.due;
  } else {
    const [, day, hour, minute, content] = recurring ?? summary;
    if (+hour > 23 || +minute > 59) return render("Укажи время от 00:00 до 23:59.");
    const weekday = recurring?.[1] ? days.indexOf(day.toLowerCase()) : "*";
    title = series + weekday + " " + hour.padStart(2, "0") + ":" + minute + (summary ? " digest" : "");
    task = summary ? label : content;
    due = nextOccurrence(title, now, zone);
  }
  if (!due || due <= now || !task || task.length > 500) return render("Укажи будущую дату и текст до 500 символов. Например, «Капсула 01.01.2030 в 12:00 Открой письмо».");
  if (summary) {
    // Replace only this digest type, atomically. Keep the old row for replay detection.
    const id = crypto.randomUUID();
    const [insert] = await db.batch([
      db.prepare(`INSERT INTO everyday_items
        (id,owner_id,message_id,kind,title,content,state,created_at,due_at,timezone)
        VALUES (?,?,?,'reminder',?,?,'saved',?,?,?)
        ON CONFLICT(owner_id,message_id,kind) DO NOTHING`)
        .bind(id, owner, message.message_id, title, task, now, due, zone),
      db.prepare(`UPDATE everyday_items SET state='sent', due_at=NULL, lease_until=NULL
        WHERE owner_id=? AND kind='reminder' AND state='saved' AND title LIKE ? AND content=?
        AND id<>? AND EXISTS (SELECT 1 FROM everyday_items WHERE id=?)`)
        .bind(owner, series + "% digest", task, id, id),
    ]);
    if (!insert.meta.changes) return true;
    return render(task + " · каждый день в " + title.split(" ")[3] + " · " + zone + "\nРасписание — /brief",
      [[{ text: "Отключить", callback_data: "stopreminder:" + id }]]);
  }
  const item = await items.draft(owner, message.message_id, "reminder", title, task, now, due, zone);
  if (item.state !== "draft") return true;
  if (!await items.save(owner, item.id, now)) return render("Не удалось сохранить время. Выбери более позднее.");
  return render((letter ? "Письмо себе" : recurring?.[1] ? "Каждую неделю" : "Каждый день") +
    " · " + new Date(due).toLocaleString("ru-RU", { timeZone: zone }) + " · " + zone + "\n" + task,
    [[{ text: "Отменить", callback_data: "stopreminder:" + item.id }]]);
}

export async function routineDelivery(db, item, now) {
  if (item.title === capsule) return { text: "✉️ Письмо из прошлого\n" + item.content };
  if (!item.title.startsWith(series)) return null;
  const calendar = calendarDelivery(item,now);
  if (calendar) return calendar;
  const next = nextOccurrence(item.title, now, item.timezone);
  if (!next) throw new Error("Missing next occurrence");
  const text = item.title.endsWith(" digest")
    ? await digest(db, item.owner_id, now, item.timezone, item.content) : "🔔 " + item.content;
  return { next, text };
}
