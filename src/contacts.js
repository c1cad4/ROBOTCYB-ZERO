import { everydayStore, parsePurchase, purchaseTitle, purchaseSummary } from "./everyday.js";
import { followupTitle, offerFollowup } from "./followups.js";

export const noteTitle = "Условия поставщика RobotCYB";
const key = s => s.trim().replace(/\s+/gu," ").toLowerCase();
const rub = n => (n/100).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
const button = (text,callback_data) => ({text,callback_data});
const help = [
  "Используй одно название во всех записях.",
  "«Условия Север: доставка 300 ₽ от пяти мешков»",
  "«Купил 40 кг пшеницы за 1350 у Север, запиши»",
  "«На контроль Север: завтра в 12:30 пришлю цену»",
  "Или ответь на пересланное обещание словами «На контроль Север».",
  "«Поставщик Север» · «Кому пора написать?»",
].join("\n");

export function decode(row) {
  if(row.title===purchaseTitle) {
    const purchase=parsePurchase(row.content);
    if(!purchase?.supplier) return null;
    return { ...row, name:purchase.supplier, purchase };
  }
  if(row.title===followupTitle) {
    const match=/^Проверь, пришёл ли ответ\. Обещание собеседника: \[([^\]\n]{1,60})\] ([\s\S]+)$/u.exec(row.content);
    return match ? {...row,name:match[1],promise:match[2]} : null;
  }
  try {
    const {name,terms}=JSON.parse(row.content);
    if(typeof name==="string" && typeof terms==="string") return {...row,name,terms};
  } catch { /* An ordinary note may have the same title. */ }
  return null;
}

function changes(rows) {
  const latest=new Map(), lines=[];
  for(const {purchase:p} of rows) {
    if(!p?.kg || !Number.isSafeInteger(p.unitPrice) || p.unitPrice<=0) continue;
    const product=key(p.item.replace(/^\d+(?:[,.]\d+)?\s+кг\s+/iu,""));
    if(!product || product===key(p.item)) continue;
    if(!latest.has(product)) { latest.set(product,p.unitPrice); continue; }
    const last=latest.get(product);
    if(!last) continue;
    const diff=last-p.unitPrice;
    lines.push(product.slice(0,55)+" · "+rub(p.unitPrice)+" → "+rub(last)+"/кг · "+
      (diff===0?"без изменений":(diff>0?"дороже":"дешевле")+" на "+rub(Math.abs(diff))+"/кг"));
    latest.set(product,null);
    if(lines.length===3) break;
  }
  return lines;
}

function actions(rows,now) {
  return rows.map((r,i)=>[
    ...(r.due_at<=now ? [button("Черновик №"+(i+1),"watchdraft:"+r.id)] : []),
    button("Ответ получен №"+(i+1),"watchclose:"+r.id),
  ]);
}

export async function contactView(db,owner,now,render,{name,id,dueOnly=false,page=0}={}) {
  const vars=[owner,purchaseTitle,noteTitle,followupTitle];
  const where=`owner_id=? AND ((kind='note' AND title IN (?,?) AND state='saved')
    OR (kind='reminder' AND title=? AND state IN ('saved','sent')))`;
  if(id) {
    const row=await db.prepare("SELECT title,content FROM everyday_items WHERE "+where+" AND id=?").bind(...vars,id).first();
    name=row && decode(row)?.name;
    if(!name) return render("Запись недоступна. Обнови /contacts.");
  }
  const {results}=await db.prepare(`SELECT id,title,content,due_at,created_at FROM everyday_items WHERE ${where}
    ${dueOnly?"AND kind='reminder' AND due_at<=?":""}
    ORDER BY ${dueOnly?"due_at ASC":"created_at DESC"},message_id DESC LIMIT 1001`)
    .bind(...vars,...(dueOnly?[now]:[])).all();
  const truncated=results.length>1000;
  const rows=results.slice(0,1000).map(decode).filter(Boolean);
  const zone=await everydayStore(db).timezone(owner);
  const date=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,dateStyle:"short"});
  const stamp=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,dateStyle:"short",timeStyle:"short"});
  const limited=truncated?"\nВыборка ограничена 1000 записями.":"";
  const waiting=r=>r.promise && r.due_at!=null;
  const describe=(r,i)=>(i+1)+". "+r.name.slice(0,60)+" · "+stamp.format(r.due_at)+" · "+r.promise.slice(0,140);
  if(dueOnly) {
    const due=rows.slice(0,8);
    return render((due.length ? ["Пора уточнить · "+zone,...due.map(describe),
      "Открытых с истёкшим сроком — "+rows.length+". Сообщения отправляешь сам."].join("\n")
      : "Нет именных обещаний с истёкшим сроком. Все ожидания — /waiting.")+limited,actions(due,now));
  }
  if(!name) {
    const contacts=new Map();
    for(const row of rows) if(!contacts.has(key(row.name))) contacts.set(key(row.name),row);
    const list=[...contacts.values()].slice(page*8,page*8+8);
    const buttons=list.map(r=>[button(r.name.slice(0,55),"contact:"+r.id)]);
    const nav=[];
    if(page) nav.push(button("Назад","people:"+(page-1)));
    if(contacts.size>(page+1)*8) nav.push(button("Дальше","people:"+(page+1)));
    if(nav.length) buttons.push(nav);
    buttons.push([button("Кому пора написать?","people:due")]);
    return render("Поставщики · "+contacts.size+"\n"+help+limited,buttons);
  }
  const history=rows.filter(r=>key(r.name)===key(name));
  if(!history.length) return render("Нет записей с таким названием. Открой /contacts."+limited);
  const purchases=history.filter(r=>r.purchase);
  const lines=[history[0].name.slice(0,60)+" · "+zone];
  if(purchases.length) lines.push("Покупок — "+purchases.length+" · "+rub(purchases.reduce((s,r)=>s+r.purchase.total,0)),...changes(history));
  const terms=history.filter(r=>r.terms);
  for(const [i,r] of terms.slice(0,2).entries()) lines.push((i?"Ранее":"Последние условия")+" · "+date.format(r.created_at)+" · "+r.terms.slice(0,230));
  const open=history.filter(waiting).sort((a,b)=>a.due_at-b.due_at);
  const visible=open.slice(0,4);
  if(open.length) lines.push("Жду ответа — "+open.length,...visible.map(describe));
  const events=history.filter(r=>!waiting(r)&&!r.terms);
  if(events.length) lines.push("Последние события",...events.slice(0,6).map(r=>date.format(r.created_at)+" · "+
    (r.purchase?purchaseSummary(r.purchase):"Ожидание закрыто · "+r.promise).slice(0,155)));
  return render(lines.join("\n")+limited,[...actions(visible,now),[button("Поставщики","people:0")]]);
}

export async function contactRequest(env,message,text,now,render) {
  const db=env.DB, owner=message.from.id;
  if(/^(?:\/contacts|мои поставщики|поставщики)$/iu.test(text)) return contactView(db,owner,now,render);
  if(/^(?:кому пора написать|кому напомнить о себе|кому пора напомнить)[?!.]*$/iu.test(text))
    return contactView(db,owner,now,render,{dueOnly:true});
  const card=/^(?:поставщик|карточка поставщика|история поставщика|\/contacts)\s+([^:\n]{1,100})$/iu.exec(text);
  if(card) return contactView(db,owner,now,render,{name:card[1]});
  const answer=/^на контроль\s+([^:\[\]\n]{1,60})$/iu.exec(text);
  if(answer && message.reply_to_message?.chat?.id===owner) {
    const source=message.reply_to_message.text || message.reply_to_message.caption;
    if(!source) return render(help);
    return offerFollowup(env,message,source,now,render,answer[1].trim());
  }
  const entry=/^(условия|на контроль)\s+([^:\[\]\n]{1,60}):\s*([\s\S]+)$/iu.exec(text);
  if(!entry) return false;
  const name=entry[2].trim(), value=entry[3].trim();
  if(!name || !value) return render(help);
  if(entry[1].toLowerCase()==="на контроль") return offerFollowup(env,message,value,now,render,name);
  if(value.length>450) return render("Сократи условия до 450 символов.");
  const items=everydayStore(db);
  const row=await items.draft(owner,message.message_id,"note",noteTitle,JSON.stringify({name,terms:value}),now);
  if(row.title!==noteTitle || row.state!=="draft") return render("Проверь /contacts.");
  if(!await items.save(owner,row.id,now)) return render("Не удалось сохранить условия.");
  return render("Условия сохранены · "+name+"\n"+value,[[button("Карточка","contact:"+row.id),button("Отменить запись","unterm:"+row.id)]]);
}

export async function contactAction(db,owner,data,now,render) {
  const [op,id]=data.split(":");
  if(op==="people") return contactView(db,owner,now,render,{dueOnly:id==="due",page:Number(id)||0});
  if(op==="contact") return contactView(db,owner,now,render,{id});
  const result=await db.prepare(`UPDATE everyday_items SET state='sent' WHERE owner_id=? AND id=? AND kind='note'
    AND title=? AND state='saved' AND json_valid(content) AND json_type(content,'$.terms')='text'`).bind(owner,id,noteTitle).run();
  return render(result.meta.changes?"Запись условий отменена.":"Запись уже недоступна.");
}
