const styles=new Map([
  ["как друг",["friend","Друг"]],["по-деловому",["partner","Деловой партнёр"]],
  ["прямо",["direct","Жёсткая правда"]],["как философ",["sage","Мудрый философ"]],
  ["как скептик",["skeptic","Язвительный Скептик"]],["как сверхразум",["cold","Холодный Сверхразум"]]
]);
export function styleChoice(text){
  const m=/^(?:циб[ ,]+)?(?:говори|отвечай) (.+?)[.!]*$/iu.exec(text);
  return m && styles.get(m[1].toLowerCase());
}

export function multiList(text){
  const m=/^(?:циб[ ,]+)?(?:(сегодня|завтра)\s+)?(нужно|надо|список дел|план на завтра|план на сегодня)(?:\s*:\s*|\s+)([\s\S]+)$/iu.exec(text);
  if(!m)return null;
  const day=(m[1]||m[2].split(" ")[2]||"").toLowerCase();
  const parts=m[3].split(/[;\n]+|(?:,\s*(?:и\s+)?|\s+и\s+)(?=(?:(?:утром|вечером|днём|завтра|сегодня|в \d{1,2}[:–-]\d{2})\s+)*(?:[а-яё]+ть(?:ся)?|напомни|проверить|привезти|отвезти)(?:\s|$))/iu).map(p=>p.trim()).filter(Boolean);
  if(parts.length<2)return null;
  const source=parts.map(p=>day&&!/сегодня|завтра|через|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье|\d{2}\.\d{2}/iu.test(p)
    ?p.replace(/(^|\s)((?:(?:в|до|к)\s+)?\d{1,2}[:–-]\d{2})(?=\s|$|[.!])/u,"$1"+day+" $2"):p).join("; ");
  return {source,name:day?"План на "+day:"Список дел",shopping:false,multi:true};
}
