import { profileTitle, personalityStore } from "./personality.js";
import { everydayStore, parseReminder, userTimezone } from "./everyday.js";

const fields = [
  ["name", /^меня зовут ([а-яёa-z-]{2,35})[.!]?$/iu],
  ["project", /^мой проект\s*[:—-]\s*(.+)$/iu],
  ["goal", /^моя цель\s*[:—-]\s*(.+)$/iu],
  ["preference", /^я предпочитаю (.+)$/iu],
  ["habit", /^моя привычка\s*[:—-]\s*(.+)$/iu],
  ["work", /^я работаю (.+)$/iu],
  ["idea", /^моя идея\s*[:—-]\s*(.+)$/iu],
];

export async function rememberStatement(db, owner, text, profile, now=Date.now()) {
  if (!profile.autoMemory || profile.memoryPaused || text.length > 200 ||
      /[?@]|https?:|парол|секрет|токен|\d{6}/iu.test(text)) return null;
  for (const [key, pattern] of fields) {
    const value = pattern.exec(text)?.[1]?.trim();
    if (!value || profile.personal?.[key]) continue;
    const result = await db.prepare(`UPDATE everyday_items SET content = json_patch(content, ?)
      WHERE owner_id = ? AND title = ? AND kind = 'note' AND message_id = 0
      AND json_extract(content,'$.autoMemory') = 1 AND coalesce(json_extract(content,'$.memoryPaused'),0) = 0
      AND json_extract(content, ?) IS NULL`).bind(JSON.stringify({ personal: { [key]: value }, factInfo:{[key]:{at:now,auto:true}} }),
        owner, profileTitle, "$.personal." + key).run();
    if (result.meta.changes) return { ...profile.personal, [key]: value };
  }
  return null;
}

function nextCheck(now, zone, settings) {
  const { hour, quietStart, quietEnd, days } = settings;
  const quiet = quietStart < quietEnd ? hour >= quietStart && hour < quietEnd
    : hour >= quietStart || hour < quietEnd;
  const time = String(quiet ? quietEnd : hour).padStart(2, "0") + ":00 дело";
  const first = parseReminder(time, now, zone)?.due;
  if (!first) return now + 86400000;
  if (days === 1) return first;
  return parseReminder(time, first + 5.5 * 86400000, zone)?.due ?? first + 7 * 86400000;
}

export async function configureCheck(db, owner, command, render, now) {
  const store = personalityStore(db);
  if (command === "off") {
    await store.set(owner, "initiative", null, now);
    return render("Вопросы о прогрессе отключены. Настройки — /profile.");
  }
  const zone = await everydayStore(db).timezone(owner);
  const old = (await store.read(owner)).initiative;
  const settings = { hour: 18, quietStart: 22, quietEnd: 9, ...old };
  if (typeof command === "string") settings.days = command === "daily" ? 1 : 7;
  else {
    if (!old) return render("Сначала выбери частоту вопросов в /profile.");
    Object.assign(settings, command);
  }
  if ([settings.hour, settings.quietStart, settings.quietEnd].some(n => n > 23) ||
      settings.quietStart === settings.quietEnd) return render("Выбери разные часы начала и конца от 0 до 23.");
  settings.next = nextCheck(now, zone, { ...settings, days: 1 });
  await store.set(owner, "initiative", settings, now);
  return render("Вопросы о прогрессе " + (settings.days === 1 ? "каждый день" : "раз в неделю") +
    " · " + zone + ". Ближайшая проверка " + new Date(settings.next).toLocaleString("ru-RU", {timeZone: zone}) +
    ". Только при наличии цели, проекта или идеи. Настройки — /profile.",
    [[{ text: "Отключить", callback_data: "initiative:off" }]]);
}

export async function deliverChecks(db, now, api, access) {
  const rows = await db.prepare(`SELECT e.owner_id, e.content, coalesce(r.timezone, ?) AS zone
    FROM everyday_items e LEFT JOIN reminder_settings r ON r.owner_id = e.owner_id
    WHERE e.message_id = 0 AND e.kind = 'note' AND e.title = ?
    AND json_extract(e.content,'$.initiative.next') <= ?
    ORDER BY json_extract(e.content,'$.initiative.next') LIMIT 12`).bind(userTimezone, profileTitle, now).all();
  for (const row of rows.results) {
    const profile = JSON.parse(row.content);
    const settings = profile.initiative;
    const next = nextCheck(now, row.zone, settings);
    const claimed = await db.prepare(`UPDATE everyday_items SET content = json_set(content,'$.initiative.next',?)
      WHERE owner_id = ? AND kind = 'note' AND title = ? AND message_id = 0 AND content = ?`)
      .bind(next, row.owner_id, profileTitle, row.content).run();
    if (!claimed.meta.changes || profile.memoryPaused || !access.includes(String(row.owner_id))) continue;
    const expected = nextCheck(now - 3600000, row.zone, { ...settings, days: 1 });
    if (expected > now) continue;
    const personal = profile.personal ?? {};
    const topics = [personal.goal, personal.project, personal.idea].filter(Boolean);
    if (!topics.length) continue;
    const topic = topics[Math.floor(now / (settings.days * 86400000)) % topics.length];
    try {
      await api("sendMessage", { chat_id: row.owner_id, text: "Как продвигается «" + topic +
        "»? Что получилось и что пока мешает?" + (topic === personal.goal && personal.progress ?
        "\nВ прошлый раз — " + personal.progress : ""),
        reply_markup: { inline_keyboard: [[{ text: "Отключить вопросы", callback_data: "initiative:off" }]] } });
    } catch {
      console.warn("initiative_delivery_failed");
    }
  }
}

export function changedStatement(text,profile) {
  if(!profile.autoMemory || profile.memoryPaused || text.length>200 || /[?@]|https?:|парол|секрет|токен|\d{6}/iu.test(text)) return null;
  for(const [key,pattern] of fields) {
    const value=pattern.exec(text)?.[1]?.trim(), previous=profile.personal?.[key];
    if(previous && value && value.toLowerCase()!==previous.toLowerCase()) return {key,value};
  }
  return null;
}
