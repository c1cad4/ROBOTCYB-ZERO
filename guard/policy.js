import {projectRichMessage} from "./rich-message.js";
// Compare displayed and actual destinations locally. Never fetch user URLs.
function host(value){
  if(typeof value!=="string"||!value||/\s/u.test(value))return "";
  try{
    const url=new URL(/^[a-z][\w+.-]*:\/\//i.test(value)?value:"https://"+value);
    const h=url.hostname.toLowerCase().replace(/^www\./,"").replace(/\.$/,"");
    return /^https?:$/.test(url.protocol)&&h.includes(".")?h:"";
  }catch{return ""}
}
function deceptiveUserInfo(value){
  if(typeof value!=="string"||!/^https?:\/\//iu.test(value))return false;
  try{const u=new URL(value);return Boolean(u.username||u.password)}catch{return false}
}
function suspiciousDestination(text,entities){
  for(const e of entities){
    if(!["text_link","url"].includes(e.type)||!Number.isInteger(e.offset)||!Number.isInteger(e.length)||
       e.offset<0||e.length<1||e.offset+e.length>text.length)continue;
    // Telegram offsets are UTF-16 code units. Slice before normalizing.
    const label=text.slice(e.offset,e.offset+e.length).trim();
    if(deceptiveUserInfo(label)||deceptiveUserInfo(e.url))return true;
    if(e.type==="text_link"){
      const shown=host(label),actual=host(e.url);
      if(shown&&actual&&shown!==actual)return true;
    }
  }
  // Also catch explicit links when Telegram has not supplied URL entities.
  return (text.match(/https?:\/\/[^\s<>"']+/giu)??[]).some(deceptiveUserInfo);
}
// A safety warning must not exempt a second, independent request in the
// same sentence. Associate each secret with the nearest request verb and
// apply negation only to that verb (or a directly coordinated warning).
function credentialRequest(text){
  const verbs=/(?<![\p{L}\p{N}_])(?:введи(?:те)?|вводи(?:те)?|отправь(?:те)?|отправляй(?:те)?|пришли(?:те)?|присылай(?:те)?|сообщи(?:те)?|сообщай(?:те)?|укажи(?:те)?|передай(?:те)?|передавай(?:те)?|send|enter|share)(?![\p{L}\p{N}_])/giu;
  const secret=/(?:seed.?phrase|сид.?фраз|фраз[ау] восстановления|код из (?:смс|телеграм)|private key|код входа|login code)/iu;
  const negation=/(?<![\p{L}\p{N}_])(?:не|never|do not|don['’]t)(?:\s+ever)?\s*$/iu;
  for(const clause of text.split(/[.!?;\n]+/u)){
    const requests=[...clause.matchAll(verbs)];
    let previousEnd=0,previousNegated=false;
    for(const [i,verb] of requests.entries()){
      const start=verb.index,end=start+verb[0].length;
      const prefix=clause.slice(previousEnd,start);
      const negated=negation.test(prefix)||(previousNegated&&/^\s*(?:и|или|and|or)\s*$/iu.test(prefix));
      const target=clause.slice(end,Math.min(end+55,requests[i+1]?.index??clause.length));
      if(!negated&&secret.test(target))return true;
      previousEnd=end;previousNegated=negated;
    }
  }
  return false;
}
export function policy(m,{count,locked,trusted,verified}){
  if(m.sender_chat||!m.from)return "anonymous";
  const text=m.text||m.caption||"";
  const entities=m.text?m.entities||[]:m.caption_entities||[];
  const keyboard=m.reply_markup?.inline_keyboard;
  const rich=m.rich_message===undefined&&keyboard===undefined?null:projectRichMessage(m.rich_message,keyboard);
  if(suspiciousDestination(text,entities)||rich&&suspiciousDestination(rich.text,rich.entities))return "link-mismatch";
  const s=(rich?text+"\n"+rich.text:text).normalize("NFKC").replace(/\p{Cf}/gu,"").replace(/\s+/gu," ").trim();
  const link=Boolean(rich?.entities.length)||/https?:\/\/|(?:t\.me|telegram\.me)\//i.test(s)||entities.some(e=>e.type==="url"||e.type==="text_link");
  if(credentialRequest(s))return "phishing-review";
  if(link&&/(?:получи(?:те)? приз|удвоим вклад|гарантированн.{0,5} прибыль|claim your airdrop|verify your wallet)/iu.test(s))return "scam-review";
  if(rich?.incomplete)return "rich-review";
  // Trust identifies the sender, not the safety of its payload. Prioritize
  // credential and deception signals even during a flood; all events still
  // contribute to the existing rate windows. Bot warnings remain disabled.
  if(m.from.is_bot)return !trusted?"unknown-agent":count>12?"agent-loop":"trusted-agent";
  if(count>7)return "flood";
  if(link&&locked&&!verified)return "link-review";
  return "ok";
}

// Pure local check for agent drafts. No GUARD token, event storage or
// moderation actions are shared with the assistant.
export function safeAgentDraft(text){
  return typeof text==="string"&&text.trim()!==""&&
    policy({from:{is_bot:true},text},{trusted:true,count:1})==="trusted-agent";
}
