import { agenda } from "./agenda.js";
import { report } from "./business.js";
import { everydayStore, parsePurchase, purchaseTitle } from "./everyday.js";
import { insights } from "./insights.js";
import { personalityStore } from "./personality.js";

const rub = n => (n/100).toLocaleString("ru-RU")+" ₽";
const key = s => s.trim().toLowerCase().replace(/ё/gu,"е").replace(/\s+/gu," ");

export async function priceChanges(db,owner,now,query="") {
  const {results}=await db.prepare(`SELECT title,content,created_at FROM everyday_items
    WHERE owner_id=? AND kind='note' AND (title=? OR substr(lower(title),1,3) IN ('куп','Куп','КУП')) AND state='saved' AND created_at<=?
    ORDER BY created_at DESC,message_id DESC LIMIT 300`).bind(owner,purchaseTitle,now).all();
  const zone=await everydayStore(db).timezone(owner);
  const date=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,dateStyle:"short"});

  const groups=new Map();
  for(const row of results){
    if(row.title!==purchaseTitle && !/^купил[аи]?\s+/iu.test(row.content)) continue;
    const p=parsePurchase(row.content.replace(/^купил[аи]?\s+/iu,""));
    if(!p?.kg || !p.unitPrice) continue;
    const name=key(p.item.replace(/^\d+(?:[,.]\d+)?\s+кг\s+/iu,""));
    if(!name || /^\d/u.test(name) || (query && !name.includes(key(query).replace(/(?:ица|ицы|ицу)$/u,"иц")))) continue;
    const group=groups.get(name)??[];
    if(group.length<2) group.push({price:p.unitPrice,date:date.format(row.created_at),source:row.content});
    groups.set(name,group);
  }
  const lines=[];
  for(const [name,[last,prev]] of groups){
    if(!prev && !query) continue;
    const diff=prev ? last.price-prev.price : 0;
    const percent=prev ? (100*diff/prev.price).toLocaleString("ru-RU",{maximumFractionDigits:1}) : "";
    lines.push(name.slice(0,65)+" · "+(prev ? prev.date+" "+rub(prev.price)+" → " : "")+last.date+" "+rub(last.price)+"/кг"+
      (prev ? " ("+(diff>0?"+":"")+percent+"%)" : " · одна покупка")+
      (query ? "\n"+[last,prev].filter(Boolean).map(r=>"• "+r.source.slice(0,120)).join("\n") : ""));
    if(lines.length>=5) break;
  }
  return lines;
}

export async function attention(db,owner,now) {
  const result=await db.prepare(`SELECT count(*) AS n FROM everyday_items WHERE owner_id=? AND kind='note'
    AND title='Операции RobotCYB' AND state='saved' AND created_at<=?
    AND CASE WHEN json_valid(content) THEN json_extract(content,'$.type')='order'
      AND (NOT json_extract(content,'$.paid') OR NOT json_extract(content,'$.done')) END`).bind(owner,now).first();
  const lines=[];
  if(result.n) lines.push("Ждут оплаты или выдачи — "+result.n+" · /orders");
  const stock=await report(db,owner,"что докупить",now);
  if(!/^(Задай запас|По заданным минимумам)/u.test(stock)) {
    const rows=stock.split("\n");
    lines.push(...rows.slice(0,3).map(s=>s.slice(0,130)));
    if(rows.length>3) lines.push("Весь список — «Что докупить».");
  }
  return lines;
}

export async function review(db,owner,text,now,render) {
  const prices=/^(?:\/prices|история цен|как изменились цены)(?:\s+(?:на\s+)?([^?!]{1,70}))?[?!]*$/iu.exec(text);
  if(!prices && !/^(?:\/review|как у меня дела|что требует внимания|обзор дня|как идут мои дела)[?!.]*$/iu.test(text)) return false;
  if((await personalityStore(db).read(owner)).memoryPaused) return render("Память на паузе. Настройки — /profile.");
  if(prices) {
    const rows=await priceChanges(db,owner,now,prices[1]);
    return render(["Цены за кг · до 300 записей. Заметки о ценах не меняют расходы.",...(rows.length?rows:["Нет сопоставимых записей. Сохрани две покупки в кг с одинаковым названием товара."])].join("\n\n"));
  }
  const plan=await Promise.allSettled([agenda(db,owner,now)]);
  const sections=plan.concat(await Promise.allSettled([insights(db,owner,now),attention(db,owner,now),priceChanges(db,owner,now)]));
  const lines=["Обзор дня · по твоим записям"];
  const labels=["План","Дела и расходы","Заказы и запасы","Цены за кг · /prices"];
  sections.forEach(({status,value},i)=>{
    if(status==="rejected") { lines.push("Не удалось загрузить раздел «"+labels[i]+"»."); return; }
    const rows=i===0 ? value.split("\n").slice(1).filter(s=>!s.startsWith("Учитываю")&&!s.startsWith("• ")).slice(0,3) : value;
    if(rows.length) lines.push(labels[i]+"\n"+rows.slice(0,i===3?2:5).join("\n").slice(0,760));
  });
  return render(lines.concat("Расписание /plan · Обещания /waiting · Подсказки /insights").join("\n\n"));
}
