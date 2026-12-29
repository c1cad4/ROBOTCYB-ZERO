import {personalityStore,profileTitle} from "./personality.js";

const day=86400000;
const plans={
 free:["Бесплатный",200,"Личный чат"],
 pro:["PRO",500,"Больше запросов для одного человека"],
 family:["Семья",800,"Пример семейного бюджета"],
 business:["Бизнес",1500,"Пример бюджета команды"]
};
const button=(text,op)=>({text,callback_data:"eco:"+op});
const footer="Симуляция · оплаты и списания отключены. Реальный доступ не меняется.";
const home=[button("Баланс","balance"),button("Тарифы","plans")];
const num=n=>n.toLocaleString("ru-RU",{maximumFractionDigits:2});
const used=(p,now)=>p.usage?.day===Math.floor(now/day)?p.usage.total:0;

async function rewards(db,id,p){
  let count=0;
  if(/^[a-f0-9]{32}$/u.test(p.invite??"")){
    const row=await db.prepare("SELECT count(*) AS n FROM everyday_items WHERE message_id=0 AND kind='note' AND state='saved' AND title=? AND owner_id<>? AND json_extract(content,'$.referral')=? AND json_extract(content,'$.usage.total')>0").bind(profileTitle,id,p.invite).first();
    count=row.n;
  }
  const joined=!!p.referral&&p.usage?.total>0;
  return {count,joined,bonus:Math.min(50,5*(count+Number(joined)))};
}
export async function economy(db,id,op,now,render){
  const store=personalityStore(db);
  if(op==="plans")return render(["Тарифы · пример на сутки UTC",...Object.values(plans).map(([label,n,desc])=>label+" · "+n+" запросов. "+desc+"."),"Семейный и командный расчёт учитывает только ваш профиль.",footer].join("\n"),[
    [button("Бесплатный","view:free"),button("PRO","view:pro")],
    [button("Семья","view:family"),button("Бизнес","view:business")],
    [button("Мой баланс","balance"),button("Бонусы","bonus")]]);
  const m=/^(view|apply):(free|pro|family|business)$/u.exec(op);
  if(m){
    const [label,n]=plans[m[2]];
    if(m[1]==="view")return render(label+" · "+n+" запросов в сутки на 30 дней.\n"+footer,[[button("Примерить тариф","apply:"+m[2])],[button("Назад","plans")]]);
    await store.set(id,"trialPlan",m[2]==="free"?null:{key:m[2],until:now+30*day},now);
    op="balance";
  }
  const p=await store.read(id);
  const active=p.trialPlan?.until>now&&Object.hasOwn(plans,p.trialPlan.key)?p.trialPlan.key:"free";
  const [label,quota]=plans[active],total=used(p,now);
  if(op==="activity"){
    const a=p.usage;
    if(a?.firstDay==null)return render("Статистика появится после первого учтённого запроса ИИ.",[home]);
    const elapsed=Math.floor(now/day)-a.firstDay;
    const status=d=>a["d"+d]?"да":elapsed<=d?"наблюдение продолжается":"нет";
    return render(["Личная активность · по дням UTC","Первый учтённый день · "+new Date(a.firstDay*day).toISOString().slice(0,10),"Активных дней · "+a.days,"Запросов с начала учёта · "+a.requests,"Возврат через 2 дня · "+status(2),"Через 7 дней · "+status(7),"Считаются разрешённые попытки запроса, включая возможные сбои модели. Тексты для статистики не сохраняются."].join("\n"),[home]);
  }
  if(op==="stars")return render("Telegram Stars · тестовый расчёт\nПример — /stars 250\nТак можно оценить стоимость 30 дней в звёздах за сутки. Цены не утверждены. Счёт не выставляется.",[home]);
  if(op==="cost")return render("Пример — /costdemo 500\nВведи условную цену в рублях за 1 000 запросов. Расчёт по сегодняшнему числу запросов без медиа. Это не счёт провайдера.",[home]);
  const r=await rewards(db,id,p);
  if(op==="bonus")return render(["Бонусы · тестовый расчёт","Приглашённых с первым учтённым запросом · "+r.count,"Ваш бонус за вход по приглашению · "+(r.joined?5:0),"По 5 обеим сторонам, всего до 50 дополнительных запросов в суточном примере. Повторный запуск не добавляет бонус. Удалённые профили приглашённых исключаются.","Итого · +"+r.bonus,footer].join("\n"),[[{text:"Моя ссылка",callback_data:"hub:invite"}],home]);
  if(op!=="balance")return false;
  return render(["ИИ-чат · сегодня по UTC","Реальный лимит · "+total+" из 200, осталось "+Math.max(0,200-total)+". До 12 в минуту.","Пример · "+label+" · "+quota+" + "+r.bonus+" бонусных. Осталось "+Math.max(0,quota+r.bonus-total)+".",active!=="free"?"Демо до "+new Date(p.trialPlan.until).toISOString().slice(0,10)+" UTC. Вернуть базовый — «Бесплатный».":"","Сброс в 00:00 UTC (10:00 Владивостока).",footer].filter(Boolean).join("\n"),[
    [button("Тарифы","plans"),button("Бонусы","bonus")],
    [button("Активность","activity"),button("Затраты","cost")],
    [button("Пример Stars","stars")]]);
}
export async function economyText(db,id,text,now,render){
  const match=/^\/(plans|balance|bonuses|activity|stars|costdemo)(?:\s+(.+))?$/iu.exec(text);
  if(!match)return false;
  const cmd=match[1].toLowerCase(),arg=match[2];
  if(cmd==="stars"&&arg&&/^[1-9]\d{0,5}$/u.test(arg))
    return render("Пример · "+arg+" XTR за 30 дней ≈ "+num(Number(arg)/30)+" XTR в сутки.\n"+footer,[home]);
  if(cmd==="costdemo"&&arg&&/^\d{1,7}(?:[.,]\d{1,2})?$/u.test(arg)){
    const price=Number(arg.replace(",","."));
    const total=used(await personalityStore(db).read(id),now);
    return render(["Модель расходов · "+num(price)+" ₽ за 1 000 запросов","Сегодня · "+total+" запросов ≈ "+num(price*total/1000)+" ₽","За 30 дней при том же темпе ≈ "+num(price*total*30/1000)+" ₽","Без медиа и поправки на длину текста. Не фактический счёт."].join("\n"),[home]);
  }
  return economy(db,id,({bonuses:"bonus",costdemo:"cost"})[cmd]||cmd,now,render);
}