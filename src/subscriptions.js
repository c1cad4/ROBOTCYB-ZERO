import { everydayStore } from "./everyday.js";
import { marketNumber, poolAddress, solanaPool } from "./market.js";
import { xAuthor, xCard, xPosts } from "./public-posts.js";

const key = (row) => [row.owner_id, row.kind, row.target, row.threshold];
const whereKey = "owner_id = ? AND kind = ? AND target = ? AND threshold = ?";
const limit = 12;

function store(db) {
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  return {
    list: async (owner) => (await q("SELECT kind, target, label, threshold, paused FROM external_subscriptions WHERE owner_id = ? ORDER BY kind, label", owner).all()).results,
    add: (row) => q(`INSERT INTO external_subscriptions (owner_id, kind, target, threshold, label, cursor)
      SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM external_subscriptions WHERE owner_id = ?) < ?
      ON CONFLICT(owner_id, kind, target, threshold) DO NOTHING`, ...key(row), row.label, row.cursor, row.owner_id, limit).run(),
    pause: (owner, paused) => q("UPDATE external_subscriptions SET paused = ? WHERE owner_id = ?", paused, owner).run(),
    remove: (owner, handle) => q("DELETE FROM external_subscriptions WHERE owner_id = ? AND kind = 'x' AND label = ? COLLATE NOCASE", owner, handle).run(),
    ready: async (now, allowX) => (await q("SELECT * FROM external_subscriptions WHERE paused = 0 AND (kind != 'x' OR ?) AND lease_until <= ? ORDER BY lease_until, owner_id, kind, target, threshold LIMIT ?", Number(allowX), now, limit).all()).results,
    claim: (row, now) => q(`UPDATE external_subscriptions SET lease_until = ? WHERE ${whereKey}
      AND paused = 0 AND lease_until <= ? AND cursor IS ?`, now + 240_000, ...key(row), now, row.cursor).run(),
    progress: (row, cursor, now) => q(`UPDATE external_subscriptions SET cursor = ?
      WHERE ${whereKey} AND lease_until = ?`, cursor, ...key(row), now + 240_000).run(),
    finish: (row, cursor, now) => q(`UPDATE external_subscriptions SET cursor = ?, lease_until = ?
      WHERE ${whereKey} AND lease_until = ?`, cursor, now, ...key(row), now + 240_000).run(),
  };
}

export async function subscriptionReply(source, context, env, owner) {
  const pool = /^следи за ликвидностью(?:[\s:,.]|$)/iu.test(source);
  const x = /^следи за\s+@([a-z0-9_]{1,15})(?:[,\s]+только новые посты)?[.!]*$/iu.exec(source);
  const unfollow = /^(?:отпишись|перестань следить) от\s+@([a-z0-9_]{1,15})[.!]*$/iu.exec(source);
  const digest = /^что я пропустил в x сегодня[.!?]*$/iu.test(source);
  const list = /^(?:мои подписки|\/subscriptions)[.!?]*$/iu.test(source);
  const pause = /^(приостанови|возобнови) подписки[.!]*$/iu.exec(source);
  if (!pool && !x && !list && !pause && !unfollow && !digest) return null;
  const subscriptions = store(env.DB);
  try {
    if (digest) {
      if (!env.X_BEARER_TOKEN) return "Доступ к API X пока не подключён.";
      const rules = (await subscriptions.list(owner)).filter((row) => row.kind === "x" && !row.paused);
      if (!rules.length) return "Сначала подпишись на автора: «Следи за @имя».";

      const zone = await everydayStore(env.DB).timezone(owner);
      const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short" });
      const today = day.format(Date.now());
      const results = await Promise.allSettled(rules.map(async (row) => {
        const { data } = await xPosts(row.target, env);
        return (data ?? []).filter((post) => post.created_at && day.format(new Date(post.created_at)) === today)
          .map((post) => ({ ...post, label: row.label }));
      }));
      const posts = results.flatMap((result) => result.status === "fulfilled" ? result.value : [])
        .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 7);
      const unavailable = results.filter((result) => result.status === "rejected").length;
      const snippets = posts.map((post) => post.label + "\n" + xCard(post));
      return ["X сегодня · до пяти свежих постов на автора",
        ...(snippets.length ? snippets : ["В полученных данных постов за сегодня нет."]),
        ...(unavailable ? ["Не удалось прочитать авторов: " + unavailable] : [])].join("\n\n");
    }
    if (list) {
      const rows = await subscriptions.list(owner);
      return rows.length ? ["Мои подписки", ...rows.map((row) => "• " + row.label
        + (row.kind === "pool" ? " · ликвидность ниже $" + row.threshold : "") + (row.paused ? " · на паузе" : "")),
        "Команды: «Приостанови подписки», «Возобнови подписки»."].join("\n") : "Активных подписок пока нет.";
    }
    if (pause) {
      const pauseAll = pause[1].toLowerCase() === "приостанови";
      await subscriptions.pause(owner, Number(pauseAll));
      return pauseAll ? "Подписки на паузе." : "Подписки возобновлены.";
    }
    if (unfollow) {
      const result = await subscriptions.remove(owner, "@" + unfollow[1]);
      return result.meta.changes ? "Подписка на X удалена." : "Такой подписки нет.";
    }
    let row;
    if (pool) {
      const target = poolAddress(source) ?? poolAddress(context);
      const value = /ниже\s+\$?\s*(\d+(?:[.,]\d{1,2})?)(?=$|\s|[.!?])/iu.exec(source);
      const threshold = value ? Number(value[1].replace(",", ".")) : 0;
      if (!target || threshold <= 0 || threshold > 1e9) return "Пришли ссылку на пул и напиши, например: «Следи за ликвидностью, если ниже $50».";
      const { pool: current, stale } = await solanaPool(target);
      if (stale) return "Данные пула временно устарели. Попробуй добавить подписку позже.";
      const liquidity = marketNumber(current.attributes.reserve_in_usd);
      if (liquidity === null) return "Источник пока не дал ликвидность этого пула.";
      row = { owner_id: owner, kind: "pool", target, label: current.attributes.name || target, threshold, cursor: liquidity < threshold ? "below" : "above" };
    } else {
      if (!env.X_BEARER_TOKEN) return "Доступ к API X пока не подключён. Подписку ещё нельзя создать.";
      const author = await xAuthor(x[1], env);
      if (!author) return "Публичный профиль не найден.";
      const latest = await xPosts(author.id, env);
      row = { owner_id: owner, kind: "x", target: author.id, label: "@" + author.username, threshold: 0, cursor: latest.meta?.newest_id ?? latest.data?.[0]?.id ?? new Date().toISOString() };
    }
    const result = await subscriptions.add(row);
    if (!result.meta.changes) return "Подписка уже есть или достигнут лимит тестового окружения.";
    return row.kind === "pool" ? "Подписка включена: " + row.label + ". Напишу при переходе ниже $" + row.threshold
      + (row.cursor === "below" ? ". Сейчас показатель уже ниже порога." : ".")
      : "Подписка включена: " + row.label + ". Буду присылать новые посты.";
  } catch {
    return "Не удалось выполнить действие с подпиской. Попробуй чуть позже.";
  }
}

export async function deliverSubscriptions(env, now, api, allowed) {
  const subscriptions = store(env.DB);
  const shared = new Map();
  const readOnce = (key, read) => {
    if (!shared.has(key)) shared.set(key, read());
    return shared.get(key);
  };
  const rows = await subscriptions.ready(now, Boolean(env.X_BEARER_TOKEN));
  await Promise.allSettled(rows.map(async (row) => {
    if (!(await subscriptions.claim(row, now)).meta.changes) return;
    if (!allowed.includes(String(row.owner_id))) return;
    let cursor = row.cursor;
    if (row.kind === "pool") {
      const { pool, stale } = await readOnce(row.target, () => solanaPool(row.target));
      const liquidity = stale ? null : marketNumber(pool.attributes.reserve_in_usd);
      if (liquidity !== null) {
        const state = liquidity < row.threshold ? "below" : "above";
        if (state === "below" && cursor === "above") await api("sendMessage", {
          chat_id: row.owner_id,
          text: `Ликвидность ${row.label} опустилась ниже $${row.threshold}. Сейчас $${liquidity}.\nhttps://www.geckoterminal.com/ru/solana/pools/${row.target}`,
        });
        cursor = state;
      }
    } else {
      const searchKey = row.target + ":" + cursor;
      const posts = await readOnce(searchKey, async () => {
        const all = [];
        let page;
        const seen = new Set();
        do {
          const result = await xPosts(row.target, env, row.cursor, page);
          all.push(...(result.data ?? []));
          page = result.meta?.next_token;
          if (page && (seen.has(page) || seen.size >= 19)) throw new Error("X subscription backlog exceeds pilot limit");
          seen.add(page);
        } while (page);
        return all.reverse();
      });
      for (const post of posts) {
        await api("sendMessage", { chat_id: row.owner_id, text: row.label + "\n" + xCard(post) });
        cursor = post.id;
        await subscriptions.progress(row, cursor, now);
      }
    }
    await subscriptions.finish(row, cursor, now);
  }));
}
