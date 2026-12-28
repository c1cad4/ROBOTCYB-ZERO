import {bounded} from "./deadline.js";

export function choices(text,bot){
  const s=text.replace(/^@\w+[,!: ]*/,"").trim();
  if(!s||s.startsWith("/")||/парол|секрет|токен|кошел|болит|умер|потерял|катастроф|трагед|смерт|война|суицид|не удалось|ошибк|сломал|seed.?phrase|private key|password|login code|suicid|died|death|traged|failed|error|injur/iu.test(s))return [];
  if(/^(спасибо|благодарю|thanks|thank you)(?:[\s!.,]|$)/iu.test(s))return ["❤","🙏","👍"];
  if(/^(привет|здравствуй|добрый день|hello|hi)(?:[\s!.,]|$)/iu.test(s))return ["🤝","👍"];
  if(s.endsWith("?"))return ["🤔","👀"];
  if(/^(готово|получилось|ура|сделано|успешно|done)(?:[\s!.,]|$)/iu.test(s))return ["🎉","👏","👍"];
  if(/^(идея|предлагаю|есть идея)(?:[\s!:,.]|$)/iu.test(s))return ["🔥","🤔","👀"];
  return bot?["👀","👍","🤝"]:[];
}

export async function react(m,api,{vary=false}={}){
  if(!Number.isSafeInteger(m?.message_id)||m.message_id<=0||!Number.isSafeInteger(m.chat?.id)||m.forward_origin||m.forward_date||m.sender_chat||m.via_bot||!m.text)return;
  const list=choices(m.text,m.from?.is_bot);
  if(!list.length)return;
  try{
    const chat_id=m.chat.id;
    const chat=await bounded(api("getChat",{chat_id}),1800);
    if(chat?.id!==chat_id)return;
    const eligible=list.filter(e=>chat.available_reactions==null||
      Array.isArray(chat.available_reactions)&&chat.available_reactions.some(r=>r.type==="emoji"&&r.emoji===e));
    // Stable variety across messages; repeat deliveries never change the choice.
    const emoji=eligible[vary?m.message_id%eligible.length:0];
    if(!emoji)return;
    const ok=await bounded(api("setMessageReaction",{chat_id,message_id:m.message_id,
      reaction:[{type:"emoji",emoji}],is_big:false}),1800);
    return ok===true?"confirmed":"unknown";
  }catch(error){
    if(error?.reactionNotVisible)return "not_visible";
    if(Number.isInteger(error?.telegramCode)&&error.telegramCode>=400&&error.telegramCode<500)return "failed";
    return "unknown";
  }
}
