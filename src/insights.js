import { managerHints } from "./manager.js";
import { parsePurchase, purchaseTitle } from "./everyday.js";
import { followupTitle } from "./followups.js";
import { personalityStore } from "./personality.js";

const day = 86400000;
const money = n => (n / 100).toLocaleString("ru-RU") + " ₽";
const key = s => s.trim().toLowerCase().replace(/\s+/gu," ");

function spending(rows, now) {
  const sums = [0,0], groups = new Map(), lines = [];
  if (rows.length > 500) return ["Много записей. Для точных сумм запроси «Отчёт за неделю»."];
  for (const row of rows) {
    const age = now - row.created_at;
    let value;
    if (row.title === purchaseTitle) {
      const p = parsePurchase(row.content);
      value = p?.total;
      if (p) {
        const name = key(p.item);
        const dates = groups.get(name) ?? [];
        if (dates.length < 3 && (!dates.length || dates.at(-1) - row.created_at >= day)) dates.push(row.created_at);
        groups.set(name, dates);
      }
    } else {
      let entry;
      try { entry = JSON.parse(row.content); } catch { entry = null; }
      if (entry && entry.type !== "расход") continue;
      value = entry?.value;
    }
    if (age >= 14 * day) continue;
    if (!Number.isSafeInteger(value) || value <= 0) return ["Есть неясная сумма. Проверь расходы в /business."];
    sums[age < 7 * day ? 0 : 1] += value;
  }
  const [recent, previous] = sums;
  if (recent || previous) {
    lines.push("Расходы за 7 дней — " + money(recent) + (previous ?
      ", за предыдущие — " + money(previous) + (recent === previous ? ". Без изменений." :
      ". " + (recent > previous ? "Больше" : "Меньше") + " на " + money(Math.abs(recent-previous)) + ".") :
      ". За предыдущие 7 дней записей нет."));
  }
  for (const [name, dates] of groups) {
    if (dates.length !== 3) continue;
    const [a,b,c] = dates;
    const gap = Math.round((a-c)/(2*day));
    if (gap < 2 || Math.abs((a-b)-(b-c)) > day || now-a < (gap-1)*day || now-a > (gap+2)*day) continue;
    lines.push("Три покупки «" + name.slice(0,55) + "» с интервалом около " + gap + " дн. Проверь остаток перед заказом.");
    break;
  }
  return lines;
}

export async function insights(db, owner, now, scope = "all") {
  const [cases, waiting, notes] = await db.batch([
    db.prepare(`SELECT title,saved_at FROM cases WHERE owner_id=? AND state='saved'
      AND saved_at<=? ORDER BY saved_at DESC LIMIT 1`).bind(owner,now-7*day),
    db.prepare(`SELECT count(*) AS n FROM everyday_items WHERE owner_id=? AND kind='reminder'
      AND title=? AND state IN ('saved','sent') AND due_at<=?`).bind(owner,followupTitle,now),
    db.prepare(`SELECT title,content,created_at FROM everyday_items WHERE owner_id=? AND kind='note'
      AND state='saved' AND title IN (?,?) AND created_at BETWEEN ? AND ?
      ORDER BY created_at DESC LIMIT 501`).bind(owner,purchaseTitle,"Учёт RobotCYB",now-60*day,now),
  ]);
  const lines = [];
  const n = waiting.results[0].n;
  if (n) lines.push("Обещания с истёкшим сроком — " + n + ". Подготовить сообщение можно в /waiting.");
  const item = cases.results[0];
  if (item) lines.push("Всё ещё актуально? «" + item.title.slice(0,70) + "» сохранено " +
    Math.floor((now-item.saved_at)/day) + " дн. назад. Проверь /cases.");
  if (scope === "tasks") return lines;
  const costs = spending(notes.results,now);
  return scope === "costs" ? costs : lines.concat(await managerHints(db,owner),costs);
}

export async function insightRequest(db, owner, text, now, render) {
  const match = /^(?:(включи|выключи) подсказки|\/insights|что я упускаю|что я забыл|на что обратить внимание|как изменились расходы)[?!.]*$/iu.exec(text);
  if (!match) return false;
  const store = personalityStore(db);
  if (match[1]) {
    const enabled = match[1].toLowerCase() === "включи";
    await store.set(owner,"briefHints",enabled,now);
    return render(enabled ? "Добавлю подсказки в сводки, когда память активна. Расписание — /brief." :
      "Подсказки в сводках отключены. Разовая проверка — /insights.");
  }
  const profile = await store.read(owner);
  if (profile.memoryPaused) return render("Память на паузе. Настройки — /profile.");
  const scope = /^как изменились/iu.test(text) ? "costs" : /^что я забыл/iu.test(text) ? "tasks" : "all";
  const lines = await insights(db,owner,now,scope);
  return render(["На что обратить внимание", ...(lines.length ? lines : ["Пока нет подходящих записей."]),
    profile.briefHints ? "Для отключения напиши «Выключи подсказки»." :
      "Хочешь видеть это в сводках? Напиши «Включи подсказки»."].join("\n\n"));
}
