export const momentTitle = "Напоминание по ситуации";

const filler = new Set(["я", "мы", "за", "на", "в", "к", "с", "что", "когда",
  "как", "только", "сейчас", "буду", "будем", "уже", "мне", "собираюсь", "собираемся"]);

function eventWords(input) {
  return (input.toLowerCase().replaceAll("ё", "е").replace(/(?:собираюсь|собираемся) за /gu, "еду за ").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => !filler.has(word))
    .map((word) => {
      if (/^(?:поед|еду|едем|езд|выезжа|ехать|пойду|идти|иду|идем|съезд)/u.test(word)) return "поездка";
      if (/^(?:комбикорм|корм)/u.test(word)) return "корм";
      if (/^(?:созвон|созван|позвон|звон)/u.test(word)) return "звонок";
      return word.replace(/(?:ом|ем|[аеиоуыюяь])$/u, "");
    });
}

export function parseMoment(source) {
  const match = /^(?:(?:напомни(?:\s+мне)?[\s,:]+)(.+?)[\s,]+(?:когда|как только)\s+(.+)|(?:когда|как только)\s+(.+?)[\s,]+напомни(?:\s+мне)?[\s,:]+(.+))$/isu.exec(source);
  if (!match) return null;
  const condition = (match[2] ?? match[3]).replace(/^(?:я )?скажу,? что\s+/iu, "").trim();
  return { condition, task: (match[1] ?? match[4]).trim() };
}

export function matchesMoment(condition, source) {
  if (source.length > 300 || /[?]/u.test(source)
    || /(?:^|[^\p{L}])(?:не|нет|отменил[аи]?|отмена|отложил[аи]?|вчера)(?:$|[^\p{L}])/iu.test(source)
    || /^(?:когда|если|напомни|\/)/iu.test(source)) return false;
  const statement = new Set(eventWords(source));
  const required = eventWords(condition);
  return required.length > 0 && required.every((word) => statement.has(word));
}

export function momentStore(db) {
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const scope = "owner_id = ? AND kind = 'note' AND title = ?";
  return {
    async save(owner, message, reminder, now) {
      await q(`INSERT INTO everyday_items (id, owner_id, message_id, kind, title, content, state, created_at)
        SELECT ?, ?, ?, 'note', ?, ?, 'saved', ?
        WHERE (SELECT COUNT(*) FROM everyday_items WHERE ${scope} AND state = 'saved') < 5
        ON CONFLICT(owner_id, message_id, kind) DO NOTHING`,
      crypto.randomUUID(), owner, message, momentTitle, JSON.stringify(reminder), now, owner, momentTitle).run();
      return q(`SELECT id FROM everyday_items WHERE ${scope} AND message_id = ? AND state = 'saved'`,
        owner, momentTitle, message).first();
    },
    async active(owner) {
      const { results } = await q(`SELECT id, content FROM everyday_items WHERE ${scope} AND state = 'saved'
        ORDER BY created_at, id`, owner, momentTitle).all();
      return results.map(({ id, content }) => ({ id, ...JSON.parse(content) }));
    },
    async claim(owner, id, now) {
      const lease = now + 60_000;
      const { meta } = await q(`UPDATE everyday_items SET lease_until = ? WHERE ${scope} AND id = ?
        AND state = 'saved' AND (lease_until IS NULL OR lease_until <= ?)`, lease, owner, momentTitle, id, now).run();
      return meta.changes ? lease : null;
    },
    release(owner, id, lease) {
      return q(`UPDATE everyday_items SET lease_until = NULL WHERE ${scope} AND id = ? AND lease_until = ?`,
        owner, momentTitle, id, lease).run();
    },
    delivered(owner, id, lease) {
      return q(`UPDATE everyday_items SET state = 'sent', lease_until = NULL WHERE ${scope} AND id = ? AND lease_until = ?`,
        owner, momentTitle, id, lease).run();
    },
    async close(owner, id, state) {
      const { meta } = await q(`DELETE FROM everyday_items WHERE ${scope} AND id = ? AND state = ?`,
        owner, momentTitle, id, state).run();
      return Boolean(meta.changes);
    },
  };
}

export async function handleMoments(source, message, db, render, now) {
  if (!source || message.forward_origin || message.forward_date || message.is_automatic_forward) return false;
  const owner = message.from.id;
  const store = momentStore(db);
  const rule = parseMoment(source);
  if (rule) {
    if (rule.condition.length > 150 || rule.task.length > 400 || !eventWords(rule.condition).length) {
      await render("Скажи коротко, при какой ситуации и что напомнить. Например: «Когда поеду за кормом, напомни взять канистру».");
      return true;
    }
    const saved = await store.save(owner, message.message_id, rule, now);
    if (saved) await render(`✓ Запомнил условие «${rule.condition}». Напомню: ${rule.task}`,
      [[{ text: "Отменить", callback_data: `momentcancel:${saved.id}` }]]);
    else await render("Можно держать до пяти условий одновременно. Напиши «Мои условия», чтобы посмотреть список.");
    return true;
  }
  if (/^(?:мои условия|напоминания по ситуации|\/moments(?:@\w+)?)$/iu.test(source)) {
    const visible = await store.active(owner);
    await render(visible.length
      ? "Жду эти ситуации:\n" + visible.map((item, index) => `${index + 1}. ${item.condition} → ${item.task}`).join("\n")
      : "Условий пока нет. Скажи: «Когда поеду за кормом, напомни взять канистру».",
    visible.map((item, index) => [{ text: `Отменить №${index + 1}`, callback_data: `momentcancel:${item.id}` }]));
    return true;
  }
  if (source.startsWith("/") || source.length > 300) return false;
  let triggered = false;
  for (const item of await store.active(owner)) {
    if (!matchesMoment(item.condition, source)) continue;
    const lease = await store.claim(owner, item.id, now);
    if (!lease) continue;
    try {
      await render("🔔 Напоминаю: " + item.task,
        [[{ text: "Готово", callback_data: `momentdone:${item.id}` }]]);
    } catch (error) {
      await store.release(owner, item.id, lease);
      throw error;
    }
    await store.delivered(owner, item.id, lease);
    triggered = true;
  }
  return triggered;
}
