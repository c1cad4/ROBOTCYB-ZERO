import { everydayStore, parseReminder } from "./everyday.js";

export const followupTitle = "Ожидаю ответ";
const action = (text, callback_data) => ({ text, callback_data });
const days = "сегодня|завтра|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье";
const promise = /\b(?:will|promise)\b|(?:пришлю|отправлю|подтвержу|сообщу|скину|позвоню|дам\s+ответ)/iu;

export function followupRequest(message, source) {
  const cmd = /^\/watch(?:@\w+)?(?:\s+([\s\S]+))?$/iu.exec(source);
  if (cmd) return (cmd[1] ?? message.reply_to_message?.text ?? "").trim();
  if (message.forward_origin && promise.test(source) && source.length <= 1_500) return source;
  return null;
}

function splitPromise(source, now, zone) {
  const clauses = source.split(/(?<=[.!?;])\s+|\n+/u);
  const commitment = clauses.find((clause) => promise.test(clause));
  if (!commitment) return null;
  const task = clauses.find((clause) => /(?:^|[\s,])(?:скажи|ответь|подтверди|реши|сообщи|уточни|напиши)\s/iu.test(clause));
  const timing = new RegExp(`(?:^|[\\s,])(?:в\\s+)?(${days}|\\d{1,2}\\.\\d{1,2}\\.\\d{4})(?![\\p{L}\\d])(?:\\s+(?:в\\s+)?(\\d{1,2}[:.-]\\d{2}))?`, "iu").exec(commitment);
  const parsed = timing && parseReminder(`${timing[1]} в ${timing[2] ?? "19:00"} проверить ответ`, now, zone);
  return { commitment, task, due: parsed && parsed.due > now ? parsed.due : null };
}

export async function offerFollowup(env, message, source, now, render) {
  const owner = message.from.id;
  const items = everydayStore(env.DB);
  const zone = await items.timezone(owner);
  const plan = source.length <= 1_500 && splitPromise(source, now, zone);
  if (!plan) return render("Пришли обещание с датой. Например: «В четверг пришлю новую цену на комбикорм».");
  const text = "Проверь, пришёл ли ответ. Обещание собеседника: " + plan.commitment;
  const summary = "Ждём от собеседника: «" + plan.commitment + "»" +
    (plan.task ? "\nТебя просят: «" + plan.task + "»" : "");
  if (!plan.due) return render(summary + "\nСрок не удалось определить. Напиши /watch и добавь будущий день и время к обещанию.");
  const draft = await items.draft(owner, message.message_id, "reminder", followupTitle, text, now, plan.due, zone);
  if (draft?.title !== followupTitle || draft.state !== "draft") return render("Это обещание уже обработано. Открой /waiting.");
  return render(summary + "\nПроверка ответа — " + new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone, dateStyle: "medium", timeStyle: "short",
  }).format(plan.due), [[action("Поставить на контроль", `watchsave:${draft.id}`),
    action("Отмена", `cancelitem:${draft.id}`)]]);
}

export async function showFollowups(db, owner, render) {
  const { results } = await db.prepare(`SELECT id, content FROM everyday_items WHERE owner_id = ?
    AND kind = 'reminder' AND title = ? AND state IN ('saved','sent') AND due_at IS NOT NULL
    ORDER BY created_at DESC LIMIT 8`).bind(owner, followupTitle).all();
  return render(results.length ? "Жду ответа\n" + results.map((item, index) =>
    `${index + 1}. ${item.content.replace(/^.*Обещание собеседника: /u, "").slice(0, 360)}`).join("\n")
    : "Пока нет обещаний на контроле. Перешли сообщение с обещанием и сроком.",
  results.map((item, index) => [action(`Ответ получен №${index + 1}`, `watchclose:${item.id}`)]));
}

export async function followupAction(db, owner, id, operation, now, render) {
  const scope = "owner_id = ? AND id = ? AND kind = 'reminder' AND title = ?";
  const { meta } = await (operation === "save"
    ? db.prepare(`UPDATE everyday_items SET state = 'saved' WHERE ${scope} AND state = 'draft' AND due_at > ?`)
      .bind(owner, id, followupTitle, now)
    : db.prepare(`UPDATE everyday_items SET state = 'sent', due_at = NULL, repeats_left = 0, lease_until = NULL
        WHERE ${scope} AND state IN ('saved','sent') AND due_at IS NOT NULL`).bind(owner, id, followupTitle)).run();
  if (!meta.changes) return render("Это обещание уже обработано или срок истёк. Открой /waiting.");
  console.info("robotcyb_event", { event: operation === "save" ? "followup_created" : "followup_closed" });
  return render(operation === "save" ? "✓ Поставил на контроль. Посмотреть обещания — /waiting." : "✓ Ответ получен. Закрыл ожидание.");
}
