// Intents are taken only from the user's command, never the material being processed.
export function draftKind(text){
  const key=(text??"").trim().toLowerCase().replace(/ё/gu,"е").replace(/[.!?]+$/u,"")
    .replace(/^(?:циб[ ,]+)?(?:сделай|напиши|подготовь|составь) (?:из этого |из голосового )?/u,"")
    .replace(/\s+/gu," ");
  if(["подведи итог","выдели задачи","итоги встречи","что решили"].includes(key))return "итоги встречи";
  if(key==="сократи")return "краткий пересказ";
  if(["переведи на английский","переведи на китайский","переведи на русский","краткий пересказ","промпт для музыки","идея постера"].includes(key))return key;
  if(key==="презентацию")return "презентация";
  return ["пост","объявление","сценарий","презентация","контент-план","письмо поставщику","коммерческое предложение","план съемки"].includes(key)?key:null;
}

// Extract only literal fragments. The group has no access to the private store.
export function agreements(text){
  const lines=text.split(/[;\n]+|(?<=[.!?])\s+/u).map(v=>v.trim()).filter(Boolean);
  const groups=[["Решения",/решили|согласовали|договорились|утвердили/iu],
    ["Поручения и обещания",/должен|должна|нужно|задача|ответствен|подготов|пришл|провер|привез|закаж|отправ|обеща|сдела/iu],
    ["Сроки",/сегодня|завтра|понедель|вторник|сред[ауые]|четверг|пятниц|суббот|воскресен|\d{1,2}[:.]\d\d|до \d/iu],
    ["Открытые вопросы",/\?|неясно|уточни|не решили|не согласовали|не определ/iu]];
  const output=["По выбранному сообщению · выдержки"];
  for(const [name,re] of groups){
    const hits=lines.filter(line=>re.test(line)&&(name==="Открытые вопросы"||!groups[3][1].test(line)));
    output.push(name+"\n"+(hits.slice(0,3).map(v=>"• "+(v.length>205?v.slice(0,204)+"…":v)).join("\n")||"Явных формулировок не нашёл.")+(hits.length>3?"\nЕсть ещё фрагменты.":""));
  }
  return output.join("\n\n")+"\n\nСверьте с оригиналом. Задачи не создавал.";
}
