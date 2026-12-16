import {bounded} from "./deadline.js";
import {chatCompletion} from "./chat-provider.js";

const styles={
  друг:"Говори тепло, просто и без фамильярности.",
  философ:"Предложи взглянуть на привычное с неожиданной стороны.",
  скептик:"С лёгкой иронией проверь привычное предположение, уважай людей.",
  ведущий:"Помоги участникам обменяться практическим опытом."
};
const formats=["личный опыт без личных данных","выбор из двух вариантов","мысленный эксперимент","практический совет"];
const themes={ии:"искусственный интеллект",идеи:"идеи для совместных проектов",ферма:"фермерство и хозяйство"};
export const validStyle=s=>s==="база"||Object.hasOwn(styles,s);
export const tone=s=>Object.hasOwn(styles,s)?styles[s]:"";
const normalize=s=>s.toLowerCase().replaceAll("ё","е").replace(/[^а-я0-9]/gu,"");

function format(c){
  const order=formats.map((_,i)=>(i+c.index)%formats.length);
  const score=i=>((c.hits?.[i]||0)+1)/((c.tries?.[i]||0)+2);
  if(c.index<4||c.index%3===0)return order[0];
  return order.filter(i=>i!==c.format).sort((a,b)=>score(b)-score(a))[0];
}

export async function promptFor(c,bank,ai){
  const recent=c.recent||[];
  const f=format(c);
  if(ai&&tone(c.style)&&Object.hasOwn(themes,c.topic)){
    try{
      const result=await bounded(chatCompletion(ai,{messages:[
        {role:"system",content:"Напиши один короткий открытый вопрос для Telegram на русском, до 180 символов. Только вопрос без приветствия, ссылок, имён, просьб о личных данных, рекламы и призывов к покупке. "+tone(c.style)},
        {role:"user",content:"Тема — "+themes[c.topic]+". Формат — "+formats[f]+". Ориентир для нового вопроса — "+bank[c.index%bank.length]}
      ],max_tokens:125}),4500);
      const q=result.response.trim();
      if(/^[А-ЯЁ][а-яёА-Я ,«»—–\-:]{14,178}\?$/u.test(q)&&
        !/парол|телефон|адрес|документ|карт[ыу]|токен|секрет|купите|переведите|подпиш|контакт|паспорт|кошел|логин/iu.test(q)&&
        !recent.includes(normalize(q)))return {q,f};
    }catch{ /* A scheduled prompt can always use the local bank. */ }
  }
  const choices=bank.map((_,i)=>bank[(c.index+i)%bank.length]);
  return {q:choices.find(q=>!recent.includes(normalize(q)))||choices[0],f:null};
}
export function recordPrompt(c,{q,f}){
  c.recent=[...(c.recent||[]),normalize(q)].slice(-7);
  c.format=f;
  if(f!==null){c.tries??=[0,0,0,0];c.tries[f]++;}
}
export function recordResponse(c){
  c.answered=(c.answered||0)+1;
  if(Number.isInteger(c.format)){c.hits??=[0,0,0,0];c.hits[c.format]++;}
}
