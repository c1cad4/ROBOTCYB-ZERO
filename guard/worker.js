import {projectRichMessage} from "./rich-message.js";
import {caseCommand,purgeCases} from "./cases.js";
import {warn,purgeNotices} from "./notices.js";
const minute=60000;
const id=x=>Number.isSafeInteger(x)&&x>0;
const bind=(db,sql,...args)=>db.prepare(sql).bind(...args);
const changed=async stmt=>(await stmt.run()).meta.changes>0;
const command=/^\/(guard|lockdown|unlock|stats|report|appeal|cases|resolve)(?:@([a-z0-9_]+))?(?:\s|$)/i;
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
export async function processUpdate(u,env,api,now=Date.now()){
  const callback=u.callback_query,m=callback?.message||u.message||u.edited_message;
  const chat=m?.chat?.id,actor=callback?.from||m?.from;
  if(!Number.isSafeInteger(u.update_id)||u.update_id<0||!Number.isSafeInteger(chat)||chat>=0||
    !["group","supergroup"].includes(m.chat.type)||!id(actor?.id)||m.sender_chat||
    !String(env.GUARD_CHATS||"").split(",").includes(String(chat)))return "ignored";
  const db=env.GUARD_DB, user=actor.id;
  const q=(sql,...args)=>bind(db,sql,...args);
  const kind=callback?"click":m.new_chat_members?"join":u.edited_message?"edit":"message";
  if(!await changed(q("INSERT OR IGNORE INTO events(chat,seq,actor,at,kind) VALUES(?,?,?,?,?)",chat,u.update_id,user,now,kind)))return "duplicate";
  const active=env.GUARD_MODE==="challenge";
  const trusted=uid=>String(env.GUARD_TRUSTED_IDS||"").split(",").includes(String(uid));
  const say=(text,extra={})=>api("sendMessage",{chat_id:chat,...(m.is_topic_message?{message_thread_id:m.message_thread_id}:{}),text,...extra});
  const count=async (type,ms,uid=null)=>(await q("SELECT count(*) n FROM events WHERE chat=? AND kind=? AND at>? AND at<=? AND (? IS NULL OR actor=?)",chat,type,now-ms,now,uid,uid).first()).n;
  const verified=async uid=>!!await q("SELECT 1 FROM challenges WHERE chat=? AND actor=? AND verified_until>?",chat,uid,now).first();
  const lock=(until,extend=false)=>q("INSERT INTO rooms VALUES(?,?) ON CONFLICT(chat) DO UPDATE SET locked_until="+(extend?"max(rooms.locked_until,excluded.locked_until)":"excluded.locked_until"),chat,until).run();
  async function joinedPopulation(members){
    // During a rolling upgrade the older schema may not have this optional
    // table. Retain the former event-count detection rather than fail open.
    try{
      await q("INSERT OR IGNORE INTO guard_join_batches(chat,seq,at,members) VALUES(?,?,?,?)",chat,u.update_id,now,members).run();
      const row=await q(`SELECT coalesce(sum(coalesce(b.members,1)),0) n FROM events e
        LEFT JOIN guard_join_batches b ON b.chat=e.chat AND b.seq=e.seq
        WHERE e.chat=? AND e.kind='join' AND e.at>? AND e.at<=?`,chat,now-minute,now).first();
      return row.n;
    }catch(error){
      if(!/no such table|does not exist/i.test(error?.message||""))throw error;
      return count("join",minute);
    }
  }
  async function handle(){
    if(callback){
      const parts=/^g:([a-f0-9]{32}):([1-9])$/.exec(callback.data||"");
      if(!active||!parts||actor.is_bot||!id(m.message_id)||m.forward_origin||m.forward_date||m.via_bot||String(m.from?.id)!==env.GUARD_TOKEN.split(":")[0])return "invalid-click";
      const [,nonce,digit]=parts;
      const row=await q("UPDATE challenges SET tries=tries-1,verified_until=CASE WHEN answer=? THEN ? ELSE 0 END WHERE chat=? AND actor=? AND nonce=? AND expires>? AND tries>0 AND verified_until=0 RETURNING verified_until,tries",+digit,now+7*1440*minute,chat,user,nonce,now).first();
      const ok=row?.verified_until>now;
      await api("answerCallbackQuery",{callback_query_id:callback.id,text:ok?"Проверка пройдена":row?"Осталось попыток: "+row.tries:"Проверка недоступна"});
      if(ok)await api("deleteMessage",{chat_id:chat,message_id:m.message_id});
      return ok?"verified":row?"wrong":"invalid-click";
    }
    if(kind==="join"){
      if(!Array.isArray(m.new_chat_members)||!m.new_chat_members.length)return "invalid-join";
      const members=Math.min(10000,new Set(m.new_chat_members.filter(member=>id(member?.id)).map(member=>member.id)).size);
      if(!members)return "invalid-join";
      const raid=members>=10||await joinedPopulation(members)>=10;
      // Record large individual batches as well, so later smaller batches in
      // the same window cannot resume interactive prompts.
      if(members>=10)await joinedPopulation(members);
      if(raid)await lock(now+10*minute,true);
      let result=raid?"raid":"join";
      for(const member of m.new_chat_members){
        if(!id(member?.id))continue;
        if(member.is_bot){if(!trusted(member.id)&&!raid)result="unknown-agent";continue}
        if(!active||raid||m.new_chat_members.length>3||await verified(member.id))continue;
        const nonce=crypto.randomUUID().replaceAll("-",""),a=crypto.getRandomValues(new Uint8Array(2));
        const x=1+a[0]%4,y=1+a[1]%5;
        if(!await changed(q("INSERT INTO challenges(chat,actor,nonce,answer,expires,tries) VALUES(?,?,?,?,?,3) ON CONFLICT(chat,actor) DO UPDATE SET nonce=excluded.nonce,answer=excluded.answer,expires=excluded.expires,tries=3,verified_until=0 WHERE challenges.expires<=? AND challenges.verified_until<=?",chat,member.id,nonce,x+y,now+minute,now,now)))continue;
        const buttons=Array.from({length:9},(_,i)=>({text:String(i+1),callback_data:"g:"+nonce+":"+(i+1)}));
        await say("🛡 GUARD · "+String(member.first_name||"Участник").replace(/[\r\n@]/g," ").slice(0,30)+", сколько будет "+x+" + "+y+"? 60 секунд.",{reply_markup:{inline_keyboard:[buttons.slice(0,3),buttons.slice(3,6),buttons.slice(6)]}});
      }
      return result;
    }
    // Edits and new messages share one window. Exclude later events.
    const n=(await q("SELECT count(*) n FROM events WHERE chat=? AND actor=? AND kind IN ('message','edit') AND at>? AND at<=?",chat,user,now-10000,now).first()).n;
    const cmd=kind==="message"&&!actor.is_bot&&!m.forward_origin&&!m.forward_date&&!m.via_bot&&command.exec(m.text||"");
    if(cmd&&(!cmd[2]||cmd[2].toLowerCase()===env.GUARD_USERNAME)){
      if(n>7)return "flood";
      const op=cmd[1].toLowerCase();
      const isAdmin=async()=>{const role=await api("getChatMember",{chat_id:chat,user_id:user});
        return role?.user?.id===user&&(role.status==="creator"||role.status==="administrator"&&role.can_restrict_members===true)};
      if(["report","appeal","cases","resolve"].includes(op)){
        if(env.GUARD_CASES!=="on")return ["report","appeal"].includes(op)?op:"observe-command";
        return caseCommand({op,args:m.text.slice(cmd[0].length).trim(),m,u,chat,user,now,q,say,active,isAdmin,guardId:env.GUARD_TOKEN.split(":")[0]});
      }
      if(!active)return "observe-command";
      if(!await isAdmin())return "denied";
      if(op==="lockdown"||op==="unlock")await lock(op==="unlock"?0:now+10*minute);
      const room=await q("SELECT locked_until FROM rooms WHERE chat=?",chat).first();
      const stats=await q("SELECT count(*) n FROM events WHERE chat=? AND at>? AND result IN ('flood','rich-review','phishing-review','link-mismatch','scam-review','unknown-agent','link-review','agent-loop','raid','report','appeal','report-open','appeal-open')",chat,now-1440*minute).first();
      await say("🛡 GUARD · Проверка входа. Усиленный анализ ссылок: "+(room?.locked_until>now?"вкл":"выкл")+". Сигналов за сутки: "+stats.n+". Автоблокировки отключены.");
      return op;
    }
    const locked=(await q("SELECT locked_until FROM rooms WHERE chat=?",chat).first())?.locked_until>now;
    return policy(m,{count:n,locked,trusted:trusted(user),verified:locked&&await verified(user)});
  }
  let result="uncertain";
  try{result=await handle();await warn({env,m,kind,actor,result,now,q,api});return result}
  finally{await q("UPDATE events SET result=? WHERE chat=? AND seq=?",result,chat,u.update_id).run()}
}
export async function purge(db,now){
  await purgeCases(db,now);
  await purgeNotices(db,now);
  try{await bind(db,"DELETE FROM guard_join_batches WHERE at<?",now-7*1440*minute).run()}
  catch(error){if(!/no such table|does not exist/i.test(error?.message||""))throw error;}
  await db.batch([bind(db,"DELETE FROM events WHERE at<?",now-7*1440*minute),bind(db,"DELETE FROM challenges WHERE expires<=? AND verified_until<=?",now,now),bind(db,"DELETE FROM rooms WHERE locked_until<=?",now)]);
}
const observerMethods = new Set(["getMe","getWebhookInfo","getChat","getChatMember","getUpdates"]);
export function telegram(token,{fetcher=globalThis.fetch,readOnly=false}={}){
  return async(method,body={})=>{
    if(readOnly&&!observerMethods.has(method))throw Error("observer-method");
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),6000);
    try{
      let response;
      try{
        response=await fetcher("https://api.telegram.org/bot"+token+"/"+method,{
          method:"POST",redirect:"manual",headers:{"content-type":"application/json"},
          body:JSON.stringify(body),signal:controller.signal
        });
      }catch{throw Error(controller.signal.aborted?"telegram-timeout":"telegram-transport")}
      if(response.status>=300&&response.status<400)throw Error("telegram-redirect");
      if(!response.ok)throw Error("telegram-http-"+response.status);
      let data;
      try{data=await response.json()}catch{throw Error("telegram-json")}
      if(data?.ok!==true)throw Error("telegram-api");
      return data.result;
    }finally{clearTimeout(timer)}
  };
}
function observerConfigured(env){
  return env.GUARD_TRANSPORT==="poll"&&env.GUARD_MODE==="observe"&&env.GUARD_TOKEN&&
    /^-[1-9]\d*$/.test(env.GUARD_CHATS)&&Number.isSafeInteger(Number(env.GUARD_CHATS));
}
async function observerIdentity(env,call,chat){
  const me=await call("getMe");
  if(!me?.is_bot||!id(me.id)||me.username?.toLowerCase()!=="robotcyb_guard_bot"||
     String(me.id)!==env.GUARD_TOKEN.split(":")[0])return "wrong-bot";
  const hook=await call("getWebhookInfo");
  if(hook?.url!=="")return "webhook-present";
  const group=await call("getChat",{chat_id:chat});
  if(group?.id!==chat||group.title!=="robotcyb agent"||group.username||group.active_usernames?.length||group.is_forum===true||group.has_visible_history===true||
     !["group","supergroup"].includes(group.type))return "wrong-room";
  const member=await call("getChatMember",{chat_id:chat,user_id:me.id});
  if(member?.user?.id!==me.id||member.status!=="member")return "membership-required";
  return "ready";
}

// Internal staging probe. No public route, queue access, cursor writes or moderation.
export async function observerReadiness(env,fetcher=globalThis.fetch){
  const db=env.GUARD_DB;
  if(!observerConfigured(env)||!db||[env.DB,env.AGENT_ROOM_DB,env.MARKET_DB].includes(db))return "configuration";
  try{
    for(const fields of [
      "singleton,cursor,updated_at,state FROM guard_poll",
      "chat,seq,actor,at,kind,result FROM events",
      "chat,locked_until FROM rooms",
      "chat,actor,nonce,answer,expires,tries,verified_until FROM challenges",
      "chat,seq,at,members FROM guard_join_batches",
      "chat,case_id,reporter,target,target_message,category,state,created_at,updated_at,appealed_at FROM guard_cases",
      "chat,attempted_at,category,outcome FROM guard_notices",
    ])await db.prepare("SELECT "+fields+" LIMIT 0").first();
  }catch{return "schema"}
  try{
    return await observerIdentity(env,telegram(env.GUARD_TOKEN,{fetcher,readOnly:true}),Number(env.GUARD_CHATS));
  }catch{return "unavailable"}
}
export async function observePoll(env,api,now){
  if(!observerConfigured(env))return;
  const db=env.GUARD_DB,chat=Number(env.GUARD_CHATS);
  const old=await bind(db,"SELECT cursor FROM guard_poll WHERE singleton=?",1).first();
  let cursor=old?.cursor||0,state="unavailable",stage="preflight";
  const call=(method,body)=>{stage=method;return api(method,body)};
  try{
    const readiness=await observerIdentity(env,call,chat);
    if(readiness!=="ready"){state=readiness;return}
    const updates=await call("getUpdates",{offset:cursor,timeout:0,limit:20,allowed_updates:["message","edited_message"]});
    stage="events";
    if(!Array.isArray(updates))throw Error("telegram-json");
    let processed=0;
    // A returned batch cannot skip smaller valid IDs merely because their
    // positions were shuffled. Acknowledgement still follows processing.
    const ordered=updates.filter(u=>Number.isSafeInteger(u?.update_id)&&u.update_id>=0&&u.update_id<Number.MAX_SAFE_INTEGER)
      .sort((a,b)=>a.update_id-b.update_id);
    for(const update of ordered){
      if(update.update_id<cursor)continue;
      const m=update.message||update.edited_message;
      const timestamp=update.edited_message?m?.edit_date:m?.date;
      // Do not collapse a minute of legitimate traffic into a ten-second burst.
      const at=timestamp*1000;
      if(m?.chat?.id===chat&&id(timestamp)&&at<=now+15000&&now-at<=300000){
        const result=await processUpdate(update,env,async()=>{throw Error("observer cannot send")},at);
        if(!["ignored","duplicate"].includes(result))processed++;
      }
      cursor=update.update_id+1;
    }
    state=processed?"observed":"idle";
  }catch(error){
    const reason=/^telegram-(timeout|transport|redirect|http-[1-5][0-9]{2}|json|api)$/.test(error?.message??"")?error.message:"failed";
    state="unavailable:"+stage+":"+reason;
  }finally{
    await bind(db,`INSERT INTO guard_poll VALUES(1,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET cursor=max(cursor,excluded.cursor),updated_at=excluded.updated_at,state=excluded.state
      WHERE guard_poll.updated_at<=excluded.updated_at`,cursor,now,state).run();
  }
}
// The interactive webhook must not trust a cached allowlist or the Chat
// object supplied by the incoming update to establish current room privacy.
// This also prevents a repurposed room from receiving challenges, case
// notices or callback actions. Observation polling is unchanged.
export async function webhookUpdate(update,env,api,now=Date.now()){
  const m=update?.callback_query?.message||update?.message||update?.edited_message;
  const chat=m?.chat?.id;
  if(!Number.isSafeInteger(chat)||chat>=0||!String(env.GUARD_CHATS||"").split(",").includes(String(chat)))return "ignored";
  if(env.GUARD_MODE==="challenge"){
    // Interactive acceptance is explicitly limited to one isolated room.
    if(env.GUARD_CHATS!==String(chat)||env.GUARD_USERNAME!=="robotcyb_guard_bot"||!/^\d+:/.test(env.GUARD_TOKEN||""))return "blocked-config";
    if(m.chat.username||m.chat.active_usernames?.length||m.chat.is_forum||m.chat.has_visible_history||m.is_topic_message||m.message_thread_id!=null)return "blocked-room";
    const me=await api("getMe",{});
    if(!me?.is_bot||String(me.id)!==env.GUARD_TOKEN.split(":")[0]||me.username?.toLowerCase()!==env.GUARD_USERNAME)return "blocked-bot";
    const room=await api("getChat",{chat_id:chat});
    if(room?.id!==chat||room.title!=="robotcyb agent"||room.username||room.active_usernames?.length||room.is_forum===true||room.has_visible_history===true||!["group","supergroup"].includes(room.type))return "blocked-room";
    const member=await api("getChatMember",{chat_id:chat,user_id:me.id});
    if(member?.user?.id!==me.id||member.status!=="member")return "blocked-membership";
    // Fresh message/update or callback (its original prompt can be up to a
    // minute old); edits use edit_date. No stale challenge on delayed queues.
    const timestamp=update.edited_message?m.edit_date:m.date;
    if(!id(timestamp)||timestamp*1000>now+15000||now-timestamp*1000>120000)return "blocked-stale";
  }
  return processUpdate(update,env,api,now);
}
export default {
  scheduled(event,env,ctx){
    if(event.cron==="17 2 * * *")ctx.waitUntil(purge(env.GUARD_DB,event.scheduledTime));
    if(event.cron==="* * * * *")ctx.waitUntil(observePoll(env,telegram(env.GUARD_TOKEN,{readOnly:true}),event.scheduledTime));
  },
  async fetch(req,env){
    if(env.GUARD_TRANSPORT==="poll"||req.method!=="POST"||new URL(req.url).pathname!=="/guard")return new Response(null,{status:404});
    if(!env.GUARD_SECRET||env.GUARD_SECRET.length<32||req.headers.get("X-Telegram-Bot-Api-Secret-Token")!==env.GUARD_SECRET)return new Response(null,{status:403});
    if(!env.GUARD_DB||!env.GUARD_TOKEN||!env.GUARD_CHATS)return new Response(null,{status:503});
    try{await webhookUpdate(await req.json(),env,telegram(env.GUARD_TOKEN));return new Response("ok")}
    catch{return new Response(null,{status:503})}
  }
};
