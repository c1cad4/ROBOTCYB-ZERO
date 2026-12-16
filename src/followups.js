import { everydayStore, followupSenderTitle, parseReminder } from "./everyday.js";

export const followupTitle = "Ожидаю ответ";
const action = (text, callback_data) => ({ text, callback_data });
const days = "сегодня|завтра|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье";
const promise = /\b(?:will|promise)\b|(?:пришлю|отправлю|подтвержу|сообщу|скину|позвоню|дам\s+ответ)/iu;

const commitmentText = (content) => content.replace(/^.*Обещание собеседника: /u, "");

function forwardedSender(message) {
  const origin = message?.forward_origin;
  const id = origin?.sender_user?.id ?? origin?.sender_chat?.id ?? origin?.chat?.id;
  return Number.isSafeInteger(id) ? String(id) : null;
}

async function openFollowups(db, owner, byDue=false) {
  const { results } = await db.prepare(`SELECT r.id, r.content, r.due_at, a.content AS sender FROM everyday_items r
    LEFT JOIN everyday_items a ON a.owner_id = r.owner_id AND a.message_id = r.message_id
      AND a.kind = 'note' AND a.title = ?
    WHERE r.owner_id = ? AND r.kind = 'reminder' AND r.title = ?
      AND r.state IN ('saved','sent') AND r.due_at IS NOT NULL
    ORDER BY ${byDue ? "r.due_at ASC," : ""} r.created_at DESC LIMIT 25`).bind(followupSenderTitle, owner, followupTitle).all();
  return results;
}

const fields = [
  ["подтверждение заказа", /подтвержу(?:\s+[\p{L}-]+){0,3}\s+заказ(?!\p{L})/iu,
    /заказ(?:\s*№?\s*[0-9]+|\s+[\p{L}-]+){0,3}\s+(?:подтвержд[её]н|принят)(?!\p{L})|подтверждаю(?:\s+[\p{L}-]+){0,3}\s+заказ(?!\p{L})/iu],
  ["цена", /цен[ауыо]|стоимост|прайс|сколько стоит/iu, /\d[\d \u00a0]*(?:[.,]\d{1,2})?\s*(?:₽|руб(?:л[еяй])?\.?|р\.|\$)(?!\p{L})/iu],
  ["дата или время", /(?:срок|дат[ауые]|времени|время)(?!\p{L})/iu, new RegExp(`(?:^|[^\\p{L}])(?:${days})(?!\\p{L})|\\d{1,2}[.:]\\d{2}`, "iu")],
  ["количество", /количеств|сколько\s+(?:мешков|штук|килограмм)/iu, /\d+\s*(?:меш(?:ок|ка|ков)|штук[аи]?|кг)(?!\p{L})/iu],
  ["адрес", /адрес/iu, /(?:ул\.|улица|проспект|дом|шоссе)\s+\S/iu],
];
const stop = /^(?:четверг|понедел|вторник|сред|пятниц|суббот|воскрес|сегодн|завтр|пришл|отправ|подтве|сообщ|позвон|нов|прайс|цен|стоим|срок|дат|врем|адрес|количес)/iu;
function topicWords(source) {
  return new Set((source.toLowerCase().replaceAll("ё", "е").match(/[а-яa-z]{4,}/gu) ?? [])
    .filter((word) => !stop.test(word))
    .map((word) => word.slice(0, 5)));
}

export async function offerFollowupClosure(db, message, source, render) {
  const explicit = /^\/received(?:@\w+)?(?:\s+([\s\S]+))?$/iu.exec(source);
  const reply = explicit ? (explicit[1] ?? message.reply_to_message?.text ?? "").trim() : source;
  if (!explicit && !message.forward_origin) return false;
  if (!reply || reply.length > 1500) return false;
  const sender = forwardedSender(explicit ? message.reply_to_message : message);
  const topics = topicWords(reply);
  const candidates = [];
  for (const item of await openFollowups(db, message.from.id)) {
    if (sender && item.sender && sender !== item.sender) continue;
    const promise = commitmentText(item.content);
    const expected = fields.filter(([, ask]) => ask.test(promise));
    const supplied = expected.filter(([, , proof]) => proof.test(reply));
    const overlap = [...topicWords(promise)].filter((word) => topics.has(word)).length;
    const sameSender = Boolean(sender && sender === item.sender);
    if (!overlap && !(sameSender && supplied.length)) continue;
    const uncertain = /(?:пока не|не знаю|не могу|не подтверж|не принят|отмен[её]н|уточню|примерно|предварительн|возможно|ориентировочно|под вопросом)/iu.test(reply);
    const missing = expected.filter((field) => !supplied.includes(field)).map(([label]) => label);
    candidates.push({ id: item.id, promise, missing, complete: expected.length > 0 && !missing.length && !uncertain,
      score: overlap + (sameSender ? 5 : 0) });
  }
  if (!candidates.length) return false;
  candidates.sort((a, b) => b.score - a.score);
  const visible = candidates.slice(0, 4);
  const text = visible.map((item, index) => {
    const status = item.complete ? "Похоже, все ожидаемые данные есть."
      : item.missing.length ? "Пока не вижу: " + item.missing.join(", ") + "."
        : "Ответ стоит проверить, прежде чем закрывать ожидание.";
    return `${index + 1}. «${item.promise.slice(0, 260)}»
${status}`;
  }).join("\n\n");
  await render((candidates.length > 1 ? "Есть несколько похожих ожиданий. Выбери нужное." : "Похоже на ответ по открытому ожиданию.") +
    "\n\n" + text + "\n\nВходящее сообщение\n«" + reply.slice(0, 600) + "»", [
    ...visible.flatMap((item, index) => item.complete
      ? [[action(visible.length > 1 ? `Закрыть ожидание №${index + 1}` : "Закрыть ожидание", `watchclose:${item.id}`)]]
      : []),
    [action("Оставить открытым", "watchkeep")],
  ]);
  return true;
}

export function followupRequest(message, source) {
  const cmd = /^\/watch(?:@\w+)?(?:\s+([\s\S]+))?$/iu.exec(source);
  if (cmd) return (cmd[1] ?? message.reply_to_message?.text ?? "").trim();
  if (message.forward_origin && promise.test(source) && source.length <= 1_500) return source;
  return null;
}

function splitPromise(source, now, zone, named = false) {
  const clauses = source.split(/(?<=[.!?;])\s+|\n+/u);
  const commitment = clauses.find((clause) => promise.test(clause) || (named && /пришл[её]т|отправит|сообщит|подтвердит|обещал[аи]?|ответит|позвонит/iu.test(clause)));
  if (!commitment) return null;
  const task = clauses.find((clause) => /(?:^|[\s,])(?:скажи|ответь|подтверди|реши|сообщи|уточни|напиши)\s/iu.test(clause));
  const timing = new RegExp(`(?:^|[\\s,])(?:в\\s+)?(${days}|\\d{1,2}\\.\\d{1,2}\\.\\d{4})(?![\\p{L}\\d])(?:\\s+(?:в\\s+)?(\\d{1,2}[:.-]\\d{2}))?`, "iu").exec(commitment);
  const parsed = timing && parseReminder(`${timing[1]} в ${timing[2] ?? "19:00"} проверить ответ`, now, zone);
  return { commitment, task, due: parsed && parsed.due > now ? parsed.due : null };
}

export async function offerFollowup(env, message, source, now, render, name = "") {
  const owner = message.from.id;
  const items = everydayStore(env.DB);
  const zone = await items.timezone(owner);
  const plan = source.length <= 1_500 && splitPromise(source, now, zone, Boolean(name));
  if (!plan) return render("Пришли обещание с датой. Например: «В четверг пришлю новую цену на комбикорм».");
  const text = "Проверь, пришёл ли ответ. Обещание собеседника: " + (name ? "["+name+"] " : "") + plan.commitment;
  const summary = (name ? name+" · " : "") + "Ждём от собеседника: «" + plan.commitment + "»" +
    (plan.task ? "\nТебя просят: «" + plan.task + "»" : "");
  if (!plan.due) return render(summary + "\nСрок не удалось определить. Напиши /watch и добавь будущий день и время к обещанию.");
  const draft = await items.draft(owner, message.message_id, "reminder", followupTitle, text, now, plan.due, zone);
  if (draft?.title !== followupTitle || draft.state !== "draft") return render("Это обещание уже обработано. Открой /waiting.");
  const sender = forwardedSender(message) ?? forwardedSender(message.reply_to_message);
  if (sender) {
    await env.DB.prepare(`INSERT INTO everyday_items (id, owner_id, message_id, kind, title, content, state, created_at)
      VALUES (?, ?, ?, 'note', ?, ?, 'saved', ?) ON CONFLICT(owner_id, message_id, kind) DO NOTHING`)
      .bind(crypto.randomUUID(), owner, message.message_id, followupSenderTitle, sender, now).run();
  }
  return render(summary + "\nПроверка ответа — " + new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone, dateStyle: "medium", timeStyle: "short",
  }).format(plan.due), [[action("Поставить на контроль", `watchsave:${draft.id}`),
    action("Отмена", `cancelitem:${draft.id}`)]]);
}

export async function showFollowups(db, owner, now, render, lateOnly=false) {
  const pending = await openFollowups(db, owner,true);
  const filtered=lateOnly?pending.filter(item=>item.due_at<=now):pending;
  const results = filtered.slice(0,8);
  const zone = await everydayStore(db).timezone(owner);
  const clock = new Intl.DateTimeFormat("ru-RU",{timeZone:zone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
  return render(results.length ? (lateOnly?"Срок прошёл · ":"Жду ответа · ")+zone+(filtered.length>8?" · первые 8 по сроку":"")+"\n" + results.map((item, index) =>
    `${index + 1}. ${item.due_at<=now?"Срок прошёл · ":""}${clock.format(item.due_at)} · ${item.content.replace(/^.*Обещание собеседника: /u, "").slice(0, 360)}`).join("\n")
    : lateOnly?"Просроченных ожиданий нет.": "Пока нет обещаний на контроле. Перешли сообщение с обещанием и сроком.",
  results.map((item, index) => [
    action(`Ответ получен №${index + 1}`, `watchclose:${item.id}`),
    ...(item.due_at <= now ? [action(`Составить сообщение №${index + 1}`, `watchdraft:${item.id}`)] : []),
  ]));
}

export async function draftFollowupMessage(db, owner, id, now, render) {
  const item = await db.prepare(`SELECT content FROM everyday_items WHERE owner_id = ? AND id = ?
    AND kind = 'reminder' AND title = ? AND state IN ('saved','sent') AND due_at <= ?`)
    .bind(owner, id, followupTitle, now).first();
  if (!item) return render("Черновик доступен после срока, пока ожидание открыто. Список — /waiting.");

  const promise = commitmentText(item.content);
  const requested = [
    [/цен[ауыо]|стоимост|прайс/iu, "актуальную цену"],
    [/(?:дат[ауые]|срок|время)\s+(?:доставки|поставки|отгрузки)/iu, "срок доставки"],
    [/количеств/iu, "доступное количество"],
    [/адрес/iu, "адрес"],
  ].filter(([pattern]) => pattern.test(promise)).map(([, phrase]) => phrase);
  const detail = requested.length
    ? "Подскажите, пожалуйста, " + new Intl.ListFormat("ru", { type: "conjunction" }).format(requested) + "."
    : "Подскажите, пожалуйста, когда сможете вернуться с ответом?";
  return render("Черновик для поставщика\n\nДобрый день! Возвращаюсь к нашей договорённости. " + detail,
    [[action("Ответ получен", `watchclose:${id}`), action("Оставить открытым", "watchkeep")]]);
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
