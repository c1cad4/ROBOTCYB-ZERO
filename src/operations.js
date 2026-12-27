import { everydayStore, parsePurchase, purchaseTitle } from "./everyday.js";
import { stamp } from "./project-clock.js";

const book="Операции RobotCYB";
const ledger="Учёт RobotCYB";
const button=(text,callback_data)=>({text,callback_data});
const rub=n=>(n/100).toLocaleString("ru-RU")+" ₽";
const number=s=>Math.round(Number(s.replace(",","."))*100);
const scope="owner_id=? AND kind='note' AND title=? AND state='saved'";
const orderHelp="Создай запись сообщением «Заказ Север: 30 яиц за 600». Сумма за весь заказ. Отметки об оплате ведутся отдельно от кассы.";
const farmHelp="«Поголовье куры 20» · «Ферма: собрал 15 яиц» · «Пасека: осмотр улья 2» · «Ферма: собрал 3 кг мёда».";
function orderLine(e) {
  return e.customer+" · "+e.description+" · "+rub(e.value)+" · "+(e.paid?"оплачен":"ждёт оплаты")+" · "+(e.done?"выдан":"в работе");
}
function orderButtons(id,e) {
  return [button(e.paid?"Снять оплату":"Оплачен","ops:"+(e.paid?"unpay":"pay")+":"+id),
    button(e.done?"В работу":"Выдан","ops:"+(e.done?"reopen":"finish")+":"+id)];
}
function card(id,e,render) {
  return render(orderLine(e)+"\nОтметки не переводят деньги и не меняют баланс.",[orderButtons(id,e),[button("Все заказы","ops:list"),button("Отменить запись","ops:void:"+id)]]);
}
async function orders(db,owner,render,page=0) {
  const {results}=await db.prepare(`SELECT id,content FROM everyday_items WHERE ${scope}
    AND CASE WHEN json_valid(content) THEN json_extract(content,'$.type') END='order'
    ORDER BY created_at DESC,message_id DESC LIMIT 9 OFFSET ?`).bind(owner,book,page*8).all();
  const lines=["Мои заказы"], rows=[];
  for(const [i,row] of results.slice(0,8).entries()) {
    const e=JSON.parse(row.content);
    lines.push((i+1)+". "+orderLine(e));
    rows.push([button("№"+(i+1)+" · "+e.customer,"ops:open:"+row.id)]);
  }
  const nav=[];
  if(page) nav.push(button("Назад","ops:list:"+(page-1)));
  if(results.length>8) nav.push(button("Далее","ops:list:"+(page+1)));
  if(nav.length) rows.push(nav);
  return render([...lines,orderHelp].join("\n"),rows);
}
export async function operationAction(db,owner,data,render) {
  const [,op,id]=data.split(":");
  if(op==="list") return orders(db,owner,render,Number(id)||0);
  const where=scope+" AND id=? AND json_valid(content)";
  if(op==="void") {
    const result=await db.prepare(`UPDATE everyday_items SET state='sent' WHERE ${where}`).bind(owner,book,id).run();
    return render(result.meta.changes?"Запись отменена.":"Нет активной записи.");
  }
  const order=where+" AND json_extract(content,'$.type')='order'";
  const change={pay:["$.paid",1],unpay:["$.paid",0],finish:["$.done",1],reopen:["$.done",0]}[op];
  if(change) await db.prepare(`UPDATE everyday_items SET content=json_set(content,?,?) WHERE ${order}`).bind(...change,owner,book,id).run();
  const item=await db.prepare(`SELECT content FROM everyday_items WHERE ${order}`).bind(owner,book,id).first();
  return item ? card(id,JSON.parse(item.content),render) : render("Заказ недоступен.");
}

async function farm(db,owner,now,render) {
  const {results}=await db.prepare(`SELECT content,created_at FROM everyday_items WHERE ${scope}
    AND CASE WHEN json_valid(content) THEN json_extract(content,'$.type') END IN ('count','yield','apiary')
    ORDER BY created_at DESC,message_id DESC LIMIT 1001`).bind(owner,book).all();
  const counts=new Map(),products=new Map(),notes=[];
  const zone=await everydayStore(db).timezone(owner);
  for(const row of results.slice(0,1000)) {
    const e=JSON.parse(row.content);
    if(e.type==="count" && !counts.has(e.label)) counts.set(e.label,e.value);
    if(row.created_at<=now-7*86400000) continue;
    if(e.type==="yield") products.set(e.label,(products.get(e.label)??0)+e.value);
    if(e.type==="apiary" && notes.length<3) notes.push(stamp(row.created_at,zone)+" · "+e.label.slice(0,200));
  }
  const list=map=>[...map].slice(0,12).map(([k,v])=>k+" — "+(v/100).toLocaleString("ru-RU")).join("\n")||"Пока нет записей.";
  return render(["Хозяйство · последние замеры",list(counts),"Собрано за 7 суток",list(products),"Пасека · последние записи за 7 суток",...notes,
    results.length>1000||counts.size>12||products.size>12?"Показана часть данных по последним 1000 операциям.":"",farmHelp].filter(Boolean).join("\n"));
}

function cell(value) {
  const s=String(value).replace(/[\r\n\t]/gu," ");
  return '"'+(/^[\s\uFEFF]*[=+@-]/u.test(s)?"'":"")+s.replaceAll('"','""')+'"';
}
async function exportCash(db,owner,now,api,render) {
  const {results}=await db.prepare(`SELECT created_at,title,content FROM everyday_items WHERE owner_id=?
    AND kind='note' AND state='saved' AND title IN (?,?) AND created_at BETWEEN ? AND ?
    ORDER BY created_at,message_id LIMIT 5001`).bind(owner,ledger,purchaseTitle,now-30*86400000,now).all();
  if(results.length>5000) return render("Больше 5000 строк. Для полной истории используй /export_data.");
  const zone=await everydayStore(db).timezone(owner);
  const lines=[["Дата · "+zone,"Тип","Описание","Сумма, ₽"]];
  for(const row of results) {
    if(row.title===purchaseTitle) {
      const p=parsePurchase(row.content);
      if(!p) return render("Проверь сумму покупки перед выгрузкой.");
      lines.push([stamp(row.created_at,zone),"покупка",row.content,p.total]);
    } else {
      const e=JSON.parse(row.content);
      if(["доход","расход"].includes(e.type)) lines.push([stamp(row.created_at,zone),e.type,e.label,e.value]);
    }
  }
  if(lines.length===1) return render("За 30 суток нет доходов, расходов или покупок.");
  const csv=lines.map((r,i)=>r.map((v,j)=>cell(i && j===3?(v/100).toFixed(2).replace(".",","):v)).join(";")).join("\r\n");
  await api("sendDocument",{chat_id:owner,document:new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}),caption:"Касса · последние 30 суток. Суммы положительные, направление указано в столбце «Тип»."});
  return true;
}

export async function operations(db,message,text,now,render,api) {
  const owner=message.from.id;
  if(/^(?:\/orders|мои заказы)$/iu.test(text)) return orders(db,owner,render);
  if(/^(?:\/farm|моё хозяйство|отчёт фермы)$/iu.test(text)) return farm(db,owner,now,render);
  if(/^(?:\/csv|выгрузи кассу)$/iu.test(text)) return exportCash(db,owner,now,api,render);
  const order=/^заказ\s+([^:\n]{1,45}):\s*(.{1,140})\s+за\s+(\d{1,9}(?:[.,]\d{1,2})?)\s*(?:₽|руб\.?)?$/iu.exec(text);
  const count=/^поголовье\s+(.{1,45})\s+(\d{1,7})$/iu.exec(text);
  const yieldRow=/^ферма:\s*собрал[аи]?\s+(\d{1,7}(?:[.,]\d{1,2})?)\s+(яиц|яйца|яйцо|(?:кг|л|шт) .{1,40})[.!]?$/iu.exec(text);
  const note=/^пасека:\s*(.{1,350})$/iu.exec(text);
  let e;
  if(order) e={type:"order",customer:order[1].trim(),description:order[2],value:number(order[3]),paid:0,done:0};
  else if(count) e={type:"count",label:count[1].trim().toLowerCase(),value:number(count[2])};
  else if(yieldRow) e={type:"yield",label:/^я/iu.test(yieldRow[2])?"яйца":yieldRow[2].toLowerCase(),value:number(yieldRow[1])};
  else if(note) e={type:"apiary",label:note[1]};
  else return false;
  if(e.type==="yield" && (e.label==="яйца" || e.label.startsWith("шт ")) && e.value%100) return render("Укажи целое число штук.");
  const items=everydayStore(db);
  const row=await items.draft(owner,message.message_id,"note",book,JSON.stringify(e),now);
  if(row.title!==book || row.state!=="draft") return true;
  if(!await items.save(owner,row.id,now)) return render("Не получилось сохранить запись.");
  if(order) return card(row.id,e,render);
  return render("Записал · "+e.label+(e.value!=null?" — "+e.value/100:"")+"\nОтчёт — /farm",[[button("Отменить запись","ops:void:"+row.id)]]);
}
