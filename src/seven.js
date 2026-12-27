import {everydayStore,parsePurchase,purchaseTitle,reminderDayEnd} from "./everyday.js";
import {personalityStore} from "./personality.js";
import {personalMemory} from "./personal-memory.js";

const norm=s=>s.trim().toLowerCase().replaceAll("ё","е").replace(/\s+/gu," ");
const fmt=n=>n.toLocaleString("ru-RU",{maximumFractionDigits:2});
const rub=n=>fmt(n/100)+" ₽";
const aliases={"привычку":"привычка","идею":"идея","работу":"работа"};
function measure(item){
  const m=/^(\d+(?:[.,]\d+)?)\s+(кг|мешок|мешка|мешков|шт|штук|штуки|штука)\s+(.+)$/u.exec(norm(item));
  if(!m)return null;
  const count=Number(m[1].replace(",","."));
  const unit=m[2]==="кг"?"кг":m[2].startsWith("меш")?"мешок":"шт";
  if(!count||unit!=="кг"&&!Number.isInteger(count))return null;
  return {count,unit,name:m[3]};
}

export async function seven(db,owner,text,now,render){
  const fix=/^исправь (имя|привычку|привычка|идею|идея|работу|работа|проект|цель|следующий шаг|предпочтение|прогресс)\s*:\s*(.+)$/iu.exec(text);
  const query=/^(сравни поставщиков|у кого (?:лучше|дешевле) купить|прогноз закупок|проверь покупки)(?:\s*:\s*|\s+)(.{2,70}?)[?!.]*$/iu.exec(text);
  if(!fix&&!query)return false;
  if(query&&/^(?:сравни поставщиков)/iu.test(text)&&/;|\d+\s*(?:кг|шт|меш)|доставка\s+\d/iu.test(query[2]))return false;
  const profile=await personalityStore(db).read(owner);
  if(profile.memoryPaused)return render("Память на паузе. Настройки — /profile.");
  if(fix){
    const key=norm(fix[1]);
    if(key==="цель"&&profile.personal?.goal===fix[2].trim())return render("Эта цель уже записана. Следующий шаг и прогресс сохранены.");
    return personalMemory(db,owner,"Запомни "+(aliases[key]||key)+": "+fix[2],render,now);
  }
  const mode=norm(query[1]),name=norm(query[2]);
  const zone=await everydayStore(db).timezone(owner);
  const date=new Intl.DateTimeFormat("ru-RU",{timeZone:zone,dateStyle:"short"});
  const end=reminderDayEnd(now,zone);
  const days={};
  for(const i of [30,60,90])days[i]=reminderDayEnd(end-(24*i+12)*3600000,zone);
  const {results}=await db.prepare("SELECT content,created_at FROM everyday_items WHERE owner_id=? AND kind='note' AND state='saved' AND title=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT 1001").bind(owner,purchaseTitle,days[90],now).all();
  if(results.length>1000)return render("За 90 дней больше 1000 покупок. Для расчёта нужна полная выборка.");
  const groups=new Map(),seen=new Set(),warnings=[];
  let missing=0;
  for(const row of results){
    const p=parsePurchase(row.content);
    if(!p)continue;
    const u=measure(p.item);
    if(!u||u.name!==name){if(norm(p.item).includes(name))missing++;continue;}
    if(!groups.has(u.unit))groups.set(u.unit,{prices:new Map(),periods:[0,0,0],total:0,qty:0,unknown:0});
    const g=groups.get(u.unit),day=date.format(row.created_at);
    const id=JSON.stringify([day,norm(p.item),p.total,norm(p.supplier||"")]);
    if(seen.has(id)){
      warnings.push(day+" · "+p.item.slice(0,55)+" · "+rub(p.total));
      continue;
    }
    seen.add(id);
    g.total+=p.total;
    g.qty+=u.count;
    g.periods[row.created_at>=days[30]?0:row.created_at>=days[60]?1:2]++;
    if(!p.supplier){g.unknown++;continue;}
    const key=norm(p.supplier);
    if(!g.prices.has(key))g.prices.set(key,{supplier:p.supplier.slice(0,60),day,price:p.total/u.count});
  }
  const lines=[query[2]+" · покупки за 90 дней · "+zone];
  if(missing)lines.push("Пропущено похожих записей без точного совпадения товара и единицы — "+missing+".");
  if(!groups.size)return render(lines.join("\n")+"\nНет сопоставимых записей. Пример формата — «40 кг "+name+" за 1350 у поставщика».");
  if(warnings.length)return render([...lines,"Возможные повторы в один день — "+warnings.length+".",...warnings.slice(0,4),"Проверь покупки перед сравнением. Данные не изменены."].join("\n"));
  for(const [unit,g] of groups){
    lines.push("Единица · "+unit);
    if(mode==="прогноз закупок"){
      if(g.periods.some(n=>!n)){lines.push("Мало истории. Нужна покупка в каждом из трёх периодов по 30 дней.");continue;}
      lines.push("За 90 дней куплено "+fmt(g.qty)+" "+unit+" на "+rub(g.total)+".","Ориентир на 30 дней при прежнем темпе закупок — "+fmt(g.qty/3)+" "+unit+" на "+rub(g.total/3)+".","Перед заказом сверь остаток — /stock.");
      continue;
    }
    if(mode==="проверь покупки"){lines.push("Повторов за один день не найдено. Записей без поставщика — "+g.unknown+".");continue;}
    const prices=[...g.prices.values()].sort((a,b)=>a.price-b.price);
    lines.push("Последняя записанная цена за "+unit+":",...prices.slice(0,5).map(v=>v.supplier+" · "+rub(v.price)+" · "+v.day));
    if(prices.length>5)lines.push("Показано 5 из "+prices.length+".");
    if(g.unknown)lines.push("Без поставщика — "+g.unknown+".");
    if(prices.length<2)lines.push("Для сравнения нужны два поставщика.");
    else lines.push("Разница между двумя минимальными ценами — "+rub(prices[1].price-prices[0].price)+". Уточни текущие цены и доставку.");
    if(unit==="мешок")lines.push("Проверь вес мешков, он может различаться.");
  }
  return render(lines.join("\n"));
}