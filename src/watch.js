const title = "Мониторинг RobotCYB";
const shops = new Set(["www.dns-shop.ru", "www.mvideo.ru", "www.ozon.ru"]);
const stop = id => ({ text: "Остановить", callback_data: "watchurl:" + id });

function target(text) {
  const match = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_-][a-z0-9_.-]*)\/?$/iu.exec(text);
  if (match) return { repo: match[1], url: text };
  const url = new URL(text);
  if (url.protocol !== "https:" || !shops.has(url.hostname) || url.port || url.username || url.password ||
      !/^\/(?:product|products)\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)?\/?$/iu.test(url.pathname)) throw Error("unsupported");
  return { url: url.origin + url.pathname };
}

async function snapshot(item) {
  const endpoint = item.repo ? "https://api.github.com/repos/" + item.repo + "/commits?per_page=1" : item.url;
  const response = await fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "RobotCYB/1.0 (https://robotcyb.ai)" } });
  if (!response.ok) throw Error("unavailable");
  if (item.repo) {
    const sha = (await response.json())[0]?.sha;
    if (!/^[a-f0-9]{40,64}$/u.test(sha ?? "")) throw Error("no revision");
    return sha;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  while (html.length < 1000000) {
    const chunk = await reader.read();
    if (chunk.done) break;
    html += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel();
  const prices = new Set();
  for (const tag of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu)) {
    let product;
    try { product = JSON.parse(tag[1]); } catch { continue; }
    if (product?.["@type"] !== "Product") continue;
    const offer = product.offers;
    if (offer?.priceCurrency === "RUB" && /^\d{1,9}(?:\.\d{1,2})?$/u.test(String(offer.price)) && +offer.price > 0) prices.add(+offer.price);
  }
  if (prices.size !== 1) throw Error("ambiguous price");
  return [...prices][0];
}

export async function watchRequest(db, owner, messageId, text, now, render) {
  const match = /^следи за (ценой|репозиторием) (https:\/\/\S{1,400})$/iu.exec(text);
  if (!match && text !== "/watches") return false;
  const rows = (await db.prepare(`SELECT id,content FROM everyday_items WHERE owner_id = ? AND title = ?
    AND kind = 'note' AND state = 'saved'`).bind(owner,title).all()).results;
  if (!match) {
    if (!rows.length) return render("Нет наблюдений. Напиши «Следи за репозиторием https://github.com/cyberia-to/cyber» или «Следи за ценой» со ссылкой на товар DNS, М.Видео или Ozon.");
    for (const row of rows) await render(JSON.parse(row.content).url, [[stop(row.id)]]);
    return true;
  }
  let item;
  try {
    item = target(match[2]);
    if (Boolean(item.repo) !== (match[1].toLowerCase() === "репозиторием")) throw Error("wrong kind");
  } catch { return render("Поддерживаю публичные репозитории GitHub и прямые ссылки на товары DNS, М.Видео и Ozon."); }
  if (rows.some(row => JSON.parse(row.content).url === item.url)) return render("Уже слежу. Управление — /watches.");
  if (rows.length >= 5) return render("Лимит — пять наблюдений. Управление — /watches.");
  try { item.last = await snapshot(item); }
  catch { return render("Не удалось подтвердить цену в рублях или последний коммит. Наблюдение не создано."); }
  const id = crypto.randomUUID();
  const result = await db.prepare(`INSERT OR IGNORE INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at,due_at)
    SELECT ?,?,?,'note',?,?,'saved',?,? WHERE NOT EXISTS (SELECT 1 FROM everyday_items
    WHERE owner_id=? AND kind='note' AND title=? AND state='saved' AND json_extract(content,'$.url')=?)`)
    .bind(id,owner,messageId,title,JSON.stringify(item),now,now+3600000,owner,title,item.url).run();
  if (!result.meta.changes) return render("Проверь список наблюдений — /watches.");
  return render("Проверяю раз в час. Сейчас " + (item.repo ? item.last.slice(0,8) : item.last + " ₽"), [[stop(id)]]);
}

export async function stopWatch(db, owner, id, render) {
  const result = await db.prepare("DELETE FROM everyday_items WHERE owner_id=? AND id=? AND kind='note' AND title=?")
    .bind(owner,id,title).run();
  return render(result.meta.changes ? "Наблюдение остановлено." : "Наблюдение не найдено.");
}

export async function checkWatches(db, now, api, access) {
  const rows = (await db.prepare(`SELECT id,owner_id,content FROM everyday_items WHERE kind='note' AND title=?
    AND state='saved' AND due_at <= ? ORDER BY due_at LIMIT 6`).bind(title,now).all()).results;
  await Promise.allSettled(rows.map(async row => {
    const claim = await db.prepare("UPDATE everyday_items SET due_at=? WHERE id=? AND due_at<=?")
      .bind(now+3600000,row.id,now).run();
    if (!claim.meta.changes || !access.includes(String(row.owner_id))) return;
    const saved = JSON.parse(row.content);
    const item = target(saved.url);
    try {
      const current = await snapshot(item);
      if (current === saved.last) return;
      if (!await db.prepare("SELECT id FROM everyday_items WHERE id=?").bind(row.id).first()) return;
      const text = item.repo ? "Новый коммит · " + item.repo + "\nhttps://github.com/" + item.repo + "/commit/" + current
        : "Цена изменилась: " + saved.last + " → " + current + " ₽\n" + item.url;
      await api("sendMessage", { chat_id: row.owner_id, text, reply_markup: { inline_keyboard: [[stop(row.id)]] } });
      await db.prepare("UPDATE everyday_items SET content=? WHERE id=?").bind(JSON.stringify({...item,last:current}),row.id).run();
    } catch { console.warn("watch_check_failed"); }
  }));
}
