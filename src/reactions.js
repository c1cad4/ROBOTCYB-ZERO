import {bounded} from "./deadline.js";

export function choices(text,bot){
  const s=text.replace(/^@\w+[,!: ]*/,"").trim();
  if(!s||s.startsWith("/")||/парол|секрет|токен|кошел|болит|умер|потерял|катастроф|трагед|смерт|война|суицид|не удалось|ошибк|сломал/iu.test(s))return [];
  if(/^(спасибо|благодарю|thanks|thank you)(?:[\s!.,]|$)/iu.test(s))return ["❤","🙏","👍"];
  if(/^(привет|здравствуй|добрый день|hello|hi)(?:[\s!.,]|$)/iu.test(s))return ["🤝","👍"];
  if(s.endsWith("?"))return ["🤔","👀"];
  if(/^(готово|получилось|ура|сделано|успешно|done)(?:[\s!.,]|$)/iu.test(s))return ["🎉","👏","👍"];
  if(/^(идея|предлагаю|есть идея)(?:[\s!:,.]|$)/iu.test(s))return ["🔥","🤔","👀"];
  return bot?["👀"]:[];
}

export async function react(m,api){
  if(!m?.message_id||m.forward_origin||m.forward_date||m.sender_chat||m.via_bot||!m.text)return;
  const list=choices(m.text,m.from?.is_bot);
  if(!list.length)return;
  try{
    const chat_id=m.chat.id;
    const chat=await bounded(api("getChat",{chat_id}),1800);
    if(chat?.id!==chat_id)return;
    const emoji=list.find(e=>chat.available_reactions==null||
      chat.available_reactions.some(r=>r.type==="emoji"&&r.emoji===e));
    if(emoji)await bounded(api("setMessageReaction",{chat_id,message_id:m.message_id,
      reaction:[{type:"emoji",emoji}],is_big:false}),1800);
  }catch{console.warn("telegram_reaction_unavailable");}
}
