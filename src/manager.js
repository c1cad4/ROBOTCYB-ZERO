import { everydayStore, parsePurchase, purchaseTitle } from "./everyday.js";
import { spreadsheet } from "./office.js";
import { meetingTitle, stamp } from "./project-clock.js";
import { decode, noteTitle } from "./contacts.js";
import { followupTitle } from "./followups.js";
import { personalityStore } from "./personality.js";

const ledger="Учёт RobotCYB", ops="Операции RobotCYB", batch="Смена RobotCYB", people="Люди RobotCYB";
const day=86400000;
const fmt=n=>(n/100).toLocaleString("ru-RU",{maximumFractionDigits:2});
const rub=n=>fmt(n)+" ₽";
const key=s=>s.toLowerCase().trim().replace(/\s+/gu," ");
const button=(text,action)=>({text,callback_data:"mgr:"+action});
const menu=[[button("Люди и проекты","people"),button("Деньги","cash")],[button("Хозяйство","farm"),button("Дом и авто","home")]];
const help={
 people:"Люди и проекты · Мои контакты\nКонтакт Иван: водитель, доставка из Пластуна\nНайди контакт водитель\nКарточка Иван\nПроект Пасека: Иван пришлёт цену завтра; уточни количество\n/projects · /contacts · /waiting",
 cash:"Деньги за 30 суток\nДоход 3000 яйца #Пасека\nРасход 800 тара #Пасека\nФинансы проекта Пасека\nГде дешевле пшеница 40 кг? · Касса в Excel · /budget · /orders · /business\nСценарий яиц: 15 яиц в день, 4 мешка по 1400, десяток 200, рост 15%",
 farm:"Хозяйство\nПриход 35 кг корм · Минимум 10 кг корм\nСмена: собрал 17 яиц, израсходовал 3 кг корма, купил 2 мешка пшеницы за 2700\nПасека: осмотр улья 2\nПосадки: высадил 4 яблони\nВода 120 л · Электричество 3,5 кВтч · Расход ресурсов\n/farm · /stock · /insights",
 home:"Дом и авто\nСемья: купить хлеб; забрать посылку\nАвто Эльгранд: заменить масло завтра в 10:00\nСервис Эльгранд: масло на 124000 км\nСемья: заменить права завтра в 11:00\nИстория Эльгранд · /life · /plan\nОбщие списки для двоих — /family. Остальные списки личные."
};
const goods=s=>({"корма":"корм","комбикорма":"комбикорм","пшеницы":"пшеница","овса":"овёс","воды":"вода"}[key(s)]??key(s));
function parseLine(text){
  const s=key(text).replace(/[.!]$/u,"");
  let m=/^собрал[аи]? (\d{1,6}) (?:яиц|яйца|яйцо)$/u.exec(s);
  if(m) return [[ops,{type:"yield",label:"яйца",value:+m[1]*100},s]];
  m=/^(израсходовал[аи]?|списал[аи]?|купил[аи]?|добавил[аи]?) (\d{1,6}(?:[.,]\d{1,2})?|два|две|три|четыре|один) (кг|л|шт|мешок|мешка|мешков) ([а-яёa-z -]{1,45}?)(?: (за|по) (\d{1,8}(?:[.,]\d{1,2})?)\s*(?:₽|рублей|руб)?)?$/u.exec(s);
  if(!m || / (?:и|за|по|или) /u.test(" "+m[4]+" ")) return;
  const [,verb,num,unit,name,mode,price]=m;
  const n=({один:1,два:2,две:2,три:3,четыре:4})[num]??Number(num.replace(",","."));
  const buying=verb.startsWith("купил"), bag=unit.startsWith("меш");
  if(!n || ((bag||unit==="шт")&&!Number.isInteger(n)) || (price&&!buying)) return;
  const type=buying||verb.startsWith("добавил")?"приход":"списать";
  const label=goods(name)+(bag?" (мешки)":"");
  const e={type,label,unit:bag?"шт":unit,value:Math.round(n*100)};
  const entries=[[ledger,e,type+" · "+label+" · "+fmt(e.value)+" "+e.unit]];
  if(price){
    const content=n+" "+unit+" "+name+" "+mode+" "+price;
    const purchase=parsePurchase(content);
    if(!purchase)return;
    entries.push([purchaseTitle,content,"Покупка · "+rub(purchase.total)]);
  } else if(buying) entries[0][2]+=" (без суммы в кассе)";
  return entries;
}
const shiftHelp="Смена: собрал 17 яиц, израсходовал 3 кг корма, купил два мешка пшеницы за 2700";
async function shift(db,message,text,now,render){
  const explicit=/^смена\s*:/iu.test(text);
  const raw=text.replace(/^смена\s*:\s*/iu,"").replace(/^сегодня\s+/iu,"");
  if(!explicit && !/^собрал[аи]? \d+ (?:яиц|яйца|яйцо)(?:[.,;\n]| и )/iu.test(raw))return false;
  const lines=raw.split(/[,;\n.]\s*(?=[^\d\s])|\s+и\s+(?=купил|израсходовал|добавил|собрал|списал)/iu).map(s=>s.trim().replace(/^и /iu,"")).filter(Boolean);
  if(!explicit && lines.length<2)return false;
  const groups=lines.map(parseLine);
  if(lines.length>8||!lines.length||groups.some(x=>!x))return render("Ничего не записал. Проверь каждую часть, до восьми действий. Например\n"+shiftHelp);
  const entries=groups.flat();
  const row=await everydayStore(db).draft(message.from.id,message.message_id,"note",batch,JSON.stringify(entries),now);
  if(row.title!==batch||row.state!=="draft")return true;
  return render("Проверь смену\n"+entries.map(v=>"• "+v[2]).join("\n")+"\nМешки учитываю отдельно от килограммов.",
    [[button("Сохранить всё","save:"+row.id),button("Отмена","cancel:"+row.id)]]);
}
async function commit(db,owner,op,id,now,render){
  const where="owner_id=? AND id=? AND title=? AND kind='note' AND state='draft'";
  const args=[owner,id,batch];
  const row=await db.prepare("SELECT content,message_id,created_at FROM everyday_items WHERE "+where).bind(...args).first();
  if(!row)return render("Черновик уже закрыт или недоступен.");
  if(op==="cancel"||now-row.created_at>day){
    const res=await db.prepare("UPDATE everyday_items SET state='sent',content='[]' WHERE "+where).bind(...args).run();
    return render(res.meta.changes?"Черновик закрыт без записи.":"Черновик уже закрыт.");
  }
  // Negative message numbers are reserved for child notes. D1 batch is atomic.
  const entries=JSON.parse(row.content);
  const writes=entries.map(([title,data],i)=>db.prepare(
    "INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at) SELECT ?,owner_id,?,'note',?,?,'saved',created_at FROM everyday_items WHERE "+where
  ).bind(crypto.randomUUID(),-(row.message_id*32+i+1),title,typeof data==="string"?data:JSON.stringify(data),...args));
  writes.push(db.prepare("UPDATE everyday_items SET state='sent',content='[]' WHERE "+where).bind(...args));
  const result=await db.batch(writes);
  if(!result.at(-1).meta.changes)return render("Черновик уже закрыт.");
  return render("Смена записана.\n"+entries.map(x=>x[2]).join("\n")+"\n/farm · /stock · /business",[[button("Отменить всю смену","undo:"+id)]]);
}
async function read(db,owner,titles,since=0,limit=1000){
  const {results}=await db.prepare("SELECT id,title,content,created_at,state FROM everyday_items WHERE owner_id=? AND state='saved' AND created_at>=? AND title IN ("+titles.map(()=>"?").join(",")+") ORDER BY created_at DESC,message_id DESC LIMIT ?").bind(owner,since,...titles,limit+1).all();
  return results;
}
const parse=row=>{try{return JSON.parse(row.content)??{};}catch{return {};}};
async function cash(db,owner,project,now,api,render){
  const rows=await read(db,owner,[ledger,purchaseTitle],now-30*day,5000);
  if(rows.length>5000)return render("Больше 5000 операций. Используй /export_data.");
  const zone=await everydayStore(db).timezone(owner);
  let income=0,cost=0;
  const table=[["Дата · "+zone,"Тип","Описание","Сумма, ₽"]];
  for(const row of rows){
    const purchase=row.title===purchaseTitle;
    const {type,label,value}=purchase?{type:"покупка",label:row.content,value:parsePurchase(row.content)?.total}:parse(row);
    if(!["доход","расход","покупка"].includes(type))continue;
    if(project&&!key(label).endsWith(" #"+key(project)))continue;
    if(!Number.isSafeInteger(value)||value<=0)return render("Проверь сумму в кассе. Итог не рассчитан.");
    if(type==="доход")income+=value;else cost+=value;
    table.push([stamp(row.created_at,zone),type,label,(value/100).toFixed(2)]);
  }
  if(table.length===1)return render("За 30 суток нет операций. Для проекта укажи метку в конце, например «Доход 3000 яйца #Ферма».");
  const summary=(project?project:"Касса")+" · 30 суток\nДоходы "+rub(income)+" · расходы "+rub(cost)+"\nОстаток за период "+rub(income-cost)+(project?"\nТолько записи с меткой #"+project:"");
  if(project)return render(summary);
  if(table.length>1001)return render("Для Excel доступно до 1000 строк. Полная выгрузка кассы — /csv.");
  await api("sendDocument",{chat_id:owner,document:spreadsheet(table),caption:summary});
  return true;
}
async function timeline(db,owner,name,search,render){
  const zone=await everydayStore(db).timezone(owner);
  const rows=await read(db,owner,[people,noteTitle,followupTitle,purchaseTitle,ops,ledger,meetingTitle]);
  const q=key(name), lines=[], buttons=[];
  for(const row of rows.slice(0,1000)){
    const e=parse(row);
    let who,detail;
    if(row.title===people){who=e.name;detail=e.detail;}
    else if(row.title===ops && e.type==="order"){
      who=e.customer;detail=e.description+" · "+rub(e.value)+(e.paid?" · оплачен":" · ждёт оплаты")+(e.done?" · выдан":" · в работе");
    } else if(row.title===ledger && ["я должен","мне должны","вернул","мне вернули"].includes(e.type)){
      who=e.label;detail=e.type+" "+rub(e.value);
    } else if(row.title===meetingTitle && Array.isArray(e.parts)){
      const parts=e.parts.filter(p=>key(e.name)===q||key(p.text).includes(q));
      if(!parts.length)continue;
      who=e.name;detail=parts.map(p=>(p.done?"✓ ":"")+p.text).join("; ");
    } else if([noteTitle,purchaseTitle,followupTitle].includes(row.title)){
      const contact=decode(row);
      who=contact?.name;detail=contact?.terms||contact?.promise||row.content;
    }
    if(!who||!detail)continue;
    if(search ? !key(who+" "+detail).includes(q) : row.title!==meetingTitle && key(who)!==q)continue;
    lines.push(stamp(row.created_at,zone)+" · "+who+" — "+detail.slice(0,195));
    if(row.title===people && buttons.length<3)buttons.push([button("Убрать запись №"+lines.length,"remove:"+row.id)]);
    if(lines.length===10)break;
  }
  return render([search?"Совпадения · "+name:"История · "+name,...(lines.length?lines:["Совпадений нет. Добавь запись через раздел «Люди» в /manager."]),
    "До 10 записей из последних 1000. Упоминания в проектах ищу по тексту."].join("\n"),buttons);
}
export async function managerHints(db,owner){
  const rows=await read(db,owner,[ledger,ops],0,1500);
  if(rows.length>1500)return [];
  const goods=new Map();
  let due=0,count=0;
  for(const r of rows){
    const e=parse(r);
    if(e.type==="order"&&e.done&&!e.paid){due+=e.value;count++;}
    if(!e.unit)continue;
    const k=e.label+" · "+e.unit;
    const g=goods.get(k)??{balance:0};
    if(e.type==="минимум")g.min??=e.value;
    if(e.type==="приход")g.balance+=e.value;
    if(e.type==="списать")g.balance-=e.value;
    goods.set(k,g);
  }
  const lines=[];
  if(count)lines.push("Выданы без отметки об оплате: "+count+" на "+rub(due)+". Проверь /orders.");
  for(const [k,g] of goods){
    if(g.balance<0)lines.push("Проверь остаток: "+k+" — "+fmt(g.balance)+".");
    else if(g.balance<g.min)lines.push(k+" — осталось "+fmt(g.balance)+". До минимума докупить "+fmt(g.min-g.balance)+". /stock");
    if(lines.length>=3)break;
  }
  return lines;
}
async function panel(db,owner,now,render){
  const hints=await managerHints(db,owner);
  return render(["Мои дела · RobotCYB",...hints,"Сегодня — /plan · проекты — /projects · сводки — /brief","Выбери раздел или напиши своими словами."].join("\n"),menu);
}
export async function managerAction(db,owner,data,now,render){
  const [,op,id]=data.split(":");
  if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  if(op==="main")return panel(db,owner,now,render);
  if(Object.hasOwn(help,op))return render(help[op],[[button("Мои дела","main")]]);
  if(!/^[a-f0-9-]{36}$/u.test(id))return;
  if(op==="save"||op==="cancel")return commit(db,owner,op,id,now,render);
  if(op==="undo"){
    const result=await db.prepare(`UPDATE everyday_items SET state='sent'
      WHERE owner_id=? AND kind='note' AND state='saved' AND title IN (?,?,?)
      AND EXISTS(SELECT 1 FROM everyday_items parent WHERE parent.owner_id=? AND parent.id=?
      AND parent.title=? AND parent.state='sent' AND parent.kind='note'
      AND everyday_items.message_id BETWEEN -(parent.message_id*32+16) AND -(parent.message_id*32+1))`)
      .bind(owner,ledger,purchaseTitle,ops,owner,id,batch).run();
    return render(result.meta.changes?"Смена отменена. Склад, касса и сбор пересчитаны.":"Нет записей для отмены.");
  }
  if(op==="remove"){
    const result=await db.prepare("DELETE FROM everyday_items WHERE owner_id=? AND id=? AND title=? AND kind='note' AND state='saved'").bind(owner,id,people).run();
    return render(result.meta.changes?"Запись удалена. Остальная история сохранена.":"Запись недоступна.");
  }
}
export async function manager(db,message,text,now,render,api){
  if(message.chat.type!=="private"||message.chat.id!==message.from.id||message.forward_origin||message.forward_date)return false;
  const owner=message.from.id;
  const supplies=/^где дешевле (.{1,48}?) (\d{1,6}) кг[?!.]*$/iu.exec(text);
  const resources=/^расход ресурсов[?!.]*$/iu.test(text);
  const directory=/^(?:мои контакты|мои клиенты|мои сотрудники|\/crm)$/iu.test(text);
  const main=/^(?:\/manager|центр дел|мой управляющий)[.!?]*$/iu.test(text);
  const lookup=/^(карточка|история|найди контакт) (?!цен(?: |$)|профиля|поставщика|RobotCYB|CicadaFarm)(.{2,55})[?]?$/iu.exec(text);
  const note=/^(контакт|клиент|сотрудник|сервис) ([^:\n]{1,48}):\s*(.{1,300})$/iu.exec(text);
  const log=/^(посадки|урожай|оборудование|ремонт|документы):\s*(.{1,300})$/iu.exec(text);
  const meter=/^(вода|электричество) (\d{1,7}(?:[.,]\d{1,2})?)\s*(л|квт[⋅·*]?ч)$/iu.exec(text);
  const project=/^финансы проекта (.{1,45})$/iu.exec(text);
  const excel=/^(?:касса в (?:excel|эксель)|\/cashxlsx)$/iu.test(text);
  const scenario=/^сценарий яиц:\s*(\d{1,6}) яиц в день, (\d{1,5}) мешк(?:а|ов) по (\d{1,6}), десяток (\d{1,5}), рост (\d{1,3})%$/iu.exec(text);
  if(scenario){
    const [,eggs,bags,price,sale,rise]=scenario.map(Number);
    if(!eggs)return render("Без числа яиц себестоимость не рассчитать.");
    const dozens=3*eggs,feed=bags*price*(100+rise);
    return render("Модель на 30 дней при продаже всех яиц\nКорм после повышения: "+rub(feed)+"\nКорм на десяток: "+rub(Math.ceil(feed/dozens))+"\nЧтобы сохранить прежнюю разницу, десяток — "+rub(sale*100+Math.ceil(bags*price*rise/dozens))+"\nВыручка за вычетом корма: "+rub(dozens*sale*100-feed)+"\nОстальные затраты не учтены.");
  }
  if(!directory&&!resources&&!supplies&&!main&&!note&&!log&&!meter&&!project&&!excel&&!lookup&&!/^(?:смена\s*:|(?:сегодня )?собрал[аи]? \d+ я[ий])/iu.test(text))return false;
  if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  if(directory){
    const rows=await read(db,owner,[people,ops,noteTitle,purchaseTitle,followupTitle]);
    const names=new Map();
    for(const row of rows.slice(0,1000)){
      const e=parse(row);
      const role=row.title===people ? /^(Контакт|Клиент|Сотрудник) · /iu.exec(e.detail)?.[1] :
        row.title===ops ? (e.customer?"Клиент":null) : "Контрагент";
      if(!role||(/клиенты/iu.test(text)&&key(role)!=="клиент")||(/сотрудники/iu.test(text)&&key(role)!=="сотрудник"))continue;
      const name=row.title===people?e.name:row.title===ops?e.customer:decode(row)?.name;
      if(name&&!names.has(key(name)))names.set(key(name),name.slice(0,60)+" · "+role);
    }
    return render(["Люди · последние записи",...[...names.values()].slice(0,25),names.size?"Подробнее — «Карточка Имя». До 25 имён из последних 1000 записей.":"Начни с «Контакт Иван: водитель»."].join("\n"));
  }
  if(resources){
    const rows=await read(db,owner,[people],now-30*day);
    if(rows.length>1000)return render("Слишком много записей за месяц для полного расчёта.");
    const totals=new Map();
    for(const row of rows){
      const {name,detail}=parse(row);
      const m=/^(\d+(?:[.,]\d{1,2})?) (л|квт[·⋅*]?ч)$/iu.exec(detail);
      if(!m||!["вода","электричество"].includes(key(name)))continue;
      const unit=key(name)==="вода"?"л":"кВтч";
      totals.set(unit,(totals.get(unit)??0)+Math.round(Number(m[1].replace(",","."))*100));
    }
    return render(["Расход за 30 суток · по записям",...[...totals].map(([u,n])=>fmt(n)+" "+u),"Вводи расход, а не показание счётчика. Например «Вода 120 л»."].join("\n"));
  }
  if(supplies){
    const rows=await read(db,owner,[purchaseTitle],now-90*day);
    if(rows.length>1000)return render("Больше 1000 покупок за 90 дней. Уточни цены в /contacts.");
    const latest=new Map();
    for(const row of rows){
      const item=parsePurchase(row.content);
      if(!item?.supplier||!item.kg||!item.unitPrice||item.supplier.length>60)continue;
      if(goods(item.item.replace(/^\d+(?:[.,]\d+)?\s+кг\s+/iu,""))!==goods(supplies[1]))continue;
      const id=key(item.supplier);
      if(!latest.has(id)) latest.set(id,{...item,date:row.created_at});
    }
    const zone=await everydayStore(db).timezone(owner);
    const sorted=[...latest.values()].sort((a,b)=>a.unitPrice-b.unitPrice).slice(0,5);
    if(!sorted.length)return render("Нужны покупки в кг с поставщиком. Например «Купил 40 кг пшеницы за 1350 у Север, запиши».");
    return render(["Последние покупки за 90 дней · "+supplies[2]+" кг",...sorted.map(i=>i.supplier+" · "+stamp(i.date,zone)+" · "+rub(i.unitPrice)+"/кг ≈ "+rub(i.unitPrice*Number(supplies[2]))),
      "До 5 вариантов без доставки. Уточни текущую цену перед заказом."].join("\n"));
  }
  if(main)return panel(db,owner,now,render);
  if(project||excel)return cash(db,owner,project?.[1],now,api,render);
  if(lookup)return timeline(db,owner,lookup[2].replace(/\?$/u,""),/^найди/iu.test(text),render);
  if(note||log||meter){
    if(meter&&(/^вода$/iu.test(meter[1])!==/^л$/iu.test(meter[3])))return render("Укажи воду в литрах, электричество в кВтч.");
    const name=(note?.[2]??log?.[1]??meter?.[1]).trim();
    const detail=note?note[1]+" · "+note[3]:log?log[2]:meter[2]+" "+meter[3];
    if(!name||!detail.trim())return render("Уточни название и описание.");
    const store=everydayStore(db);
    const row=await store.draft(owner,message.message_id,"note",people,JSON.stringify({name,detail}),now);
    if(row.title!==people||row.state!=="draft")return true;
    if(!await store.save(owner,row.id,now))return render("Не получилось сохранить.");
    return render("Записал · "+name+" — "+detail+"\nИстория "+name,[[button("Отменить запись","remove:"+row.id)]]);
  }
  return shift(db,message,text,now,render);
}
