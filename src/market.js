import { bounded } from "./deadline.js";
import samples from "./market-sample.js";
import { knownReservePool, reserveCards, reserveText } from "./solana-reserves.js";
const tokens = {
  robotcyb: { name: "RobotCYB", mint: "8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump", pool: "5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ" },
  cicadafarm: { name: "CicadaFarm", mint: "9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump" },
};
export const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const gecko = "https://api.geckoterminal.com/api/v2/networks/solana";
const cache = new Map();
let dexRetryAt=0;
const usd = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "USD", maximumSignificantDigits: 8 });
export const marketNumber = (value) => typeof value === "number" || (typeof value === "string" && value.trim())
  ? (Number.isFinite(Number(value)) ? Number(value) : null) : null;
const money = (value) => marketNumber(value) === null ? "нет данных" : usd.format(Number(value));
const pct = (value) => marketNumber(value) === null ? "нет данных" : Number(value).toLocaleString("ru-RU", { maximumFractionDigits: 2, signDisplay: "exceptZero" }) + "%";

const freshMs = 60_000;
const staleMs = 30 * 60_000;
// A restored edge entry or a clock correction can put a snapshot ahead of
// the current request. It cannot supply even an archival price in that case.
function withinAge(snapshot,now,limit){
  const at=snapshot?.fetchedAt;
  return Number.isSafeInteger(at)&&at>0&&at<=now&&now-at<limit;
}


async function fetchMarket(url, headers) {
  const signal = AbortSignal.timeout(6500);
  const response = await fetch(url, { headers, signal, redirect: "manual" });
  if (response.status < 300 || response.status >= 400) return response;
  const location = response.headers.get("location");
  if (!location) return response;
  const target = new URL(location, url);
  if (target.origin !== new URL(url).origin || target.username || target.password) return response;
  return fetch(target.href, { headers, signal, redirect: "manual" });
}

async function marketSnapshot(key, headers) {
  const edge = globalThis.caches?.default;
  const cacheKey = new Request("https://robotcyb-zero-staging.dmitry-suh.workers.dev/_market-cache/" + encodeURIComponent(key));
  const now = Date.now();
  let old = cache.get(key);
  if (!old && edge) {
    try {
      old = await (await edge.match(cacheKey))?.json();
    } catch { /* Continue with the upstream API if edge cache is unavailable. */ }
  }
  const last=withinAge(old?.snapshot,now,staleMs)?old.snapshot:null;
  if(withinAge(last,now,freshMs))return last;
  const stale=last?{...last,stale:true}:null;
  const isDex=new URL(key).hostname==="api.dexscreener.com";
  if(isDex && dexRetryAt>now){
    if(stale) return stale;
    throw Object.assign(Error("DEX rate limit"),{status:429});
  }
  if (old?.retryAt > now) {
    if (stale) return stale;
    throw Object.assign(new Error("Market API cooldown"),{status:old.status});
  }

  async function remember(entry) {
    if (!cache.has(key) && cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, entry);
    if (edge) {
      try {
        await edge.put(cacheKey, Response.json(entry, { headers: { "cache-control": "max-age=3600" } }));
      } catch { /* The in-memory snapshot still works. */ }
    }
  }

  try {
    const response = await fetchMarket(key, headers);
    if (!response.ok) {
      console.warn("market_upstream_http", { provider: new URL(key).hostname, status: response.status });
      const after = response.headers.get("retry-after");
      const seconds = after && /^\d+$/u.test(after) ? Number(after) * 1000 : Date.parse(after) - now;
      const delay = response.status === 429 ? Math.max(60_000, seconds || 0) : 15_000;
      if(isDex && response.status===429) dexRetryAt=Math.max(dexRetryAt,Date.now()+delay);
      await remember({ snapshot: last ?? null, status:response.status, retryAt: Date.now() + delay });
      const error = new Error("Market API unavailable");
      error.status = response.status;
      throw error;
    }
    const snapshot = { payload: await response.json(), fetchedAt: Date.now() };
    await remember({ snapshot, retryAt: 0 });
    return snapshot;
  } catch (error) {
    if (!error.status) {
      const knownReasons = /timed out|timeout|aborted|redirect|fetch failed|network|dns|ssl|tls|different request|subrequest/iu;
      const reason = knownReasons.exec(error.message ?? "")?.[0]?.toLowerCase() ?? "unknown";
      console.warn("market_upstream_error", { provider: new URL(key).hostname, type: error.name, reason });
    }
    if (!cache.get(key)?.retryAt || cache.get(key).retryAt <= now) {
      await remember({ snapshot: last ?? null, retryAt: Date.now() + 15_000 });
    }
    if (stale) return stale;
    throw error;
  }
}

// Keep request-owned I/O separate. Waiters read only completed JSON snapshots.
const activeReads = new Map();
async function data(key, headers = {}) {
  const started = Date.now();
  let interval = 25;
  while (activeReads.get(key) > Date.now()) {
    if (Date.now() - started >= 7000) throw Error("Market read busy");
    await new Promise(resolve => setTimeout(resolve, interval));
    interval = Math.min(interval * 2, 400);
  }
  const entry = cache.get(key);
  if(withinAge(entry?.snapshot,Date.now(),freshMs))return entry.snapshot;
  if (entry?.retryAt > Date.now()) return marketSnapshot(key, headers);
  const deadline = Date.now() + 8000;
  activeReads.set(key, deadline);
  try {
    return await marketSnapshot(key, headers);
  } finally {
    if (activeReads.get(key) === deadline) activeReads.delete(key);
  }
}

export function poolAddress(source) {
  return /(?:^|\s|[(])https:\/\/(?:www\.)?geckoterminal\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?solana\/pools\/([1-9A-HJ-NP-Za-km-z]{32,44})(?=$|[\s?#),.!])/iu.exec(source)?.[1];
}

export async function solanaPool(address) {
  if (!solanaAddress.test(address)) throw new Error("Invalid pool address");
  const { payload, fetchedAt, stale } = await data(gecko + "/pools/" + address);
  const pool = payload.data;
  if (pool?.attributes?.address !== address) throw new Error("Pool mismatch");
  return { pool, fetchedAt, stale };
}

async function dexPool(address, mint, alternate=false, requireUsd=false) {
  const part = alternate ? "latest/dex/tokens/"+mint : address ? "latest/dex/pairs/solana/" + address : "token-pairs/v1/solana/" + mint;
  const { payload, fetchedAt, stale } = await data("https://api.dexscreener.com/" + part);
  const items = Array.isArray(payload) ? payload : payload?.pairs;
  const pools = (Array.isArray(items) ? items : []).filter(pair => pair?.chainId === "solana").map(pair => ({
    attributes: {
      address: pair.pairAddress, name: [pair.baseToken?.symbol, pair.quoteToken?.symbol].join(" / "),
      // DEX Screener priceUsd belongs to the base token, never the quote token.
      base_token_price_usd: pair.priceUsd, reserve_in_usd: pair.liquidity?.usd,
      volume_usd: pair.volume, price_change_percentage: pair.priceChange,
      fdv_usd: pair.fdv, market_cap_usd: pair.marketCap,
    },
    relationships: {
      base_token: { data: { id: "solana_" + pair.baseToken?.address } },
      quote_token: { data: { id: "solana_" + pair.quoteToken?.address } },
    },
  }));
  const pool = selectProjectPool(pools, {mint, pool:address}, requireUsd);
  if (!pool) throw new Error("No matching Solana pool at DEX Screener");
  return { fetchedAt, stale, source: "DEX Screener", pool };
}

// Exact-pool fallback for the two project cards only. Never feed this to subscriptions.
const knownPools = [tokens.robotcyb.pool, "4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii"];
async function batchPool(token) {
  const snapshot = await data(gecko+"/pools/multi/"+knownPools.join(","));
  const expected = token.pool ?? knownPools[1];
  const pool = snapshot.payload.data?.find(row => row?.attributes?.address === expected &&
    row.id === "solana_"+expected && tokenSide(row,token.mint) &&
    marketNumber(row.attributes.reserve_in_usd)>0);
  return pool ? {...snapshot,pool,source:"GeckoTerminal"} : null;
}

// Scheduled refresh must not stop at an invalid or archival response. The
// interactive card still supports explicitly labeled archival snapshots.
async function displayedPool(address, token, requireFresh=false) {
  const checked=result=>{
    if(!requireFresh)return result;
    if(!validProjectPool(result?.pool,token)||
       result.stale||!Number.isSafeInteger(result.fetchedAt)||Date.now()-result.fetchedAt>300000||
       result.fetchedAt>Date.now())throw Error("No fresh verified USD pool");
    return result;
  };
  try {
    return checked(await (token ? projectPool(token,requireFresh) : solanaPool(address)));
  } catch (primary) {
    try { return checked(await dexPool(address ?? token?.pool, token?.mint, false, requireFresh)); }
    catch(error){
      if(!token?.mint) throw error;
      console.warn("market_primary_sources_unavailable");
      try { return checked(await dexPool(token.pool,token.mint,true,requireFresh)); }
      catch(last){
        if(!token.mint) throw last;
        const path=token.pool?"/pools/"+token.pool:"/tokens/"+token.mint+"/pools";
        try {
          const snap=await data("https://api.coingecko.com/api/v3/onchain/networks/solana"+path);
          const pool=selectProjectPool([snap.payload?.data].flat(),token,requireFresh);
          if(pool) return checked({...snap,pool,source:"CoinGecko Onchain"});
        } catch { /* Report the public DEX source failure below. */ }
        if (primary?.status !== 429) {
          const batch=await batchPool(token).catch(()=>null);
          if(batch) return checked(batch);
        }
        throw last;
      }
    }
  }
}

async function coinbaseCard(ids) {
  const quotes = await Promise.allSettled(ids.map(async (id) => {
    const symbol = id === "bitcoin" ? "BTC" : id === "ethereum" ? "ETH" : "SOL";
    const { payload, fetchedAt, stale } = await data("https://api.exchange.coinbase.com/products/" + symbol + "-USD/stats");
    const last = marketNumber(payload.last);
    const open = marketNumber(payload.open);
    if (last === null) throw new Error("No Coinbase price");
    const change = open > 0 ? 100 * (last / open - 1) : null;
    return symbol + " — " + money(last) + " · 24 ч: " + pct(change)
      + " · " + new Date(fetchedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC"
      + (stale ? " · последний снимок" : "");
  }));
  if (quotes.every((result) => result.status === "rejected")) throw new Error("Coinbase unavailable");
  return ["Coinbase Exchange", ...quotes.map((result, index) => result.status === "fulfilled" ? result.value
    : (ids[index] === "bitcoin" ? "BTC" : ids[index] === "ethereum" ? "ETH" : "SOL") + " — данные недоступны")].join("\n");
}

function tokenSide(pool, mint) {
  if (!mint) return "base";
  for (const side of ["base", "quote"]) {
    if (pool?.relationships?.[side + "_token"]?.data?.id === "solana_" + mint) return side;
  }
  return null;
}

function matchesProjectPool(pool,token){
  const address=pool?.attributes?.address;
  return typeof address==="string"&&solanaAddress.test(address)&&(!token?.pool||token.pool===address)&&Boolean(tokenSide(pool,token?.mint));
}

function validProjectPool(pool,token){
  if(!matchesProjectPool(pool,token))return false;
  const side=tokenSide(pool,token?.mint),a=pool.attributes;
  return marketNumber(a[side+"_token_price_usd"])>0&&marketNumber(a.reserve_in_usd)>0;
}

// Rank only eligible prices first, not merely the largest reserve. Interactive
// cards may still display partial pool facts when no priced candidate exists;
// scheduled refresh must never persist that partial card as a verified quote.
function selectProjectPool(pools,token,requireUsd){
  const matches=(Array.isArray(pools)?pools:[]).filter(pool=>matchesProjectPool(pool,token));
  const priced=token?.mint||requireUsd?matches.filter(pool=>validProjectPool(pool,token)):[];
  // Scheduled snapshots must be usable by the hub. Ignore unrelated pools
  // before ranking, so the next provider can still supply the intended pair.
  const eligible=requireUsd ? priced.filter(p=>knownReservePool(token.mint,p.attributes.address))
    : priced.length ? priced : matches;
  eligible.sort((a,b)=>(marketNumber(b.attributes.reserve_in_usd)??-1)-(marketNumber(a.attributes.reserve_in_usd)??-1));
  return eligible[0]??null;
}

async function projectPool(token,requireUsd=false) {
  if (token.pool) {
    const result = await solanaPool(token.pool);
    if (!matchesProjectPool(result.pool,token)) throw new Error("Mint mismatch");
    return result;
  }
  const { payload, fetchedAt, stale } = await data(gecko + "/tokens/" + token.mint + "/pools");
  const pool=selectProjectPool(payload?.data,token,requireUsd);
  if (!pool) throw new Error("No matching pools");
  return { pool, fetchedAt, stale };
}

export function poolCard({ pool, fetchedAt, stale, source = "GeckoTerminal" }, token) {
  const a = pool.attributes;
  const side = tokenSide(pool, token?.mint);
  const heading = (token ? token.name + " · " : "") + (a.name || "Пул") + " · Solana";
  const lines = [
    heading,
    ...(stale ? ["Последний доступный снимок · источник временно недоступен"] : []),
    "Цена токена в пуле: " + money(side === "quote" ? a.quote_token_price_usd : a.base_token_price_usd),
    "Ликвидность пула: " + money(a.reserve_in_usd),
    "Объём пула за 24 ч: " + money(a.volume_usd?.h24),
  ];
  const volume=marketNumber(a.volume_usd?.h24),reserve=marketNumber(a.reserve_in_usd);
  if(volume!==null&&volume>=0&&reserve!==null&&reserve>0)lines.push("Объём за сутки / ликвидность · "+(volume/reserve).toFixed(2)+"×");
  if (side === "base") lines.push("Изменение цены за 24 ч: " + pct(a.price_change_percentage?.h24), "FDV: " + money(a.fdv_usd), "Рыночная капитализация: " + money(a.market_cap_usd));
  lines.push("Источник: " + source + " · " + new Date(fetchedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    "https://www.geckoterminal.com/ru/solana/pools/" + a.address);
  return lines.join("\n");
}

async function weeklyCard(token) {
  const { pool } = await projectPool(token);
  const side = tokenSide(pool, token.mint);
  const address = pool.attributes.address;
  const url = gecko + "/pools/" + address + "/ohlcv/day?aggregate=1&limit=8&currency=usd&include_empty_intervals=true&token=" + side;
  const { payload, stale } = await data(url);
  const candles = payload.data?.attributes?.ohlcv_list ?? [];
  if (candles.length < 8 || candles[0][0] - candles[7][0] !== 7 * 86400) return "За семь дней пока нет полной истории цены в выбранном пуле.";
  const start = marketNumber(candles[7][4]);
  const end = marketNumber(candles[0][4]);
  if (start === null || start <= 0 || end === null) return "Источник пока не дал цены для сравнения за неделю.";
  return token.name + " · цена за 7 дней по дневным свечам\n" +
    (stale ? "Последний доступный снимок\n" : "") +
    money(start) + " → " + money(end) + " (" + pct(100 * (end / start - 1)) + ")\n" +
    "https://www.geckoterminal.com/ru/solana/pools/" + address;
}

// The same isolation rule applies to background writes, status and private reads.
export function isolatedMarket(env) {
  const db = env?.MARKET_DB;
  return db && db !== env.DB && db !== env.AGENT_ROOM_DB && db !== env.GUARD_DB ? db : null;
}

export async function marketReply(source, env) {
  const address = poolAddress(source);
  const both = /^(?:покажи\s+)?наши\s+токены[.!?\s]*$/iu.test(source);
  const project = /^(?:покажи\s+токен\s+|что\s+с\s+ликвидностью\s+)(robotcyb|cicadafarm|цикад[аы]\s*ферм[аы])[.!?\s]*$/iu.exec(source);
  const coins = /^(?:покажи\s+|цена\s+)(btc|sol|eth)(?:\s+и\s+(btc|sol|eth))?(?:\s+за\s+сутки)?[.!?]*$/iu.exec(source);
  const weekly = /^что изменилось по (robotcyb|cicadafarm|цикад[ае]\s*ферм[ае]) за неделю[.!?]*$/iu.exec(source);
  if (!address && !both && !project && !coins && !weekly) return null;
  try {
    if (weekly) return await weeklyCard(tokens[weekly[1].toLowerCase() === "robotcyb" ? "robotcyb" : "cicadafarm"]);
    if (address) return poolCard(await displayedPool(address));
    if (coins) {
      const ids = [...new Set(coins.slice(1).filter(Boolean).map((coin) => coin.toLowerCase() === "btc" ? "bitcoin" : coin.toLowerCase() === "eth" ? "ethereum" : "solana"))];
      const url = "https://api.coingecko.com/api/v3/simple/price?ids=" + ids.sort().join(",") + "&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true";
      const headers = env.COINGECKO_DEMO_API_KEY ? { "x-cg-demo-api-key": env.COINGECKO_DEMO_API_KEY } : {};
      const quote = await data(url, headers).catch(() => null);
      if (!quote || ids.every((id) => marketNumber(quote.payload[id]?.usd) === null)) return await coinbaseCard(ids);
      const { payload, stale } = quote;
      return [stale ? "CoinGecko · последний доступный снимок" : "CoinGecko", ...ids.map((id) => {
        const coin = payload[id];
        const stamp = Number.isSafeInteger(coin?.last_updated_at) && coin.last_updated_at > 0
          ? " · " + new Date(coin.last_updated_at * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
        return (id === "bitcoin" ? "BTC" : id === "ethereum" ? "ETH" : "SOL") + " — " + money(coin?.usd) + " · 24 ч: " + pct(coin?.usd_24h_change) + stamp;
      }), ...ids.map((id) => "https://www.coingecko.com/en/coins/" + id)].join("\n");
    }
    const selected = both ? Object.values(tokens) : [tokens[project[1].toLowerCase() === "robotcyb" ? "robotcyb" : "cicadafarm"]];
    let chain;
    const cards = await Promise.all(selected.map(async (token) => {
      const recent=await recentCard(isolatedMarket(env),token);
      if(recent)return recent;
      try {
        return poolCard(await displayedPool(undefined, token), token);
      } catch (error) {
        chain ??= reserveCards();
        const live=(await chain).find(r=>r.mint===token.mint);
        const cached=await storedReserve(isolatedMarket(env),token);
        const row=live&&(!cached||live.at>=cached.at)?live:cached;
        if(row) return reserveText(row,token);
        const sample=await storedQuote(isolatedMarket(env),token)??sampleCard(samples,token);
        if(sample) return sample;
        const reason=error?.status===429?"DEX Screener временно ограничил запросы. Попробуй позже.":
          Number.isInteger(error?.status)?"DEX Screener не предоставил данные.":
          error?.message==="Market API cooldown"?"Повторный запрос отложен.":
          error?.message==="No matching Solana pool at DEX Screener"?"Источник не вернул подходящий пул.":"Нет проверенного ответа от источника.";
        const link=token.pool ? "https://www.geckoterminal.com/ru/solana/pools/"+token.pool :
          "https://www.geckoterminal.com/ru/solana/tokens/"+token.mint;
        return token.name + " · Solana\nДанные пула сейчас недоступны.\n"+reason+(await indicativeQuote(token))+"\nАдрес выпуска: " + token.mint +
          "\nПроверить вручную\n"+link+"\nhttps://explorer.solana.com/address/"+token.mint;
      }
    }));
    return cards.join("\n\n");
  } catch {
    return "Источник рынка сейчас недоступен. Попробуй чуть позже.";
  }
}

// A reference for the mint only. Never feed indicative prices to pool alerts.
async function mintQuote(token){
  const id="solana:"+token.mint;
  const {payload,stale}=await data("https://coins.llama.fi/prices/current/"+id);
  const quote=payload?.coins?.[id];
  const stamp=quote?.timestamp*1000;
  if(stale||!Number.isSafeInteger(stamp)||stamp>Date.now()+60000||Date.now()-stamp>1800000||
    !(marketNumber(quote.price)>0)||!(marketNumber(quote.confidence)>=0.7)) return "";
  return "\nСправочная цена токена вне пула · "+money(quote.price)+"\nDefiLlama · "+new Date(stamp).toISOString().slice(0,16).replace("T"," ")+" UTC";
}

async function indicativeQuote(token){
  // Price per mint only. No pool reserves, volume, alerts or implied liquidity.
  const ids=Object.values(tokens).map(t=>t.mint).join(",");
  try {
    const {payload,fetchedAt,stale}=await data("https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/"+ids);
    const price=marketNumber(payload?.data?.attributes?.token_prices?.[token.mint]);
    if(price>0 && !stale && Date.now()-fetchedAt<=freshMs)
      return "\nСправочная цена токена вне пула · "+money(price)+"\nGeckoTerminal · получено "+new Date(fetchedAt).toISOString().slice(0,16).replace("T"," ")+" UTC";
  } catch { /* Continue with independent mint reference. */ }
  return mintQuote(token).catch(()=>"");
}

// No chat data, third-party labels or dynamic URLs in the deployment artifact.
export async function collectPublicPools(){
  return (await Promise.all(Object.values(tokens).map(async token=>{
    try {
      const {pool,fetchedAt,source="GeckoTerminal",stale}=await displayedPool(undefined,token,true);
      const side=tokenSide(pool,token.mint),a=pool.attributes;
      if(stale||!side||!solanaAddress.test(a.address)||token.pool&&token.pool!==a.address)return;
      const price=marketNumber(a[side+"_token_price_usd"]);
      const reserve=marketNumber(a.reserve_in_usd),volume=marketNumber(a.volume_usd?.h24);
      if(!(price>0&&reserve>0))return;
      return {mint:token.mint,address:a.address,source,fetchedAt,price,reserve,volume};
    } catch { return; }
  }))).filter(Boolean);
}
export function sampleCard(rows,token,now=Date.now()){
  const row=rows.find(r=>r.mint===token.mint);
  if(!row||!solanaAddress.test(row.address)||token.pool&&token.pool!==row.address||
     !Number.isSafeInteger(row.fetchedAt)||row.fetchedAt>now||now-row.fetchedAt>=86400000||
     !(row.price>0&&row.reserve>0))return null;
  return [token.name+" · Solana · архивный снимок",
    "Текущие данные недоступны. Цифры на момент снимка.",
    row.source+" · "+new Date(row.fetchedAt).toISOString().slice(0,16).replace("T"," ")+" UTC",
    "Цена в пуле на тот момент: "+money(row.price),
    "Ликвидность: "+money(row.reserve),
    "Объём за предшествующие 24 ч: "+money(row.volume),
    "https://www.geckoterminal.com/ru/solana/pools/"+row.address].join("\n");
}

// Separate D1 binding. Partial feed failures must not erase the other quote.
// Save verified chain ratios separately; never invent USD prices or volume.
function validReserve(row,token,now){
  return row?.mint===token.mint&&knownReservePool(token.mint,row.address)&&
    Number.isFinite(row.base)&&row.base>0&&Number.isFinite(row.sol)&&row.sol>0&&
    Number.isSafeInteger(row.slot)&&row.slot>0&&Number.isSafeInteger(row.at)&&
    row.at<=now&&now-row.at<=1800000;
}
export async function storedReserve(db,token,now=Date.now()){
  if(!db)return null;
  try{
    const data=await db.prepare("SELECT rpc_fetched_at,rpc_payload FROM project_quote_health WHERE mint=?").bind(token.mint).first();
    const row=JSON.parse(data?.rpc_payload??"null");
    return row?.at===data?.rpc_fetched_at&&validReserve(row,token,now)?row:null;
  }catch{return null}
}

function hubSource(row, token) {
  return row?.mint===token.mint && knownReservePool(token.mint,row.address) &&
    (!token.pool || token.pool===row.address) && Number.isSafeInteger(row.fetchedAt) &&
    row.fetchedAt>0 && row.fetchedAt<=8640000000000000 &&
    Number.isFinite(row.price) && row.price>0 && Number.isFinite(row.reserve) && row.reserve>0 &&
    ["GeckoTerminal","DEX Screener","CoinGecko Onchain"].includes(row.source);
}

function newestQuote(rows, token, now) {
  let best, conflict=false;
  for(const row of rows) {
    if(!hubSource(row,token) || row.fetchedAt>now || now-row.fetchedAt>300000)continue;
    if(!best || row.fetchedAt>best.fetchedAt) {
      best=row;
      conflict=false;
    } else if(row.fetchedAt===best.fetchedAt && (row.price!==best.price || row.reserve!==best.reserve)) {
      conflict=true;
    }
  }
  return conflict ? null : best;
}

const readRows = async collect => {
  const rows=await Promise.resolve().then(collect).catch(()=>[]);
  return Array.isArray(rows) ? rows : [];
};

export async function refreshProjectQuotes(db,now,collect=collectPublicPools,chain=collect===collectPublicPools?reserveCards:async()=>[]){
  const rows=await readRows(collect);
  // Wall time must include provider failover, which can take over 30 seconds.
  now??=Date.now();
  let accepted=0, alreadyStored=0;
  let reserves;
  // A missing USD quote may need a slow RPC fallback. Persist the other
  // token independently, and share a single bounded diagnostic lookup.
  await Promise.all(Object.values(tokens).map(async token=>{
    const row=newestQuote(rows,token,now);
    let outcome="no_verified_usd";
    if(row){
      const compact={mint:row.mint,address:row.address,fetchedAt:row.fetchedAt,
        source:row.source.slice(0,64),price:row.price,reserve:row.reserve,
        volume:Number.isFinite(row.volume)?row.volume:null};
      let saved;
      try{saved=await db.prepare(`INSERT INTO project_quotes(mint,fetched_at,payload) VALUES(?,?,?)
        ON CONFLICT(mint) DO UPDATE SET fetched_at=excluded.fetched_at,payload=excluded.payload
        WHERE excluded.fetched_at>project_quotes.fetched_at`).bind(token.mint,row.fetchedAt,JSON.stringify(compact)).run();}
      catch{console.warn("market_quote_write_failed");}
      const changed=(saved?.meta?.changes??saved?.changes)===1;
      if(changed){
        accepted++;
        outcome="updated";
      } else if(saved) {
        // Concurrent ticks may observe the very same pair of snapshots.
        // Silence a duplicate alert only after checking the winning write.
        try {
          const stored=await db.prepare("SELECT fetched_at,payload FROM project_quotes WHERE mint=?")
            .bind(token.mint).first();
          const current=JSON.parse(stored.payload);
          if(hubSource(current,token) && current.fetchedAt===stored.fetched_at &&
             current.fetchedAt<=now && (current.fetchedAt>row.fetchedAt ||
               (current.fetchedAt===row.fetchedAt && current.price===row.price && current.reserve===row.reserve))){
            alreadyStored++;
            outcome="unchanged";
          }
        } catch { /* Missing or malformed data must still raise the incomplete-pair warning. */ }
      }
    }
    let rpc=null;
    if(outcome==="no_verified_usd"){
      reserves??=bounded(readRows(chain),8000).catch(()=>[]);
      const candidate=(await reserves).find(r=>validReserve(r,token,now+30000));
      if(candidate)rpc={mint:token.mint,address:candidate.address,base:candidate.base,sol:candidate.sol,slot:candidate.slot,at:candidate.at};
    }
    try{
      await db.prepare(`INSERT INTO project_quote_health(mint,attempted_at,outcome,rpc_fetched_at,rpc_payload) VALUES(?,?,?,?,?)
        ON CONFLICT(mint) DO UPDATE SET attempted_at=excluded.attempted_at,outcome=excluded.outcome,
        rpc_fetched_at=CASE WHEN excluded.rpc_fetched_at>coalesce(project_quote_health.rpc_fetched_at,0) THEN excluded.rpc_fetched_at ELSE project_quote_health.rpc_fetched_at END,
        rpc_payload=CASE WHEN excluded.rpc_fetched_at>coalesce(project_quote_health.rpc_fetched_at,0) THEN excluded.rpc_payload ELSE project_quote_health.rpc_payload END
        WHERE excluded.attempted_at>=project_quote_health.attempted_at`)
        .bind(token.mint,now,outcome,rpc?.at??null,rpc?JSON.stringify(rpc):null).run();
    }catch{console.warn("market_health_write_failed")}
  }));
  if(accepted+alreadyStored!==2)console.warn("incomplete_project_quotes",{accepted,alreadyStored});
  return accepted;
}
// The release runner has a separate network path. Its public snapshots can
// bridge an upstream outage at startup, never refresh themselves or override
// a live quote. No data comes from the request body.
export async function warmProjectQuotes(db,collect=collectPublicPools,backup=samples){
  const live=await readRows(collect),now=Date.now();
  const rows=[];
  let direct=0;
  for(const token of Object.values(tokens)){
    const current=newestQuote(live,token,now);
    const row=current??newestQuote(backup,token,now);
    if(current)direct++;
    if(row)rows.push(row);
  }
  const updated=await refreshProjectQuotes(db,now,async()=>rows);
  const status=await projectQuoteStatus(db);
  const hub=await hubQuotes(db,Date.now(),"ru");
  return {direct,backup:rows.length-direct,updated,fresh:status.filter(q=>q.state==="fresh").length,
    displayed:hub.split("\n").filter(line=>/^(ROBOTCYB|CICADAFARM)  \$[0-9]/.test(line)).length};
}

async function recentCard(db,token){
  if(!db)return null;
  try{
    const data=await bounded(db.prepare("SELECT fetched_at,payload FROM project_quotes WHERE mint=?").bind(token.mint).first(),700);
    if(!data)return null;
    const row=JSON.parse(data.payload),now=Date.now();
    if(!hubSource(row,token)||row.fetchedAt!==data.fetched_at||row.fetchedAt>now||now-row.fetchedAt>300000)return null;
    return [token.name+" · Solana", "Цена токена в пуле: "+money(row.price),
      "Ликвидность пула: "+money(row.reserve),"Объём пула за 24 ч: "+money(row.volume),
      "Источник: "+row.source+" · "+new Date(row.fetchedAt).toISOString().slice(0,16).replace("T"," ")+" UTC",
      "https://www.geckoterminal.com/ru/solana/pools/"+row.address].join("\n");
  }catch{return null}
}

export async function storedQuote(db,token,now=Date.now()){
  if(!db)return null;
  try{
    const data=await db.prepare("SELECT fetched_at,payload FROM project_quotes WHERE mint=?").bind(token.mint).first();
    if(!data)return null;
    const row=JSON.parse(data.payload);
    return row?.fetchedAt===data.fetched_at&&hubSource(row,token)?sampleCard([row],token,now):null;
  }catch{return null}
}

// An accepted stale snapshot is not a successful quote refresh.
export async function projectQuoteStatus(db,now=Date.now()){
  return Promise.all(Object.values(tokens).map(async token=>{
    if(!db)return {name:token.name,state:"disabled"};
    try{
      const data=await db.prepare("SELECT fetched_at,payload FROM project_quotes WHERE mint=?").bind(token.mint).first();
      let health={};
      try{
        const poll=await db.prepare("SELECT attempted_at,outcome FROM project_quote_health WHERE mint=?").bind(token.mint).first();
        if(poll&&Number.isSafeInteger(poll.attempted_at)&&poll.attempted_at<=now)health={attemptedAt:poll.attempted_at,outcome:poll.outcome};
        const rpc=await storedReserve(db,token,now);
        if(rpc)health.rpcAge=now-rpc.at;
      }catch{}
      if(!data)return {name:token.name,state:"missing",...health};
      const row=JSON.parse(data.payload);
      if(!hubSource(row,token)||row.fetchedAt!==data.fetched_at||row.fetchedAt>now)
        return {name:token.name,state:"invalid"};
      const age=now-row.fetchedAt;
      return {name:token.name,state:age<=300000?"fresh":age<86400000?"archival":"expired",age,...health};
    }catch{return {name:token.name,state:"unavailable"}}
  }));
}

// A single bounded cache read per menu. Never fan out to market providers
// from interactive navigation. Treat each stored snapshot independently.
export async function hubQuotes(db,now,language){
  const pair=Object.values(tokens);
  let rows=[];
  try{
    const result=await bounded(db.prepare("SELECT mint,fetched_at,payload FROM project_quotes WHERE mint IN (?,?)")
      .bind(...pair.map(t=>t.mint)).all(),700);
    if(Array.isArray(result?.results))rows=result.results;
  }catch{ /* A missing cache must not take down private navigation. */ }
  const lines=pair.map(token=>{
    const name=token.name.toUpperCase();
    try{
      const data=rows.find(r=>r?.mint===token.mint);
      if(data){
        const row=JSON.parse(data.payload);
        if(hubSource(row,token)&&row.fetchedAt===data.fetched_at&&row.fetchedAt<=now&&now-row.fetchedAt<=300000){
          return name+"  $"+Number(row.price.toPrecision(8))+" · "+new Date(row.fetchedAt).toISOString().slice(11,16)+" UTC";
        }
      }
    }catch{ /* Ignore corrupted payloads independently. */ }
    return name+"  —";
  });
  const title={ru:"Цены в USD за последние 5 минут",en:"USD prices from the last 5 minutes",zh:"最近 5 分钟的美元价格"};
  return [title[language]??title.en,...lines].join("\n");
}
