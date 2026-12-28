import { hivePreview } from "./hives.js";
import { orderPreview } from "./orders.js";
import { personalityStore, profileTitle } from "../personality.js";
import { demoRun, exercise, evidenceText, introduction, missionText } from "./demo.js";

// Each button names its starting position. A stale click cannot advance it
// twice. For a one-shot command remember its message ID in the same write.
const button = (text, op) => ({ text, callback_data: "mission:" + op });
const home = [[button("К миссии", "home")]];
const manual = "Симуляция · 1 400 ₽ на корм\nЛимит затрат 200 ₽, один отчёт стоит 50 ₽.\n\n" +
  "Роли в тесте выполняет код. SCOUT выбирает заказ, RobotCYB считает яйца за неделю, BOB сверяет записи по дням.\n\n" +
  "Сохраняются этап и номер команды запуска. Реальных заказов, рассылок и переводов нет.";

async function advance(db, owner, before, after, now, trigger) {
  const progress = JSON.stringify({ feedDemo: { exercise, steps: after, trigger } });
  // A later step must not recreate a deleted account. Merge only our own
  // field so unrelated preferences survive a simultaneous profile change.
  const change = await db.prepare(`INSERT INTO everyday_items
      (id,owner_id,message_id,kind,title,content,state,created_at)
    SELECT ?,?,0,'note',?,?,'saved',? WHERE ?=0 OR EXISTS (
      SELECT 1 FROM everyday_items WHERE owner_id=? AND message_id=0 AND kind='note')
    ON CONFLICT(owner_id,message_id,kind) DO UPDATE
      SET content=json_patch(everyday_items.content,excluded.content)
      WHERE everyday_items.title=excluded.title AND everyday_items.state='saved'
        AND COALESCE(json_extract(everyday_items.content,'$.memoryPaused'),0)=0
        AND ((?=0 AND json_type(everyday_items.content,'$.feedDemo') IS NULL) OR
          (json_extract(everyday_items.content,'$.feedDemo.exercise')=? AND
           json_extract(everyday_items.content,'$.feedDemo.steps')=?))`)
    .bind(crypto.randomUUID(), owner, profileTitle, progress, now, before, owner,
      before, exercise, before).run();
  return change.meta.changes === 1;
}

async function view(db, owner, op, now, trigger) {
  const profile = await personalityStore(db).read(owner);
  if (profile.memoryPaused) return ["Память на паузе. Миссия не запущена."];
  if (op === "orders" || op.startsWith("orders:")) {
    const mode = op.split(":")[1];
    const options = [
      [button("После подтверждённой выдачи", "orders:history")],
      [button("Север отозвал согласие", "orders:withdraw")],
      [button("Исходные заявки", "orders")],
    ];
    return [orderPreview(mode), [...options.filter(([b]) => b.callback_data !== "mission:" + op), ...home]];
  }
  if (op === "hives" || op.startsWith("hives:")) {
    const [, first, reset] = op.split(":");
    const rows = first
      ? (reset ? [] : [[button("Отменить бронь и проверить повтор", "hives:" + first + ":cancel")]])
      : [[button("Сначала А", "hives:a"), button("Сначала Б", "hives:b")]];
    if (first) rows.push([button("Изменить порядок", "hives")]);
    return [hivePreview(first, reset === "cancel"), [...rows, ...home]];
  }
  const last = profile.feedDemo;
  if (last !== undefined && (last?.exercise !== exercise || !Number.isInteger(last.steps) ||
      last.steps < 1 || last.steps > demoRun().jobs.length)) {
    return ["Версия упражнения изменилась. Сохранённый результат не изменён."];
  }
  const steps = last?.steps ?? 0;
  if (trigger && last?.trigger === trigger) return null;
  if (op === "intro") return [introduction(demoRun(steps)), home];
  if (op === "proof") return [steps ? evidenceText(demoRun(steps)) : manual, home];
  const runAll = op === "run" || op === "run:" + steps;
  const one = op === "step:" + steps;
  let run = demoRun(steps);
  if ((runAll || one) && run.state === "ready") {
    run = demoRun(one ? steps + 1 : undefined);
    if (!await advance(db, owner, steps, run.jobs.length, now, trigger)) {
      if (trigger && (await personalityStore(db).read(owner)).feedDemo?.trigger === trigger) return null;
      return ["Состояние изменилось. Открой /mission для проверки."];
    }
  }
  const rows = [];
  if (run.state === "ready") rows.push([button("До цели", "run:" + run.jobs.length),
    button("Один заказ", "step:" + run.jobs.length)]);
  rows.push([button("Черновик для агента", "intro")]);
  if (run.jobs.length) rows.at(-1).push(button("Сверить сбор", "proof"));
  rows.push([button("Заказы фермы", "orders")], [button("Две заявки на ульи", "hives")]);
  return [run.jobs.length ? missionText(run) : manual, rows];
}

// Caller checks private chat ownership and the explicit pilot list. No use of
// the broad public-access switch, group directory, model, or agent credentials.
export async function missionUpdate(update, env, api, now) {
  const query = update.callback_query;
  const message = query ? query.message : update.message;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const cmd = /^\/mission(?:@robotcyb_bot)?(?:\s+(run|hives|orders))?$/iu.exec(text);
  const shortcut = /^заработай на (?:следующий мешок корма|корм)[.!]?$/iu.test(text);
  if (query) {
    if (typeof query.data !== "string" || !query.data.startsWith("mission:")) return false;
  } else if (!cmd && !shortcut) return false;
  if (query) await api("answerCallbackQuery", { callback_query_id: query.id });
  const owner = (query ?? message).from;
  if (owner.is_bot !== false || owner.id <= 0 || !Number.isSafeInteger(message.message_id) ||
      message.message_id <= 0 || message.forward_origin || message.forward_date ||
      message.sender_chat || message.via_bot || (!query && message.reply_to_message)) return true;
  const op = query ? query.data.slice(8) : shortcut ? "run" : cmd[1]?.toLowerCase() ?? "home";
  if (query && !/^(?:home|intro|proof|orders(?::(?:history|withdraw))?|hives(?::[ab](?::cancel)?)?|(?:run|step):\d{1,2})$/u.test(op)) return true;
  const trigger = !query && op === "run" ? message.message_id : undefined;
  const result = await view(env.DB, owner.id, op, now, trigger)
    .catch(() => ["Симуляция временно недоступна. Проверь сохранённый этап через /mission."]);
  if (!result) return true;
  const [body, rows = []] = result;
  await api(query ? "editMessageText" : "sendMessage", {
    chat_id: owner.id, ...(query ? { message_id: message.message_id } : { protect_content: true }),
    text: body, reply_markup: { inline_keyboard: rows },
  });
  return true;
}
