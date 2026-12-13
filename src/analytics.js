import { everydayStore, parsePurchase, purchaseTitle } from "./everyday.js";
import { personalityStore } from "./personality.js";

const day = 86400000;
const ledger = "Учёт RobotCYB";
const rub = n => (n/100).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
const qty = n => n.toLocaleString("ru-RU",{maximumFractionDigits:2});

// Integer local calendar days avoid double-counting DST transitions.
function calendar(zone) {
  const fmt = new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"numeric",day:"numeric"});
  return instant => {
    const d = Object.fromEntries(fmt.formatToParts(instant).map(x=>[x.type,Number(x.value)]));
    return Date.UTC(d.year,d.month-1,d.day)/day;
  };
}

async function budget(db,owner,now,limit) {
  if (!limit) return "Лимит не задан. Напиши «Бюджет на месяц 15000». Он действует каждый месяц, пока не напишешь «Убери бюджет».";
  const zone = await everydayStore(db).timezone(owner);
  const local = calendar(zone);
  const today = local(now);
  const date = new Date(today*day);
  const start = Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)/day;
  const end = Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)/day;
  const {results}=await db.prepare(`SELECT title,content,created_at FROM everyday_items
    WHERE owner_id=? AND kind='note' AND state='saved' AND title IN (?,?)
    AND created_at BETWEEN ? AND ? LIMIT 5001`).bind(owner,ledger,purchaseTitle,(start-1)*day,now).all();
  if(results.length>5000) return "Слишком много операций для полного расчёта бюджета.";
  let spent=0;
  for(const row of results) {
    if(local(row.created_at)<start) continue;
    let value;
    if(row.title===purchaseTitle) value=parsePurchase(row.content)?.total;
    else {
      const entry=JSON.parse(row.content);
      if(entry.type!=="расход") continue;
      value=entry.value;
    }
    if(!Number.isSafeInteger(value)||value<=0) return "Проверь суммы записей. Расчёт бюджета приостановлен.";
    spent+=value;
  }
  const left=limit-spent;
  const lines=["Бюджет · "+date.toLocaleDateString("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"})+" · "+zone,
    "Лимит — "+rub(limit)+" · потрачено — "+rub(spent)];
  if(left<0) lines.push("Перерасход — "+rub(-left)+". Проверь покупки и другие расходы в /business.");
  else if(!left) lines.push("Лимит исчерпан.");
  else {
    lines.push("Осталось — "+rub(left)+". В среднем до конца месяца, включая сегодня — "+rub(Math.floor(left/(end-today)))+" в день.");
    if(spent*5>=limit*4) lines.push("Использовано не менее 80% бюджета.");
    if(today-start>=6 && spent*(end-start)>limit*(today-start+1)) lines.push("При таком темпе расходы превысят лимит.");
  }
  return lines.join("\n");
}

export async function budgetNotice(db,owner,now) {
  // A reporting failure must never make a confirmed transaction look unsaved.
  try {
    const profile=await personalityStore(db).read(owner);
    if(!profile.monthlyBudget || profile.memoryPaused) return "";
    return "\n\n"+await budget(db,owner,now,profile.monthlyBudget);
  } catch {
    return "\nПроверить бюджет позже — /budget.";
  }
}

async function forecast(db,owner,now,filter,implicit) {
  const zone=await everydayStore(db).timezone(owner);
  const local=calendar(zone);
  const today=local(now);
  const {results}=await db.prepare(`SELECT content,created_at FROM everyday_items
    WHERE owner_id=? AND kind='note' AND state='saved' AND title=? AND created_at<=?
    ORDER BY created_at DESC,message_id DESC LIMIT 5001`).bind(owner,ledger,now).all();
  if(results.length>5000) return "История слишком велика для полного расчёта остатков.";
  const goods=new Map();
  for(const row of results) {
    const {type,label,unit,value}=JSON.parse(row.content);
    if(!unit || (filter && !label.includes(filter))) continue;
    const key=label+" · "+unit;
    const item=goods.get(key) ?? {balance:0,days:new Set(),used:0,unit};
    if(type==="минимум") item.min ??= value;
    if(type==="приход") item.balance+=value;
    if(type==="списать") {
      item.balance-=value;
      const age=today-local(row.created_at);
      if(age>=0 && age<30) {
        item.used+=value;
        item.days.add(age);
      }
    }
    goods.set(key,item);
  }
  if(!goods.size && implicit) return null;
  if(!goods.size) return "Нет записей склада по запросу. Начни с «Приход 40 кг пшеница», затем «Списать 5 кг пшеница».";
  const lines=["Прогноз запасов · "+zone];
  for(const [key,item] of goods) {
    const {balance,days,used,min,unit}=item;
    let line=key+" — "+qty(balance/100);
    if(balance<0) line+=". Проверь отрицательный остаток.";
    else if(!balance) line+=". Запас исчерпан.";
    else if(days.size<3) line+=". Нужны списания минимум за 3 разных дня из последних 30.";
    else if(Math.min(...days)>=7) line+=". Нет списаний за последнюю неделю. Обнови данные.";
    else {
      const span=Math.max(...days)+1;
      const rate=used/span;
      const duration=balance/rate;
      line+=". За "+span+" дн. в среднем "+qty(rate/100)+" "+unit+"/день. Хватит "+(duration<1?"меньше чем на день":"примерно на "+Math.floor(duration)+" дн.");
      if(min && balance>min) line+=" До минимума — около "+qty((balance-min)/rate)+" дн.";
    }
    if(min && balance>=0 && balance<=min) line+=balance===min?" Достигнут минимум.":" До минимума докупить "+qty((min-balance)/100)+" "+unit+".";
    if(lines.join("\n").length+line.length>3600) {lines.push("Уточни товар, например «Когда закончится пшеница?»");break;}
    lines.push(line);
  }
  lines.push("Оценка по списаниям при прежнем расходе. Дни без записей считаю нулевыми.");
  return lines.join("\n");
}

export async function analytics(db,owner,query,now,render) {
  if(query==="убери бюджет" || query==="отключи бюджет") {
    await personalityStore(db).set(owner,"monthlyBudget",null,now);
    return render("Лимит убран. История операций сохранена.");
  }
  const set=/^бюджет на месяц\s*:?\s*(\d{1,9}|\d{1,3}(?: \d{3}){1,2})(?:[,.](\d\d?))?\s*(?:₽|руб\.?|рублей)?$/u.exec(query);
  if(set || ["/budget","бюджет","мой бюджет","сколько осталось в бюджете","бюджет на месяц"].includes(query)) {
    const store=personalityStore(db);
    if(set) {
      const limit=Number(set[1].replaceAll(" ",""))*100+Number((set[2]??"").padEnd(2,"0"));
      if(!limit) return render("Укажи положительный лимит или напиши «Убери бюджет».");
      await store.set(owner,"monthlyBudget",limit,now);
      return render("Установил ежемесячный лимит. Отключение — «Убери бюджет».\n"+await budget(db,owner,now,limit));
    }
    return render(await budget(db,owner,now,(await store.read(owner)).monthlyBudget));
  }
  const stock=/^(?:прогноз запасов|\/stock|когда закончится(?: у меня)?|на сколько хватит)(?:\s+(.+))?$/u.exec(query);
  if(stock) {
    const implicit=/^(?:когда|на сколько)/u.test(query);
    if(implicit && !stock[1]) return false;
    const answer=await forecast(db,owner,now,stock[1],implicit);
    return answer===null ? false : render(answer);
  }
  return false;
}
