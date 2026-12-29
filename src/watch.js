import {location,pageURL,pageData,temperature,triggered} from "./radar.js";
import { internetReply } from "./internet.js";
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

const publicTopic=/^[\p{L}\p{N} .,-]{2,70}$/u;
async function headlines(topic) {
  const feed=await internetReply("новости "+topic);
  const items=feed?.split("\n\n").slice(1).map(block=>block.split("\n"))
    .filter(([name,url])=>name && /^https:\/\/news\.google\.com\//u.test(url))??[];
  if(!items.length) throw Error("No news");
  return items;
}

async function snapshot(item) {
  const endpoint = item.repo ? "https://api.github.com/repos/" + item.repo + "/commits?per_page=1" : item.url;
  const response = await fetch(endpoint, { redirect: "manual", signal: AbortSignal.timeout(6000),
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
  const match = /^следи за (ценой|репозиторием) (https:\/\/\S{1,400})(?: ниже (\d{1,9}(?:[.,]\d{1,2})?)\s*(?:₽|руб\.?)?)?$/iu.exec(text);
  const news=/^следи за новостями[: ]+(.+)$/iu.exec(text);
  const climate=/^следи за температурой (.{2,55}) (ниже|выше) ([+-]?\d{1,2}(?:[.,]\d)?)\s*(?:°[CС]?)?$/iu.exec(text);
  const page=/^следи за страницей (https:\/\/\S+)$/iu.exec(text);
  if (!match && !news && !climate && !page && text !== "/watches") return false;
  const rows = (await db.prepare(`SELECT id,content FROM everyday_items WHERE owner_id = ? AND title = ?
    AND kind = 'note' AND state = 'saved'`).bind(owner,title).all()).results;
  if (!match && !news && !climate && !page) {
    if (!rows.length) return render("Нет наблюдений. Напиши «Следи за репозиторием https://github.com/cyberia-to/cyber» или «Следи за ценой» со ссылкой на товар DNS, М.Видео или Ozon.");
    for (const row of rows) {
      const w=JSON.parse(row.content);
      await render(w.url+(w.below?" · ниже "+w.below+" ₽ · последняя цена "+w.last+" ₽":""),[[stop(row.id)]]);
    }
    return true;
  }
  let item;
  if(climate){
    const direction=climate[2].toLowerCase(),limit=Number(climate[3].replace(",","."));
    try{
      const place=await location(climate[1].trim());
      item={place,direction,limit,url:"Погода · "+place.label+" · "+direction+" "+limit+" °C"};
    }catch{return render("Не удалось найти город. Пример — «Следи за температурой Пластун ниже -15».");}
  }else if(page){
    try{item={page:true,url:pageURL(page[1])};}catch{return render("Адрес не поддерживается. Пример — «Следи за страницей https://robotcyb.ai/».");}
  }else if(news){
    const topic=news[1].trim().toLowerCase();
    if(!publicTopic.test(topic)||/\d{6}|секрет|парол/iu.test(topic)) return render("Укажи публичную тему до 70 символов без личных данных. Запрос отправляется в Google Новости.");
    item={topic,url:"Новости · "+topic};
  } else try {
    item = target(match[2]);
    if(match[3]){
      item.below=Number(match[3].replace(",","."));
      if(item.repo||!item.below)return render("Укажи ссылку на товар и положительный порог в рублях.");
    }
    if (Boolean(item.repo) !== (match[1].toLowerCase() === "репозиторием")) throw Error("wrong kind");
  } catch { return render("Поддерживаю публичные репозитории GitHub и прямые ссылки на товары DNS, М.Видео и Ozon."); }
  if (rows.some(row => JSON.parse(row.content).url === item.url)) return render("Уже слежу. Управление — /watches.");
  if (rows.length >= 5) return render("Лимит — пять наблюдений. Управление — /watches.");
  try {
    if(item.topic) item.seen=(await headlines(item.topic)).map(([name])=>name);
    else if(item.page)item.last=(await pageData(item.url)).hash;
    else if(item.place)item.last=await temperature(item.place);
    else item.last=await snapshot(item);
  }
  catch { return render(item.place||item.page?"Источник недоступен. Наблюдение не создано.":item.topic?"Нет доступных заголовков. Наблюдение не создано.":"Не удалось подтвердить цену в рублях или последний коммит. Наблюдение не создано."); }
  const id = crypto.randomUUID();
  const result = await db.prepare(`INSERT OR IGNORE INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at,due_at)
    SELECT ?,?,?,'note',?,?,'saved',?,? WHERE NOT EXISTS (SELECT 1 FROM everyday_items
    WHERE owner_id=? AND kind='note' AND title=? AND state='saved' AND json_extract(content,'$.url')=?)`)
    .bind(id,owner,messageId,title,JSON.stringify(item),now,now+3600000,owner,title,item.url).run();
  if (!result.meta.changes) return render("Проверь список наблюдений — /watches.");
  if(item.page)return render("Сравниваю текст страницы раз в час. Сообщу об изменении. /watches",[[stop(id)]]);
  if(item.place)return render(item.url+" · сейчас "+item.last+" °C. Проверяю Open-Meteo раз в час. Оповещу при новом пересечении порога. /watches",[[stop(id)]]);
  if(item.topic) return render("Google Новости · "+item.topic+"\nРаз в час сравниваю три верхних заголовка. Пришлю до двух новых за проверку. Управление — /watches.",[[stop(id)]]);
  if(item.below)return render("Сейчас "+item.last+" ₽. "+(item.last<item.below?"Цена уже ниже порога. ":"")+"Проверяю раз в час. Напишу при переходе ниже "+item.below+" ₽.",[[stop(id)]]);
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
  const reads=new Map();
  function once(key,fetcher){
    if(!reads.has(key))reads.set(key,fetcher());
    return reads.get(key);
  }
  await Promise.allSettled(rows.map(async row => {
    const claim = await db.prepare("UPDATE everyday_items SET due_at=? WHERE id=? AND due_at<=?")
      .bind(now+3600000,row.id,now).run();
    if (!claim.meta.changes || !access.includes(String(row.owner_id))) return;
    const saved = JSON.parse(row.content);
    const commit=async data=>db.prepare("UPDATE everyday_items SET content=? WHERE owner_id=? AND id=? AND title=? AND state='saved' AND due_at=?")
      .bind(JSON.stringify({...data,checked:now,failures:0}),row.owner_id,row.id,title,now+3600000).run();
    try {
      if(saved.topic && publicTopic.test(saved.topic)){
        const items=await once("news:"+saved.topic,()=>headlines(saved.topic));
        const seen=new Set(saved.seen);
        const fresh=items.filter(([name])=>{
          if(seen.has(name)) return false;
          seen.add(name);
          return true;
        }).slice(0,2);
        if(!fresh.length) return await commit(saved);
        if(!await db.prepare("SELECT id FROM everyday_items WHERE id=? AND owner_id=? AND state='saved' AND title=?").bind(row.id,row.owner_id,title).first()) return;
        await api("sendMessage",{chat_id:row.owner_id,text:saved.url+" · Google Новости\n\n"+fresh.map(x=>x.join("\n")).join("\n\n"),reply_markup:{inline_keyboard:[[stop(row.id)]]}});
        saved.seen=[...saved.seen,...fresh.map(([name])=>name)].slice(-30);
        await commit(saved);
        return;
      }
      if(saved.page||saved.place){
        const value=saved.page?await once("page:"+saved.url,()=>pageData(saved.url).then(p=>p.hash)):
          await once("weather:"+saved.place.lat+","+saved.place.lon,()=>temperature(saved.place));
        const notify=saved.page?value!==saved.last:!triggered(saved,saved.last)&&triggered(saved,value);
        if(notify&&await db.prepare("SELECT id FROM everyday_items WHERE id=? AND owner_id=? AND state='saved' AND due_at=?").bind(row.id,row.owner_id,now+3600000).first()){
          const text=saved.page?"Изменился текст страницы · "+saved.url:saved.url+"\n"+saved.last+" → "+value+" °C · https://open-meteo.com/";
          await api("sendMessage",{chat_id:row.owner_id,text,reply_markup:{inline_keyboard:[[stop(row.id)]]}});
        }
        return await commit({...saved,last:value});
      }
      const item = target(saved.url);
      const current = await once(item.url,()=>snapshot(item));
      if(saved.below && !(saved.last>=saved.below && current<saved.below))return await commit({...saved,last:current});
      if (current === saved.last) return await commit(saved);
      if (!await db.prepare("SELECT id FROM everyday_items WHERE id=?").bind(row.id).first()) return;
      const text = item.repo ? "Новый коммит · " + item.repo + "\nhttps://github.com/" + item.repo + "/commit/" + current
        : (saved.below?"Цена ниже "+saved.below+" ₽ · ":"Цена изменилась: ") + saved.last + " → " + current + " ₽\n" + item.url;
      await api("sendMessage", { chat_id: row.owner_id, text, reply_markup: { inline_keyboard: [[stop(row.id)]] } });
      await commit({...saved,last:current});
    } catch {
      const failures=Math.min(10,(saved.failures??0)+1);
      await db.prepare("UPDATE everyday_items SET content=?,due_at=? WHERE id=? AND owner_id=? AND title=? AND state='saved' AND due_at=?")
        .bind(JSON.stringify({...saved,failures}),now+Math.min(12,2**(failures-1))*3600000,row.id,row.owner_id,title,now+3600000).run();
      console.warn("watch_check_failed");
    }
  }));
}
