// Isolated public navigation. Never touches private case data or identity stores.
const links = Object.freeze({hub:"https://t.me/robotcyb_bot?startapp=hub",signal:"https://t.me/robotcyb_bot/signal001",eye:"https://t.me/robotcyb_bot/eye",terminal:"https://t.me/robotcyb_bot/terminal"});
const copy={ru:["Выберите приложение RobotCYB","Открыть HUB","Око Вероятности","Игра недоступна в классическом режиме. Откройте через HUB."],en:["Choose a RobotCYB app","Open HUB","Eye of Probability","Classic game unavailable. Open it through HUB."],zh:["选择 RobotCYB 应用","打开 HUB","概率之眼","经典游戏暂不可用。请通过 HUB 打开。"]};
const language=u=>copy[(u?.language_code||"en").slice(0,2)]||copy.en;
const registered=env=>typeof env.SIGNAL_GAME_SHORT_NAME==="string" && /^[a-zA-Z0-9_]{3,30}$/.test(env.SIGNAL_GAME_SHORT_NAME)?env.SIGNAL_GAME_SHORT_NAME:null;
const url=(text,url)=>({text,url});
export async function hubGames(update,env,api){
  const game=registered(env), q=update?.callback_query;
  if(q?.game_short_name){
    if(q.game_short_name!==game)return false;
    await api("answerCallbackQuery",{callback_query_id:q.id,url:"https://c1cad4.github.io/signal-001/"});return true;
  }
  const i=update?.inline_query;
  if(i && /^signal(?:\s*001)?$/i.test((i.query||"").trim()) && game){
    await api("answerInlineQuery",{inline_query_id:i.id,results:[{type:"game",id:"signal001",game_short_name:game}],cache_time:30,is_personal:false});return true;
  }
  const m=update?.message;
  if(!m||!Number.isSafeInteger(m.from?.id)||!Number.isSafeInteger(m.chat?.id)||m.from?.is_bot||m.forward_origin||m.forward_date||m.sender_chat||m.via_bot)return false;
  const match=/^\/(hub|games|play|eye|game)(?:@(robotcyb_bot))?\s*$/i.exec(m.text||"");
  if(!match||!["private","group","supergroup"].includes(m.chat?.type))return false;
  if(m.chat.type==="private"&&m.chat.id!==m.from.id)return false;
  if(m.chat.type!=="private"&&!match[2])return false;
  const t=language(m.from),command=match[1].toLowerCase();
  if(command==="game"&&game){await api("sendGame",{chat_id:m.chat.id,game_short_name:game});return true;}
  let rows=command==="play"?[[url("SIGNAL 001",links.signal)]]:command==="eye"?[[url(t[2],links.eye)]]:[[url(t[1],links.hub)],[url("SIGNAL 001",links.signal)],[url(t[2],links.eye),url("Terminal",links.terminal)]];
  await api("sendMessage",{chat_id:m.chat.id,text:command==="game"?t[3]:t[0],reply_markup:{inline_keyboard:rows}});return true;
}
