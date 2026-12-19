import { concepts } from "./concepts.js";
import { bounded } from "./deadline.js";
import { profileTitle, weeklyTitle } from "./personality.js";
import { momentTitle } from "./moments.js";
const dayMs = 86_400_000;
export const oracleTitle = "Око Вероятности";
export const followupSenderTitle = "Отправитель обещания";
export const userTimezone = "Asia/Vladivostok";
const weekdays = ["воскресенье", "понедельник", "вторник", "среду", "четверг", "пятницу", "субботу"];
const relativeDate = "сегодня|завтра|" + weekdays.join("|");
const clockPattern = "(?:в\\s+)?(\\d{1,2})(?:\\s*[:.−—–-]\\s*|\\s+)(\\d{2})";
const datePattern = "(?:(\\d{2})\\.(\\d{2})\\.(\\d{4})|(?:в\\s+)?(" + relativeDate + "))";
const prefix = new RegExp("^(?:" + datePattern + "\\s*,?\\s+)?" + clockPattern + "(?:\\s*[,;]\\s*|\\s+)(.+)$", "isu");
const suffix = new RegExp("^(.+?)\\s+(?:" + datePattern + "\\s+)?" + clockPattern + "[.!?]?$", "isu");

export function normalizeTimezone(input) {
  const aliases = { "владивосток": "Asia/Vladivostok", "пластун": "Asia/Vladivostok",
    "москва": "Europe/Moscow", "амстердам": "Europe/Amsterdam" };
  const zone = aliases[input.toLowerCase()] ?? input;
  if (!/^[a-z_]+(?:\/[a-z_+-]+)+$/iu.test(zone)) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function localWallClock(time, zone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(time);
  const v = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
}

export function toInstant(wall, zone) {
  let guess = wall;
  for (let i = 0; i < 4; i += 1) {
    const difference = wall - localWallClock(guess, zone);
    if (!difference) return guess;
    guess += difference;
  }
  return null; // Nonexistent local time during a daylight-saving transition.
}

export function parseReminder(input, now, zone = userTimezone) {
  const delay = "через\\s+(?:(\\d{1,3})\\s+(минут[уы]?|час(?:а|ов)?)|(полчаса|час))";
  const leadingDelay = new RegExp("^" + delay + "[\\s,:]+(.+)$", "isu").exec(input);
  const trailingDelay = leadingDelay ? null : new RegExp("^(.+?)\\s+" + delay + "[.!?]*$", "isu").exec(input);
  if (leadingDelay || trailingDelay) {
    const [count, unit, short, task] = leadingDelay ? leadingDelay.slice(1)
      : [...trailingDelay.slice(2), trailingDelay[1]];
    const minutes = short ? (short.toLowerCase() === "час" ? 60 : 30)
      : Number(count) * (/^час/iu.test(unit) ? 60 : 1);
    return minutes > 0 ? { due: Math.ceil(now / 60_000) * 60_000 + minutes * 60_000, task: task.trim() } : null;
  }
  const first = prefix.exec(input);
  const last = first ? null : suffix.exec(input);
  if (!first && !last) return null;
  const [day, month, year, relative, hours, minutes, task] = first
    ? first.slice(1) : [...last.slice(2), last[1]];
  const hour = Number(hours);
  const minute = Number(minutes);
  if (hour > 23 || minute > 59) return null;

  const local = new Date(localWallClock(now, zone));
  let midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const clock = (hour * 60 + minute) * 60_000;
  const word = relative?.toLowerCase();
  if (day) {
    midnight = Date.UTC(Number(year), Number(month) - 1, Number(day));
    const date = new Date(midnight);
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 ||
        date.getUTCDate() !== Number(day)) return null;
  } else if (word === "завтра") midnight += dayMs;
  else if (word && word !== "сегодня") {
    midnight += ((weekdays.indexOf(word) - local.getUTCDay() + 7) % 7) * dayMs;
    const candidate = toInstant(midnight + clock, zone);
    if (candidate !== null && candidate <= now) midnight += 7 * dayMs;
  } else if (!word) {
    const candidate = toInstant(midnight + clock, zone);
    if (candidate !== null && candidate <= now) midnight += dayMs;
  }
  const due = toInstant(midnight + clock, zone);
  return due === null ? null : { due, task: task.trim() };
}

export function reminderDayEnd(now, zone) {
  const local = localWallClock(now, zone);
  return toInstant(Math.floor(local / dayMs) * dayMs + dayMs, zone);
}

export function matchReminders(rows, input) {
  const normalize = (text) => text.toLowerCase().replace(/ё/gu, "е").match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = normalize(input);
  if (!words.length) return [];
  const exact = rows.filter((row) => normalize(row.content).join(" ") === words.join(" "));
  if (exact.length) return exact;
  return rows.filter((row) => {
    const title = normalize(row.content).map(searchWord);
    return words.every((word) => title.includes(searchWord(word)));
  });
}

export const purchaseTitle = "Покупка";
const purchaseStart = /^(?:купил[аи]?|взял[аи]?|закупил[аи]?|купили)\s+(.+)$/iu;
const purchaseEnd = /[\s,.!]+(?:запиши(?:\s+покупку)?|сохрани)[.!]*$/iu;
const amountPattern = "(\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3})+|\\d+)(?:[,.](\\d{1,2}))?";
const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2 });
const spokenQuantity = { один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10 };
const months = ["январ", "феврал", "март", "апрел", "ма", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"];

export function purchaseInput(source) {
  const match = purchaseStart.exec(source.replace(purchaseEnd, "").replace(/^запиши\s+покупку[\s:]+/iu, "").trim());
  return match && (purchaseEnd.test(source) || /^запиши\s+покупку[\s:]/iu.test(source)) ? match[1] : null;
}

export function parsePurchase(input) {
  const parts = new RegExp("^(.+?)\\s+(по|за|всего)\\s+" + amountPattern
    + "(?:\\s*(?:₽|руб(?:\\.|л(?:ь|я|ей))?))?(?:\\s+за\\s+(?:вс[её]|оба|обе))?(?:[,\\s]+у\\s+(.+?))?[.!]?$", "iu").exec(input);
  if (!parts) return null;
  const [, item, mode, rub, kop, supplier] = parts;
  if (mode.toLowerCase() === "по" && /по\s+.+?\s+за\s+(?:вс[её]|оба|обе)(?=[,.\s]|$)/iu.test(input)) return null;
  const amount = Number(rub.replace(/\s/gu, "")) * 100 + Number((kop ?? "").padEnd(2, "0"));
  const [first, ...rest] = item.toLowerCase().split(/\s+/u);
  const kg = /^(\d+(?:[,.]\d+)?)\s+кг(?:\s|$)/iu.exec(item);
  const quantity = kg ? Number(kg[1].replace(",", ".")) : spokenQuantity[first] ?? (/^\d+$/u.test(first) && rest.length ? Number(first) : 1);
  if (mode.toLowerCase() === "по" && !kg && spokenQuantity[first] === undefined && !/^\d+$/u.test(first)) return null;
  const total = mode.toLowerCase() === "по" ? Math.round(quantity * amount) : amount;
  if (!Number.isSafeInteger(total) || total <= 0 || total > 100_000_000_000 || quantity <= 0) return null;
  return { item, supplier, total, unitPrice: mode.toLowerCase() === "по" ? amount : kg ? Math.round(total / quantity) : null, kg: Boolean(kg) };
}

export function purchaseSummary(purchase) {
  return purchase.item + " — " + rubles.format(purchase.total / 100)
    + (purchase.unitPrice === null ? "" : " (" + rubles.format(purchase.unitPrice / 100) + (purchase.kg ? "/кг" : " за единицу") + ")")
    + (purchase.supplier ? " · у " + purchase.supplier : "");
}

export function purchaseQuery(source, now, zone) {
  const spend = /^сколько\s+(?:(?:я|мы)\s+)?(?:потратил[аи]?|ушло)\s+на\s+(.+?)[?!.]*$/iu.exec(source);
  const latest = /^(?:поч[её]м|сколько стоил[аои]?)\s+(?:(?:я|мы)\s+)?(?:в последний раз\s+)?(?:брал[аи]?\s+|покупал[аи]?\s+|купил[аи]?\s+)?(.+?)[?!.]*$/iu.exec(source);
  if (!spend && !latest) return null;
  const query = (spend ?? latest)[1].replace(/\s+в последний раз$/iu, "");
  const period = /\s+(?:в этом месяце|за этот месяц|за\s+([а-яё]+)(?:\s+(\d{4}))?)$/iu.exec(query);
  if (!spend || !period) return { item: query, latest: !spend };
  const local = new Date(localWallClock(now, zone));
  const month = period[1] ? months.findIndex((prefix) => period[1].toLowerCase().startsWith(prefix)) : local.getUTCMonth();
  if (month < 0) return { item: query, latest: false };
  const year = period[2] ? Number(period[2]) : local.getUTCFullYear() - Number(month > local.getUTCMonth());
  return {
    item: query.slice(0, period.index), latest: false,
    from: toInstant(Date.UTC(year, month, 1), zone),
    until: toInstant(Date.UTC(year, month + 1, 1), zone),
    period: new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(year, month, 1)),
  };
}

export function matchPurchase(purchase, input) {
  const words = (value) => (value.toLowerCase().replace(/ё/gu, "е").match(/[а-я]+|[a-z]+/gu) ?? [])
    .map((word) => word.length > 3 ? word.replace(/(?:ами|ями|ого|его|ому|ему|ыми|ими|ый|ий|ым|им|ом|ем|ой|ей|[аыиеуяю])$/u, "") : word);
  const name = words(purchase.item);
  const query = words(input);
  return query.length > 0 && query.every((word) => name.some((part) => part.endsWith(word)));
}

export function purchaseTotal(rows) {
  return rubles.format(rows.reduce((total, row) => total + row.purchase.total, 0) / 100);
}

export function noteText(message) {
  const beginning = /^(?:(?:запиши|сохрани|создай|добавь)\s+(?:заметку|в заметки)|заметка(?=:)|запомни|\/remember(?:@\w+)?)[\s:]+(.+)$/isu.exec(message);
  if (beginning) return beginning[1].trim();
  const ending = /^(.+?)[.!?,;:\n]+\s*запомни(?:\s+(?:это|цену|покупку))?[.!]?$/isu.exec(message);
  return ending?.[1].trim() ?? "";
}

export function pricePerKg(text) {
  const weights = [...text.matchAll(/(?:^|\s)(\d+(?:[.,]\d{1,2})?)\s*кг(?=[\s,.!?:;]|$)/giu)];
  const costs = [...text.matchAll(/(?:^|\s)(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:([.,]\d{1,2}))?\s*(?:₽|руб(?:лей|ля|ль|\.)?|р\.)(?=[\s,.!?:;]|$)/giu)];
  if (weights.length !== 1 || costs.length !== 1 || /(?:за|на|в)\s*(?:1\s*)?кг|₽\s*\/\s*кг/iu.test(text)) return null;
  const weight = Number(weights[0][1].replace(",", "."));
  const cost = Number((costs[0][1].replace(/\s/gu, "") + (costs[0][2] ?? "")).replace(",", "."));
  if (!(weight > 0) || !(cost > 0) || !Number.isFinite(cost / weight) || cost > 1e9) return null;
  const format = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
  return `${format.format(cost / weight)} ₽/кг (${format.format(cost)} ₽ за ${format.format(weight)} кг)`;
}

function searchWord(word) {
  return /^[а-яё]{6,}$/u.test(word) ? word.replace(/(?:ами|ями|ому|ему|ою|ой|ая|ую|[аяуыоеие])$/u, "") : word;
}

export function reminderCalendar(reminder, now) {
  const stamp = (time) => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const title = reminder.content.replace(/\\/g, "\\\\").replace(/[\r\n]+/g, " ").replace(/[,;]/g, "\\$&");
  const encoder = new TextEncoder();
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//RobotCYB//Reminders//RU",
    "BEGIN:VEVENT", "UID:" + reminder.id + "@robotcyb.ai", "DTSTAMP:" + stamp(now),
    "DTSTART:" + stamp(reminder.due_at), "SUMMARY:" + title,
    "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:PT0S", "DESCRIPTION:" + title,
    "END:VALARM", "END:VEVENT", "END:VCALENDAR",
  ].map((line) => {
    let folded = "";
    let bytes = 0;
    for (const char of line) {
      const length = encoder.encode(char).length;
      if (bytes + length > 75) {
        folded += "\r\n ";
        bytes = 1;
      }
      folded += char;
      bytes += length;
    }
    return folded;
  });
  return new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar" });
}

// A far-future lease holds unresolved sends even if the previous Worker is restored.
// Ordinary positive leases store Telegram's explicit retry time; no migration is needed.
export const reminderUnknown=4_000_000_000_000_000;
const reminderInFlight=now=>reminderUnknown+now+5*60_000;
export function everydayStore(db) {
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  return {
    async timezone(owner) {
      return (await q("SELECT timezone FROM reminder_settings WHERE owner_id = ?", owner).first())?.timezone ?? userTimezone;
    },
    setTimezone(owner, zone) {
      return db.batch([
        q(`INSERT INTO reminder_settings (owner_id, timezone) VALUES (?, ?)
          ON CONFLICT(owner_id) DO UPDATE SET timezone = excluded.timezone`, owner, zone),
        q(`UPDATE everyday_items SET due_at = NULL WHERE owner_id = ? AND kind = 'note'
          AND title = ? AND message_id = 0 AND lease_until IS NULL`, owner, profileTitle),
      ]);
    },
    async draft(owner, message, kind, title, content, now, due = null, zone = null) {
      await q(`INSERT INTO everyday_items
        (id, owner_id, message_id, kind, title, content, state, created_at, due_at, timezone)
        VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?) ON CONFLICT(owner_id, message_id, kind) DO NOTHING`,
        crypto.randomUUID(), owner, message, kind, title, content, now, due, zone).run();
      return q("SELECT * FROM everyday_items WHERE owner_id = ? AND message_id = ? AND kind = ?", owner, message, kind).first();
    },
    async save(owner, id, now, repeats = 0) {
      await q(`UPDATE everyday_items SET state = 'saved', repeats_left = CASE WHEN kind = 'reminder' THEN ? ELSE 0 END WHERE owner_id = ? AND id = ?
        AND state = 'draft' AND (due_at IS NULL OR due_at > ?)`, repeats, owner, id, now).run();
      return q("SELECT * FROM everyday_items WHERE owner_id = ? AND id = ? AND state IN ('saved','sent')", owner, id).first();
    },
    cancel(owner, id) {
      return q("DELETE FROM everyday_items WHERE owner_id = ? AND id = ? AND state = 'draft'", owner, id).run();
    },
    async purchases(owner, from = 0, until = Number.MAX_SAFE_INTEGER) {
      return (await q(`SELECT content, created_at FROM everyday_items WHERE owner_id = ?
        AND kind = 'note' AND title = ? AND state = 'saved' AND created_at >= ? AND created_at < ?
        ORDER BY created_at DESC, id`, owner, purchaseTitle, from, until).all()).results;
    },
    discardPurchase(owner, id) {
      return q(`UPDATE everyday_items SET state = 'sent' WHERE owner_id = ? AND id = ?
        AND kind = 'note' AND title = ? AND state = 'saved'`, owner, id, purchaseTitle).run();
    },
    async journal(owner, now) {
      return (await q(`SELECT title, content, created_at FROM everyday_items
        WHERE owner_id = ? AND kind = 'journal' AND state = 'saved' AND created_at >= ?
        ORDER BY created_at DESC LIMIT 50`, owner, now - 7 * dayMs).all()).results;
    },
    async search(owner, input, related=false) {
      const wanted=related?concepts(input):new Set();
      const words = [...new Set(input.toLowerCase().replaceAll("ё","е").match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
        .filter((word) => !["что", "как", "где", "это", "мне", "найди", "сколько", "покажи", "унас", "стоит", "стоил", "стоила", "стоили", "стоило", "цена", "цену", "купили", "заплатили"].includes(word))
        .map(searchWord).slice(0, 8);
      if (!words.length) return [];
      const rows = (await q(`SELECT id, title, content, kind, created_at FROM everyday_items
        WHERE owner_id = ? AND state = 'saved' AND kind IN ('note','document','journal') AND title NOT IN (?, ?, ?, ?, ?, 'Учёт RobotCYB', 'Мониторинг RobotCYB', 'Протокол RobotCYB', 'Условия поставщика RobotCYB', 'Операции RobotCYB', 'Общий список RobotCYB', 'Заявка на список RobotCYB', 'Смена RobotCYB', 'Люди RobotCYB', 'Автоконтроль RobotCYB')
        ORDER BY created_at DESC LIMIT 100`, owner, momentTitle, profileTitle, weeklyTitle, followupSenderTitle, oracleTitle).all()).results;
      return rows.map((row) => {
        const source = (row.title + "\n" + row.content).toLowerCase().replaceAll("ё","е");
        const matches = words.map((word) => source.indexOf(word)).filter((index) => index >= 0);
        const first = Math.max(0, Math.min(...matches) - row.title.length - 200);
        const topic=!matches.length&&wanted.size?[...concepts(source)].find(x=>wanted.has(x)):null;
        return { row, first:topic?0:first, score: matches.length || (topic?0.5:0),topic };
      }).filter(({ score }) => score).sort((a, b) => b.score - a.score).slice(0, 4)
        .map(({ row, first, topic }) => ({ ...row, topic, content: row.content.slice(first, first + 1_800) }));
    },
    async exportAll(owner) {
      const { results } = await q(`SELECT id, kind, title, content, state, created_at, due_at, timezone, repeats_left,
        CASE WHEN kind='reminder' AND state='saved' AND lease_until=${reminderUnknown} THEN 'unknown'
             WHEN kind='reminder' AND state='saved' AND lease_until > ${reminderUnknown} THEN 'started' END AS delivery_status
        FROM everyday_items WHERE owner_id = ? ORDER BY created_at, id LIMIT 5001`, owner).all();
      if (results.length > 5000) throw new Error("Export exceeds safe item limit");
      return results;
    },
    async activeReminders(owner, before = Number.MAX_SAFE_INTEGER) {
      return (await q(`SELECT id, title, content, due_at, lease_until FROM everyday_items
        WHERE owner_id = ? AND kind = 'reminder' AND state = 'saved' AND due_at < ?
        ORDER BY due_at, id`, owner, before).all()).results;
    },
    moveReminder(owner, id, previousDue, due, zone, now) {
      return q(`UPDATE everyday_items SET due_at = ?, timezone = ?,
        repeats_left = CASE WHEN title = 'Напоминание' THEN 2 ELSE 0 END, lease_until = NULL
        WHERE owner_id = ? AND id = ? AND kind = 'reminder' AND state = 'saved'
        AND due_at = ? AND (lease_until IS NULL OR lease_until=${reminderUnknown} OR (lease_until>0 AND lease_until<=?))`,
      due, zone, owner, id, previousDue, now).run();
    },
    activeReminder(owner, id, now) {
      return q(`SELECT id, content, due_at FROM everyday_items
        WHERE owner_id = ? AND id = ? AND kind = 'reminder' AND state = 'saved' AND due_at > ?`, owner, id, now).first();
    },
    recoverReminderDeliveries(now) {
      return q(`UPDATE everyday_items SET lease_until=${reminderUnknown} WHERE kind='reminder' AND state='saved'
        AND id IN (SELECT id FROM everyday_items WHERE kind='reminder' AND state='saved'
          AND due_at<=? AND lease_until > ${reminderUnknown} AND lease_until<=? ORDER BY due_at,id LIMIT 40)`,now,reminderUnknown+now).run();
    },
    async due(now, allowed) {
      // Filter before LIMIT so former pilot owners cannot block active reminders.
      const pilot=Array.isArray(allowed);
      const filter=pilot?"AND owner_id IN (SELECT value FROM json_each(?))":"";
      return (await q(`WITH ready AS (
        SELECT id,owner_id,due_at FROM everyday_items WHERE kind = 'reminder'
        AND state = 'saved' AND due_at <= ? AND (lease_until IS NULL OR (lease_until>0 AND lease_until<=?))
        ${filter} ORDER BY due_at,id LIMIT 100
        ), ranked AS (
          SELECT id,due_at,row_number() OVER (PARTITION BY owner_id ORDER BY due_at,id) AS turn FROM ready
        )
        SELECT e.id,e.owner_id,e.title,e.content,e.repeats_left,e.timezone
        FROM ranked r JOIN everyday_items e ON e.id=r.id ORDER BY r.turn,r.due_at,r.id LIMIT 20`, now, now,
        ...(pilot?[JSON.stringify(allowed.filter(id=>/^[1-9]\d*$/u.test(id)))]:[])).all()).results;
    },
    async claim(id, now) {
      const { meta } = await q(`UPDATE everyday_items SET lease_until = ? WHERE id = ? AND kind='reminder' AND state = 'saved' AND due_at <= ?
        AND (lease_until IS NULL OR (lease_until>0 AND lease_until<=?))`, reminderInFlight(now), id, now, now).run();
      return Boolean(meta.changes);
    },
    defer(id, now, retryAt) {
      return q(`UPDATE everyday_items SET lease_until = ? WHERE id = ? AND kind='reminder' AND state = 'saved'
        AND lease_until = ?`, retryAt, id, reminderInFlight(now)).run();
    },
    reminderDeliveryUnknown(id,now) {
      return q(`UPDATE everyday_items SET lease_until=? WHERE id=? AND kind='reminder' AND state='saved'
        AND lease_until=?`,reminderUnknown,id,reminderInFlight(now)).run();
    },
    reminderNext(id,now,next) {
      return q(`UPDATE everyday_items SET due_at=?,lease_until=NULL,repeats_left=0
        WHERE id=? AND kind='reminder' AND state='saved' AND lease_until=?`,next,id,reminderInFlight(now)).run();
    },
    sent(id, now) {
      return q(`UPDATE everyday_items SET
        state = CASE WHEN repeats_left > 0 THEN 'saved' ELSE 'sent' END,
        due_at = CASE WHEN repeats_left > 0 THEN ? ELSE due_at END,
        repeats_left = MAX(repeats_left - 1, 0), lease_until = NULL
        WHERE id = ? AND kind='reminder' AND state = 'saved' AND lease_until = ?`, now + 10 * 60_000, id, reminderInFlight(now)).run();
    },
    stop(owner, id) {
      return q(`UPDATE everyday_items SET state = 'sent', repeats_left = 0, lease_until = NULL
        WHERE owner_id = ? AND id = ? AND kind = 'reminder' AND state = 'saved'`, owner, id).run();
    },
  };
}

async function fetchTelegramFile(url, options, stage) {
  let target = new URL(url);
  for (let redirect = 0; redirect <= 2; redirect += 1) {
    let response;
    try {
      response = await fetch(target.href, { ...options, redirect: "manual" });
    } catch (error) {
      throw new MediaError(error?.name === "TimeoutError" ? stage + "_timeout" : stage + "_transport");
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location || options.method === "POST") throw new MediaError(stage + "_redirect", response.status);
    const next = new URL(location, target);
    if (next.origin !== "https://api.telegram.org" || next.username || next.password) {
      throw new MediaError(stage + "_redirect", response.status);
    }
    target = next;
  }
  throw new MediaError(stage + "_redirect");
}

export async function telegramFile(token, id, limit) {
  const api = "https://api.telegram.org";
  const meta = await fetchTelegramFile(api + "/bot" + token + "/getFile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_id: id }),
    signal: AbortSignal.timeout(8_000),
  }, "telegram_metadata");
  if (!meta.ok) throw new MediaError("telegram_metadata", meta.status);
  const result = await meta.json().catch(() => { throw new MediaError("telegram_metadata_json"); });
  const file = result.result;
  if (!result.ok || typeof file?.file_path !== "string") {
    throw new MediaError("telegram_metadata", result.error_code);
  }
  const segments = file.file_path.split("/");
  if (!segments.every((part) => part && part !== "." && part !== "..") || file.file_size > limit) {
    throw new MediaError("telegram_file_path");
  }
  const response = await fetchTelegramFile(api + "/file/bot" + token + "/" + segments.map(encodeURIComponent).join("/"), {
    signal: AbortSignal.timeout(15_000),
  }, "telegram_download");
  if (!response.ok) throw new MediaError("telegram_download", response.status);
  if (Number(response.headers.get("content-length")) > limit) throw new MediaError("telegram_file_size");
  const buffer = await response.arrayBuffer().catch(() => { throw new MediaError("telegram_download_body"); });
  if (buffer.byteLength === 0 || buffer.byteLength > limit) throw new MediaError("telegram_file_size");
  return buffer;
}

class MediaError extends Error {
  constructor(stage, status) {
    super(stage);
    this.stage = stage;
    this.status = Number.isSafeInteger(status) ? status : undefined;
  }
}

export function audioBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  }
  return btoa(binary);
}


export async function transcribeVoice(ai, buffer) {
  const available = [
    ["@cf/openai/whisper-large-v3-turbo", () => ({ audio: audioBase64(buffer), task: "transcribe" })],
    ["@cf/openai/whisper", () => ({ audio: Array.from(new Uint8Array(buffer)) })],
  ];
  for (const [model, input] of available) {
    try {
      if(buffer.byteLength>2000000 && model.endsWith("/whisper")) continue;
      const result = await bounded(ai.run(model, input()),45000);
      const text = typeof result?.text === "string" ? result.text.trim() : "";
      if (text) return text;
      console.warn("voice_provider_empty", { model });
    } catch (error) {
      // Only numeric provider codes are safe to log. Error messages may contain file or request data.
      const code = error?.code ?? error?.status;
      console.warn("voice_provider_failed", { model, code: Number.isSafeInteger(code) ? code : undefined });
    }
  }
  return "";
}
