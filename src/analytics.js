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

const daysOfWeek=["воскресенья","понедельника","вторника","среды","четверга","пятницы","субботы"];
const normal=s=>s.toLowerCase().replaceAll("ё","е").replace(/(?:ом|ам|ы|у|а|и|ой)$/u,"");
export async function stockQuestion(db,owner,text,now,render,prior){
  let q=text.toLowerCase().replaceAll("ё","е").replace(/[?!.,]+/gu," ").trim().replace(/\s+/gu," ")
    .replace(/^(?:циб|роботциб|robotcyb|cyb) /u,"")
    .replace(/^(?:че|что) (?:там )?(?:у нас )?с /u,"")
    .replace(/(?:^| )(?:нам|мне|у нас|у меня|ли)(?= |$)/gu," ").trim().replace(/\s+/gu," ");
  // Only recover a product label; recompute quantities from the owner's current ledger.
  const follow=/^(?:а )?(?:хватит )?до (завтра|послезавтра|воскресенья|понедельника|вторника|среды|четверга|пятницы|субботы)$/u.exec(q);
  if(follow&&prior?.chat?.id===owner&&prior.from?.is_bot&&prior.text?.startsWith("Прогноз запасов · ")){
    const labels=[...prior.text.matchAll(/^(.{1,80}) · (?:шт|кг|л) — /gmu)];
    if(labels.length!==1)return render("Уточни товар, например «Хватит ли пшеницы до пятницы?»");
    if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. /profile");
    const result=await forecast(db,owner,now,labels[0][1],true,follow[1],true);
    return render(result??"Для этого товара больше нет записей. /stock");
  }
  const match=/^(?:хватит (.{2,64})|(.{2,64}) хватит) до (завтра|послезавтра|воскресенья|понедельника|вторника|среды|четверга|пятницы|субботы)$/u.exec(q);
  if(!match)return false;
  const name=match[1]||match[2];
  if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. /profile");
  const reply=await forecast(db,owner,now,name,true,match[3]);
  if(reply===null && !/корм|пшениц|зерн|овес|овса|вод[аыу]|сена|сено|топлив|мук[аи]/u.test(name))return false;
  return render(reply??"Нет данных о таком запасе. Проверь /stock или напиши «Приход 40 кг комбикорм».");
}

export function stockRisks(db,owner,now){
  return forecast(db,owner,now,null,true,null,false,true);
}
async function forecast(db,owner,now,filter,implicit,target,exact=false,risks=false) {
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
    if(!unit)continue;
    if(exact){if(label!==filter)continue;}
    else if(target){
      const key=normal(filter);
      if(normal(label)!==key && !(key==="корм" && normal(label)==="комбикорм"))continue;
    }else if(filter&&!label.includes(filter))continue;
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
  if(risks){
    const warnings=[];
    for(const [key,{balance,min,days,used,unit}] of goods){
      const name=key.slice(0,64);
      if(balance<0)warnings.push([0,name+" · отрицательный остаток, сверь журнал"]);
      else if(balance===0)warnings.push([1,name+" · запас исчерпан"]);
      else if(min>0&&balance<=min)warnings.push([2,name+" · на минимуме или ниже, осталось "+qty(balance/100)+" "+unit]);
      else if(days.size>=3&&Math.min(...days)<7&&used>0){
        const span=Math.max(...days)+1;
        const left=balance*span/used;
        if(left<=3)warnings.push([3+left,name+" · хватит примерно на "+qty(left)+" дн. по списаниям за "+span+" дн."]);
      }
    }
    warnings.sort((a,b)=>a[0]-b[0]);
    return warnings.length?"Проверь запасы · /stock\n"+warnings.slice(0,4).map(x=>x[1]).join("\n")+(warnings.length>4?"\nЕщё позиций: "+(warnings.length-4):""):null;
  }
  const horizon=target==="завтра"?1:target==="послезавтра"?2:((daysOfWeek.indexOf(target)-new Date(today*day).getUTCDay()+7)%7||7);
  const lines=["Прогноз запасов · "+zone];
  if(target)lines.push("До начала "+new Date((today+horizon)*day).toLocaleDateString("ru-RU",{timeZone:"UTC"})+" · считаю сегодняшний день целиком.");
  if(target&&goods.size>1)lines.push("Несколько позиций. Считаю отдельно, без суммирования.");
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
      if(target){
        const needed=Math.ceil(used*horizon/span);
        const delta=balance-needed;
        const amount=unit==="шт"?Math.ceil(Math.abs(delta)/100):Math.abs(delta)/100;
        line+=delta<0?" Скорее не хватит. Докупить "+qty(amount)+" "+unit+".":delta===0?" Хватит впритык.":" Скорее хватит. Останется около "+qty(delta/100)+" "+unit+".";
      }
      if(min && balance>min) line+=" До минимума — около "+qty((balance-min)/rate)+" дн.";
    }
    if(min && balance>=0 && balance<=min) line+=balance===min?" Достигнут минимум.":" До минимума докупить "+qty((min-balance)/100)+" "+unit+".";
    if(lines.join("\n").length+line.length>3600) {lines.push("Уточни товар, например «Когда закончится пшеница?»");break;}
    lines.push(line);
  }
  if(goods.size===1&&lines.join("\n").length<3500)lines.push("Ответь на это сообщение, например «А до воскресенья?»");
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

export async function weeklyCosts(db,owner,now,zone){
  const local=calendar(zone),today=local(now);
  const end=today-(new Date(today*day).getUTCDay()+6)%7;
  const {results}=await db.prepare("SELECT title,content,created_at FROM everyday_items WHERE owner_id=? AND kind='note' AND state='saved' AND title IN (?,?) AND created_at BETWEEN ? AND ? LIMIT 5001")
    .bind(owner,ledger,purchaseTitle,(end-15)*day,end*day+day).all();
  if(results.length>5000)return "Больше 5000 записей. Сумму не показываю, чтобы не занизить расходы.";
  const totals=[0,0],counts=[0,0];
  for(const row of results){
    const age=end-local(row.created_at);
    if(age<1||age>14)continue;
    let amount;
    if(row.title===purchaseTitle)amount=parsePurchase(row.content)?.total;
    else {
      const e=JSON.parse(row.content);
      if(e.type!=="расход")continue;
      amount=e.value;
    }
    const i=age<=7?0:1;
    if(!Number.isSafeInteger(amount)||amount<=0||!Number.isSafeInteger(totals[i]+amount))return "Проверь суммы записей. Не удалось сверить расходы.";
    totals[i]+=amount;counts[i]++;
  }
  const date=d=>new Date(d*day).toLocaleDateString("ru-RU",{timeZone:"UTC"});
  const diff=totals[0]-totals[1];
  return ["Расходы · "+date(end-7)+" – "+date(end-1)+" · "+zone,
    counts[0]?rub(totals[0])+" · записей "+counts[0]:"Нет записанных расходов за неделю.",
    counts[0]&&counts[1]?(diff===0?"Без изменений.":(diff>0?"Больше":"Меньше")+" на "+rub(Math.abs(diff))+" относительно предыдущей недели."):"Для сравнения нужны записи за обе недели.",
    "По сохранённым покупкам и расходам. /business"].join("\n");
}
