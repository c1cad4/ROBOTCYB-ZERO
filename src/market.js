const tokens = {
  robotcyb: { name: "RobotCYB", mint: "8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump", pool: "5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ" },
  cicadafarm: { name: "CicadaFarm", mint: "9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump" },
};
export const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const gecko = "https://api.geckoterminal.com/api/v2/networks/solana";
const cache = new Map();
const usd = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "USD", maximumSignificantDigits: 8 });
export const marketNumber = (value) => typeof value === "number" || (typeof value === "string" && value.trim())
  ? (Number.isFinite(Number(value)) ? Number(value) : null) : null;
const money = (value) => marketNumber(value) === null ? "нет данных" : usd.format(Number(value));
const pct = (value) => marketNumber(value) === null ? "нет данных" : Number(value).toLocaleString("ru-RU", { maximumFractionDigits: 2, signDisplay: "exceptZero" }) + "%";

async function data(url, headers = {}) {
  const key = String(url);
  const old = cache.get(key);
  if (old && old.until > Date.now()) return old.pending;
  const pending = (async () => {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(4500), redirect: "error" });
    if (!response.ok) throw new Error("Market API unavailable");
    return { payload: await response.json(), fetchedAt: Date.now() };
  })();
  if (cache.size >= 100) cache.delete(cache.keys().next().value);
  cache.set(key, { until: Date.now() + 60_000, pending });
  try {
    return await pending;
  } catch (error) {
    if (cache.get(key)?.pending === pending) cache.delete(key);
    throw error;
  }
}

export function poolAddress(source) {
  return /(?:^|\s|[(])https:\/\/(?:www\.)?geckoterminal\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?solana\/pools\/([1-9A-HJ-NP-Za-km-z]{32,44})(?=$|[\s?#),.!])/iu.exec(source)?.[1];
}

export async function solanaPool(address) {
  if (!solanaAddress.test(address)) throw new Error("Invalid pool address");
  const { payload, fetchedAt } = await data(gecko + "/pools/" + address);
  const pool = payload.data;
  if (pool?.attributes?.address !== address) throw new Error("Pool mismatch");
  return { pool, fetchedAt };
}

function tokenSide(pool, mint) {
  if (!mint) return "base";
  for (const side of ["base", "quote"]) {
    if (pool.relationships?.[side + "_token"]?.data?.id === "solana_" + mint) return side;
  }
  return null;
}

async function projectPool(token) {
  if (token.pool) {
    const result = await solanaPool(token.pool);
    if (!tokenSide(result.pool, token.mint)) throw new Error("Mint mismatch");
    return result;
  }
  const { payload, fetchedAt } = await data(gecko + "/tokens/" + token.mint + "/pools");
  const pools = (payload.data ?? []).filter((pool) => tokenSide(pool, token.mint) && solanaAddress.test(pool.attributes?.address ?? ""));
  pools.sort((a, b) => (marketNumber(b.attributes.reserve_in_usd) ?? -1) - (marketNumber(a.attributes.reserve_in_usd) ?? -1));
  if (!pools.length) throw new Error("No matching pools");
  return { pool: pools[0], fetchedAt };
}

export function poolCard({ pool, fetchedAt }, token) {
  const a = pool.attributes;
  const side = tokenSide(pool, token?.mint);
  const heading = (token ? token.name + " · " : "") + (a.name || "Пул") + " · Solana";
  const lines = [
    heading,
    "Цена токена в пуле: " + money(side === "quote" ? a.quote_token_price_usd : a.base_token_price_usd),
    "Ликвидность пула: " + money(a.reserve_in_usd),
    "Объём пула за 24 ч: " + money(a.volume_usd?.h24),
  ];
  if (side === "base") lines.push("Изменение цены за 24 ч: " + pct(a.price_change_percentage?.h24), "FDV: " + money(a.fdv_usd), "Рыночная капитализация: " + money(a.market_cap_usd));
  lines.push("Получено от GeckoTerminal: " + new Date(fetchedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    "https://www.geckoterminal.com/ru/solana/pools/" + a.address);
  return lines.join("\n");
}

async function weeklyCard(token) {
  const { pool } = await projectPool(token);
  const side = tokenSide(pool, token.mint);
  const address = pool.attributes.address;
  const url = gecko + "/pools/" + address + "/ohlcv/day?aggregate=1&limit=8&currency=usd&include_empty_intervals=true&token=" + side;
  const { payload } = await data(url);
  const candles = payload.data?.attributes?.ohlcv_list ?? [];
  if (candles.length < 8 || candles[0][0] - candles[7][0] !== 7 * 86400) return "За семь дней пока нет полной истории цены в выбранном пуле.";
  const start = marketNumber(candles[7][4]);
  const end = marketNumber(candles[0][4]);
  if (start === null || start <= 0 || end === null) return "Источник пока не дал цены для сравнения за неделю.";
  return token.name + " · цена за 7 дней по дневным свечам\n" +
    money(start) + " → " + money(end) + " (" + pct(100 * (end / start - 1)) + ")\n" +
    "https://www.geckoterminal.com/ru/solana/pools/" + address;
}

export async function marketReply(source, env) {
  const address = poolAddress(source);
  const both = /^(?:покажи\s+)?наши\s+токены[.!?\s]*$/iu.test(source);
  const project = /^(?:покажи\s+токен\s+|что\s+с\s+ликвидностью\s+)(robotcyb|cicadafarm|цикад[аы]\s*ферм[аы])[.!?\s]*$/iu.exec(source);
  const coins = /^(?:покажи\s+|цена\s+)(btc|sol)(?:\s+и\s+(btc|sol))?(?:\s+за\s+сутки)?[.!?]*$/iu.exec(source);
  const weekly = /^что изменилось по (robotcyb|cicadafarm|цикад[ае]\s*ферм[ае]) за неделю[.!?]*$/iu.exec(source);
  if (!address && !both && !project && !coins && !weekly) return null;
  try {
    if (weekly) return await weeklyCard(tokens[weekly[1].toLowerCase() === "robotcyb" ? "robotcyb" : "cicadafarm"]);
    if (address) return poolCard(await solanaPool(address));
    if (coins) {
      const ids = [...new Set(coins.slice(1).filter(Boolean).map((coin) => coin.toLowerCase() === "btc" ? "bitcoin" : "solana"))];
      const url = "https://api.coingecko.com/api/v3/simple/price?ids=" + ids.sort().join(",") + "&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true";
      const headers = env.COINGECKO_DEMO_API_KEY ? { "x-cg-demo-api-key": env.COINGECKO_DEMO_API_KEY } : {};
      const { payload } = await data(url, headers);
      return ["CoinGecko", ...ids.map((id) => {
        const coin = payload[id];
        const stamp = Number.isSafeInteger(coin?.last_updated_at) && coin.last_updated_at > 0
          ? " · " + new Date(coin.last_updated_at * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
        return (id === "bitcoin" ? "BTC" : "SOL") + " — " + money(coin?.usd) + " · 24 ч: " + pct(coin?.usd_24h_change) + stamp;
      }), ...ids.map((id) => "https://www.coingecko.com/en/coins/" + id)].join("\n");
    }
    const selected = both ? Object.values(tokens) : [tokens[project[1].toLowerCase() === "robotcyb" ? "robotcyb" : "cicadafarm"]];
    const cards = await Promise.all(selected.map(async (token) => {
      try {
        return poolCard(await projectPool(token), token);
      } catch {
        return token.name + " · Solana\nДанные пула сейчас недоступны.\nАдрес выпуска: " + token.mint;
      }
    }));
    return cards.join("\n\n");
  } catch {
    return "Источник рынка сейчас недоступен. Попробуй чуть позже.";
  }
}
