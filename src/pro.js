import {word,spreadsheet} from "./office.js";
import {everydayStore,parsePurchase,purchaseTitle} from "./everyday.js";
import {personalityStore} from "./personality.js";
import {stamp} from "./project-clock.js";
const ops="Операции RobotCYB",ledger="Учёт RobotCYB",day=86400000;
const norm=s=>s.trim().toLowerCase().replaceAll("ё","е").replace(/\s+/gu," ");
const rub=n=>(n/100).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
const money=s=>Math.round(Number(s.replace(",","."))*100);
const help=["Бизнес · только личный чат","Отчёт руководителя · Отчёт руководителя Excel","Сверка с Север · КП для Север","План выпуска яиц · План выпуска яиц остаток 20","Закупка до минимума","Партия: 450 шт; затраты 5600; цена 20","Прайсы: Иван 35 кг за 1225 доставка 150; Анна 40 кг за 1400 доставка 0","/orders · /stock · /watches"].join("\n");

function batch(m,render){
  const n=Number(m[1]),cost=money(m[2]),price=money(m[3]),revenue=n*price;
  if(!n||!price||!Number.isSafeInteger(revenue))return render("Проверь объём партии и цену.");
  return render(["Партия · "+n+" шт. При продаже всей партии","Затраты на единицу · "+rub(cost/n),"Выручка · "+rub(revenue),"Результат по указанным затратам · "+rub(revenue-cost),"Маржа · "+((revenue-cost)*100/revenue).toFixed(1)+"%","Покрытие затрат партии · "+Math.ceil(cost/price)+" шт.","Проверь, включены ли труд, упаковка и доставка. В кассу ничего не записано."].join("\n"));
}
function compare(s,render){
 const rows=s.split(";").map(x=>/^(.{1,40}?)\s+(\d{1,6}(?:[.,]\d{1,2})?)\s+(кг|шт|л)\s+за\s+(\d{1,8}(?:[.,]\d{1,2})?)\s+доставка\s+(\d{1,8}(?:[.,]\d{1,2})?)$/iu.exec(x.trim()));
 if(rows.length<2||rows.length>10||rows.some(m=>!m||!money(m[2])||!money(m[4])||norm(m[3])!==norm(rows[0][3])||norm(m[3])==="шт"&&money(m[2])%100))return render("Нужно 2–10 предложений в одной единице с доставкой, включая нулевую. Пример — /office.");
 const prices=rows.map(m=>({name:m[1],price:100*(money(m[4])+money(m[5]))/money(m[2])})).sort((a,b)=>a.price-b.price);
 return render(["С доставкой за 1 "+norm(rows[0][3]),...prices.map(x=>x.name+" · "+rub(x.price)),"Разница двух лучших цен · "+rub(prices[1].price-prices[0].price),"Сравнивай одинаковый товар и качество."].join("\n"));
}
export async function pro(db,owner,text,now,render,api){
 const cmd=norm(text);
 if(cmd==="/office")return render(help);
 const b=/^партия:\s*(\d{1,6}) шт; *затраты (\d{1,8}(?:[.,]\d{1,2})?); *цена (\d{1,7}(?:[.,]\d{1,2})?)$/u.exec(cmd);
 if(b)return batch(b,render);
 if(cmd.startsWith("прайсы:"))return compare(text.slice(text.indexOf(":")+1),render);
 const client=/^(сверка с|кп для)\s+(.{1,45})$/iu.exec(text);
 const eggs=/^план выпуска яиц(?: остаток (\d{1,7}))?$/u.exec(cmd);
 if(!client&&!eggs&&!["отчет руководителя","отчет руководителя excel","закупка до минимума"].includes(cmd))return false;
 if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
 const zone=await everydayStore(db).timezone(owner);
 const {results}=await db.prepare("SELECT title,content,created_at FROM everyday_items WHERE owner_id=? AND kind='note' AND state='saved' AND title IN (?,?,?) AND created_at<=? ORDER BY created_at DESC,message_id DESC LIMIT 5001").bind(owner,ops,ledger,purchaseTitle,now).all();
 if(results.length>5000)return render("Более 5000 операций. Частичный итог не рассчитан — /export_data.");
 let income=0,expense=0,purchases=0,eggCount=0,demand=0,unknown=0,skipped=0;
 const orders=[],debts=new Map(),stock=new Map(),days=new Set();
 const matches=v=>!client||norm(v||"")===norm(client[2]);
 for(const row of results){
   const recent=row.created_at>now-30*day;
   if(row.title===purchaseTitle){
     if(!recent)continue;
     const p=parsePurchase(row.content);
     if(!p){skipped++;continue;}
     if(matches(p.supplier))purchases+=p.total;
     continue;
   }
   let e;
   try{e=JSON.parse(row.content);}catch{skipped++;continue;}
   if(e?.type==="apiary")continue;
   if(!e||!Number.isSafeInteger(e.value)||e.value<0){skipped++;continue;}
   if(row.title===ops){
     if(e.type==="order"&&matches(e.customer)){
       orders.push({...e,at:row.created_at});
       if(!e.done){
         const q=/^(\d{1,7})\s+(яиц|яйца|яйцо|(?:десятков|десятка|десяток)\s+яиц)$/iu.exec(e.description.trim());
         if(q)demand+=Number(q[1])*(/^де/iu.test(q[2])?10:1);
         else if(/яиц|яйц|десятк/iu.test(e.description))unknown++;
       }
     }
     if(recent&&e.type==="yield"&&e.label==="яйца"){eggCount+=e.value/100;days.add(stamp(row.created_at,zone).split(",")[0]);}
     continue;
   }
   if(recent&&e.type==="доход")income+=e.value;
   if(recent&&e.type==="расход")expense+=e.value;
   if(["мне должны","мне вернули","я должен","вернул"].includes(e.type)&&matches(e.label)){
     const key=(e.type.startsWith("мне")?"вход ":"выход ")+norm(e.label);
     debts.set(key,(debts.get(key)||0)+(e.type.includes("вернул")?-1:1)*e.value);
   }
   if(e.unit&&["минимум","приход","списать"].includes(e.type)){
     const key=e.label+" · "+e.unit,entry=stock.get(key)||{balance:0};
     if(e.type==="минимум")entry.min??=e.value;
     else entry.balance+=e.type==="приход"?e.value:-e.value;
     stock.set(key,entry);
   }
 }
 if(skipped)return render("Есть нераспознанные суммы или операции ("+skipped+"). Проверь /export_data перед расчётом.");
 const open=orders.filter(o=>!o.done),unpaid=orders.filter(o=>!o.paid&&o.done);
 const total=list=>list.reduce((s,x)=>s+x.value,0);
 const balance=prefix=>[...debts].reduce((s,[k,v])=>s+(k.startsWith(prefix)&&v>0?v:0),0);
 const needs=[...stock].filter(([,s])=>s.balance<0||s.min>s.balance).map(([key,s])=>key+" · "+(s.balance<0?"сверь отрицательный остаток":"докупить "+((s.min-s.balance)/100).toLocaleString("ru-RU")));
 const send=(document,caption)=>api("sendDocument",{chat_id:owner,document,caption});
 if(cmd==="закупка до минимума")return render(needs.length?["К закупке по заданным минимумам",...needs.slice(0,18),needs.length>18?"Остальные — в отчёте Excel.":""].join("\n").slice(0,3900):"Нет выявленного дефицита. Проверь наличие минимумов · /stock.");
 if(eggs){
   const need=Math.max(0,demand-Number(eggs[1]||0));
   return render(["План выпуска · яйца","Не выдано по заказам · "+demand+" шт.","Остаток · "+(eggs[1]??"не указан, принят за 0"),"Нужно произвести · "+need+" шт.",unknown?"Заказов с неясным количеством вне расчёта · "+unknown:"","За 30 суток записано "+eggCount+" яиц, дней с записями — "+days.size,need&&days.size>=7&&eggCount>0?"При среднем выпуске за день с записью потребуется около "+Math.ceil(need*days.size/eggCount)+" производственных дней.":need?"Для оценки срока нужны записи за 7 разных дней.":""].filter(Boolean).join("\n"));
 }
 if(client&&norm(client[1])==="кп для"){
   if(!open.length)return render("Нет невыданных заказов для этого клиента.");
   if(open.some(o=>o.paid))return render("Есть оплаченные позиции. Уточни состав предложения в /orders.");
   if(open.length>50)return render("Для одного документа выбери клиента с числом открытых заказов до 50.");
   return send(word(["Коммерческое предложение · черновик",client[2],stamp(now,zone),...open.map((o,i)=>(i+1)+". "+o.description+" — "+rub(o.value)),"Всего · "+rub(total(open)),"Срок, доставка и условия оплаты подлежат согласованию."].join("\n")),"Проверь перед отправкой. Клиенту ничего не отправлено.");
 }
 if(client&&!orders.length&&!debts.size&&!purchases)return render("По этому имени нет заказов, долгов или покупок за выбранный период. Проверь написание.");
 const metrics=[["В работе, заказов",open.length],["В работе, ₽",total(open)/100],["Выдано без отметки оплаты, ₽",total(unpaid)/100],["Мне должны, ₽",balance("вход ")/100],["Я должен, ₽",balance("выход ")/100],["Покупки за 30 суток, ₽",purchases/100]];
 if(!client)metrics.push(["Доходы кассы за 30 суток, ₽",income/100],["Расходы кассы за 30 суток, ₽",expense/100],["Разница по кассе, ₽",(income-expense)/100]);
 const note="Покупки указаны отдельно от кассы. Заказы и долги могут пересекаться. Не складывай их.";
 const audit=[...debts.values()].some(x=>x<0)?"Есть возвраты сверх записанного долга. Проверь /business.":"";
 const heading=(client?"Сверка · "+client[2]:"Отчёт руководителя")+" · "+stamp(now,zone);
 if(cmd.endsWith(" excel")&&!client)return send(spreadsheet([[heading,"Значение"],...metrics,[note,audit],["Клиент","Заказ","Сумма, ₽","Выдан","Оплачен"],...orders.map(o=>[o.customer,o.description,o.value/100,o.done?"да":"нет",o.paid?"да":"нет"]),["Долги и возвраты","Остаток, ₽"],...[...debts].map(([k,v])=>[k,v/100]),["Склад","Остаток","Минимум"],...[...stock].map(([k,v])=>[k,v.balance/100,v.min==null?"":v.min/100])]),"Управленческий отчёт · "+zone);
 return render([heading,...metrics.map(([k,v])=>k+" · "+v.toLocaleString("ru-RU")),audit,note,...(client?orders.slice(0,5).map(o=>o.description+" · "+rub(o.value)+" · "+(o.done?"выдан":"в работе")+" · "+(o.paid?"оплачен":"ждёт оплаты")):needs.slice(0,4)),unpaid.length?"Проверь оплату выданных заказов · /orders":""].filter(Boolean).join("\n").slice(0,3900));
}