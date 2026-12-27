import { concepts } from "./concepts.js";
import {personalityStore} from "./personality.js";
import {meetingTitle,actionable,blocked,stamp} from "./project-clock.js";
import {everydayStore} from "./everyday.js";

const tokens=s=>new Set((s??"").toLowerCase().replace(/ё/gu,"е").match(/[а-яa-z0-9]{4,}/gu)?.filter(w=>!["цель","работа","нужно","проект","надо","после","сегодня","завтра","через","сделать"].includes(w))??[]);
const price=n=>(n/100).toLocaleString("ru-RU")+" ₽";
export async function focus(db,owner,p,now,zone){
  if(p.memoryPaused)return [];
  const topic=p.personal?.goal||p.personal?.project;
  if(!topic)return [];
  const keys=tokens(topic),topics=concepts(topic);
  const {results}=await db.prepare("SELECT content FROM everyday_items WHERE owner_id=? AND kind='note' AND state='saved' AND title=? ORDER BY created_at DESC,message_id DESC LIMIT 100").bind(owner,meetingTitle).all();
  const open=[],conflicts=[];
  let done=0,total=0;
  for(const row of results){
    let m;
    try{m=JSON.parse(row.content);}catch{continue;}
    if(!Array.isArray(m?.parts))continue;
    for(const a of m.parts){
      if(!actionable(a))continue;
      const source=m.name+" "+a.text;
      const word=[...tokens(source)].find(w=>keys.has(w));
      const match=word||[...concepts(source)].find(w=>topics.has(w));
      if(!match)continue;
      total++;
      if(a.done){done++;continue;}
      const parent=m.parts[a.after];
      if(blocked(m.parts,a)){
        if(a.due && parent?.due>=a.due)conflicts.push("Сверь сроки · "+m.name+" · «"+a.text.slice(0,90)+"» назначено не позже предыдущего шага №"+(a.after+1)+".");
        continue;
      }
      open.push({due:a.due,line:m.name+" · "+a.text.slice(0,110)+(a.due?" · "+(a.due<now?"просрочено · ":"")+stamp(a.due,zone):"")+(word?" (совпало «":" (возможная связь по теме «")+match+"»)"});
    }
  }
  open.sort((a,b)=>(a.due??Infinity)-(b.due??Infinity));
  return total?["По словам и темам в последних 100 протоколах · выполнено "+done+"/"+total+" · /projects",...conflicts.slice(0,1),...open.slice(0,2).map(a=>"→ "+a.line)]:["В последних 100 протоколах нет совпадений по словам цели. /projects"];
}
export function comparison(o){
  const current=o.count*o.current, alternative=o.count*o.offer+o.shipping;
  const delta=current-alternative;
  return [o.name+" · "+o.count+" шт. в месяц",
    "Сейчас "+price(o.current)+" × "+o.count+" = "+price(current),
    "Предложение "+price(o.offer)+" × "+o.count+" + доставка "+price(o.shipping)+" = "+price(alternative),
    delta===0?"Затраты равны.":(delta>0?"Экономия":"Переплата")+" за месяц "+price(Math.abs(delta))+" · за год "+price(Math.abs(delta)*12),
    "При тех же ценах и одной доставке в месяц. Сравни одинаковые упаковки."].join("\n");
}
const example="Экономия комбикорм: 4 по 1400 или 1225 доставка 0";
export async function compass(db,owner,text,now,render){
  if(!/^(?:\/compass|мой ориентир|что с моей целью|сверь мои цели|мои сравнения|забудь сравнения|(?:запомни )?экономия .+:.+)[?!.]*$/iu.test(text))return false;
  const store=personalityStore(db),p=await store.read(owner);
  if(/^забудь сравнения/iu.test(text)){
    await store.set(owner,"comparisons",null,now);
    return render("Сохранённые сравнения удалены.");
  }
  if(p.memoryPaused)return render("Память на паузе. /profile");
  const list=p.comparisons??[];
  if(/^(?:запомни )?экономия /iu.test(text)){
    const m=/^(запомни )?экономия ([а-яёa-z0-9 -]{1,48}):\s*(\d{1,4}) по (\d{1,7}(?:[.,]\d{1,2})?) или (\d{1,7}(?:[.,]\d{1,2})?) доставка (\d{1,7}(?:[.,]\d{1,2})?)[.!]?$/iu.exec(text);
    if(!m||!m[2].trim()||!+m[3])return render("Пример · "+example);
    const cents=s=>Math.round(Number(s.replace(",","."))*100);
    const o={name:m[2].trim().toLowerCase(),count:+m[3],current:cents(m[4]),offer:cents(m[5]),shipping:cents(m[6]),at:now};
    if(!o.current||!o.offer)return render("Укажи положительные цены.");
    const rest=list.filter(i=>i.name!==o.name);
    if(m[1]&&rest.length>=10)return render("Уже есть 10 сравнений. Можно обновить существующее по названию.");
    if(m[1])await store.set(owner,"comparisons",[o,...rest],now);
    return render(comparison(o)+(m[1]?"\nСохранено · Мои сравнения":"\nДля сохранения добавь «Запомни» перед запросом."));
  }
  const zone=await everydayStore(db).timezone(owner);
  if(/^мои сравнения/iu.test(text))return render(list.length?list.map(o=>stamp(o.at,zone)+" · "+comparison(o)).join("\n\n")+"\nЗабудь сравнения":"Пока пусто. Запомни "+example.toLowerCase());
  const a=p.personal??{};
  return render(["Мой ориентир",a.goal?"Цель · "+a.goal:"Пример · Запомни цель: развивать пасеку",a.project&&"Проект · "+a.project,a.progress&&"Прогресс · "+a.progress,a.step&&"Следующий шаг · "+a.step,...await focus(db,owner,p,now,zone),list.length?stamp(list[0].at,zone)+" · "+comparison(list[0]):example,"Команды для настройки · «Утренний план в 09:00», «Вечерние итоги в 20:00», «Включи подсказки». Расписание — /brief","Для товара · Следи за ценой <ссылка> ниже 1200 ₽"].filter(Boolean).join("\n\n"),[[{text:"Проверить дела",callback_data:"auto:scan"},{text:"Профиль",callback_data:"personal:show"}]]);
}
