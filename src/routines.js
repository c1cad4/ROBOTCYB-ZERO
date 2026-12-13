import { everydayStore, parseReminder, reminderDayEnd } from "./everyday.js";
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
  const items = await db.prepare(`SELECT content, due_at FROM everyday_items
    WHERE owner_id = ? AND kind = 'reminder' AND state = 'saved' AND due_at < ?
    AND title NOT LIKE ? AND title != ? ORDER BY due_at LIMIT 10`)
    .bind(owner, end, series + "%", capsule).all();
  const profile = await personalityStore(db).read(owner);
  const lines = [label + " · " + zone];
  if (!profile.memoryPaused && profile.personal?.goal) {
    lines.push("Цель — " + profile.personal.goal);
    if (profile.personal.progress) lines.push("Прогресс — " + profile.personal.progress);
  }
  lines.push("Активные разовые напоминания до конца дня");
  for (const row of items.results) {
    const time = new Date(row.due_at).toLocaleTimeString("ru-RU", { timeZone: zone, timeStyle: "short" });
    lines.push("• " + time + " " + row.content.slice(0, 160));
  }
  if (!items.results.length) lines.push("Свободно.");
  if (label === evening) {
    const start = reminderDayEnd(end - 36 * 3600000, zone);
    const totals = await db.prepare(`SELECT count(*) AS n FROM everyday_items
      WHERE owner_id = ? AND kind = 'journal' AND state = 'saved' AND created_at >= ? AND created_at < ?`)
      .bind(owner, start, end).first();
    lines.push("Записей в журнале за день — " + totals.n, "Что удалось сегодня? Напиши «Прогресс: …».");
  }
  lines.push("Открытые обещания — /waiting");
  return lines.join("\n");
}

export async function planRequest(db, message, text, now, render) {
  const owner = message.from.id;
  const items = everydayStore(db);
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
  const next = nextOccurrence(item.title, now, item.timezone);
  if (!next) throw new Error("Missing next occurrence");
  const text = item.title.endsWith(" digest")
    ? await digest(db, item.owner_id, now, item.timezone, item.content) : "🔔 " + item.content;
  return { next, text };
}
