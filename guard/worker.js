const minute=60000;
const id=x=>Number.isSafeInteger(x)&&x>0;
const bind=(db,sql,...args)=>db.prepare(sql).bind(...args);
const changed=async stmt=>(await stmt.run()).meta.changes>0;
const command=/^\/(guard|lockdown|unlock|stats|report|appeal)(?:@([a-z0-9_]+))?(?:\s|$)/i;
export function policy(m,{count,locked,trusted,verified}){
  if(m.sender_chat||!m.from)return "anonymous";
  if(m.from.is_bot)return trusted?(count>12?"agent-loop":"trusted-agent"):"unknown-agent";
  const s=(m.text||m.caption||"").normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g,"");
  if(count>7)return "flood";
  if(/(?:введи|отправь|пришли|send|enter).{0,35}(?:seed phrase|сид.?фраз|код из (?:смс|телеграм)|private key)/iu.test(s))return "phishing-review";
  const link=/https?:\/\/|(?:t\.me|telegram\.me)\//i.test(s)||[...(m.entities||[]),...(m.caption_entities||[])].some(e=>["url","text_link"].includes(e.type));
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
  const count=async (type,ms,uid=null)=>(await q("SELECT count(*) n FROM events WHERE chat=? AND kind=? AND at>? AND (? IS NULL OR actor=?)",chat,type,now-ms,uid,uid).first()).n;
  const verified=async uid=>!!await q("SELECT 1 FROM challenges WHERE chat=? AND actor=? AND verified_until>?",chat,uid,now).first();
  const lock=until=>q("INSERT INTO rooms VALUES(?,?) ON CONFLICT(chat) DO UPDATE SET locked_until=excluded.locked_until",chat,until).run();
  async function handle(){
    if(callback){
      const parts=/^g:([a-f0-9]{32}):([1-9])$/.exec(callback.data||"");
      if(!active||!parts||actor.is_bot||String(m.from?.id)!==env.GUARD_TOKEN.split(":")[0])return "invalid-click";
      const [,nonce,digit]=parts;
      const row=await q("UPDATE challenges SET tries=tries-1,verified_until=CASE WHEN answer=? THEN ? ELSE 0 END WHERE chat=? AND actor=? AND nonce=? AND expires>? AND tries>0 AND verified_until=0 RETURNING verified_until,tries",+digit,now+7*1440*minute,chat,user,nonce,now).first();
      const ok=row?.verified_until>now;
      await api("answerCallbackQuery",{callback_query_id:callback.id,text:ok?"Проверка пройдена":row?"Осталось попыток: "+row.tries:"Проверка недоступна"});
      if(ok)await api("deleteMessage",{chat_id:chat,message_id:m.message_id});
      return ok?"verified":row?"wrong":"invalid-click";
    }
    if(kind==="join"){
      const raid=await count("join",minute)>=10;
      if(raid)await lock(now+10*minute);
      let result=raid?"raid":"join";
      for(const member of m.new_chat_members){
        if(!id(member.id))continue;
        if(member.is_bot){if(!trusted(member.id))result="unknown-agent";continue}
        if(!active||raid||m.new_chat_members.length>3||await verified(member.id))continue;
        const nonce=crypto.randomUUID().replaceAll("-",""),a=crypto.getRandomValues(new Uint8Array(2));
        const x=1+a[0]%4,y=1+a[1]%5;
        if(!await changed(q("INSERT INTO challenges(chat,actor,nonce,answer,expires,tries) VALUES(?,?,?,?,?,3) ON CONFLICT(chat,actor) DO UPDATE SET nonce=excluded.nonce,answer=excluded.answer,expires=excluded.expires,tries=3,verified_until=0 WHERE challenges.expires<=? AND challenges.verified_until<=?",chat,member.id,nonce,x+y,now+minute,now,now)))continue;
        const buttons=Array.from({length:9},(_,i)=>({text:String(i+1),callback_data:"g:"+nonce+":"+(i+1)}));
        await say("🛡 GUARD · "+String(member.first_name||"Участник").replace(/[\r\n@]/g," ").slice(0,30)+", сколько будет "+x+" + "+y+"? 60 секунд.",{reply_markup:{inline_keyboard:[buttons.slice(0,3),buttons.slice(3,6),buttons.slice(6)]}});
      }
      return result;
    }
    const n=await count(kind,10000,user);
    const cmd=kind==="message"&&!actor.is_bot&&!m.forward_origin&&!m.via_bot&&command.exec(m.text||"");
    if(cmd&&(!cmd[2]||cmd[2].toLowerCase()===env.GUARD_USERNAME)){
      if(n>7)return "flood";
      const op=cmd[1].toLowerCase();
      if(["report","appeal"].includes(op))return op;
      if(!active)return "observe-command";
      const role=await api("getChatMember",{chat_id:chat,user_id:user});
      if(role?.user?.id!==user||!(role.status==="creator"||role.status==="administrator"&&role.can_restrict_members))return "denied";
      if(op==="lockdown"||op==="unlock")await lock(op==="unlock"?0:now+10*minute);
      const room=await q("SELECT locked_until FROM rooms WHERE chat=?",chat).first();
      const stats=await q("SELECT count(*) n FROM events WHERE chat=? AND at>? AND result IN ('flood','phishing-review','unknown-agent','link-review','agent-loop','raid','report','appeal')",chat,now-1440*minute).first();
      await say("🛡 GUARD · Проверка входа. Усиленный анализ ссылок: "+(room?.locked_until>now?"вкл":"выкл")+". Сигналов за сутки: "+stats.n+". Автоблокировки отключены.");
      return op;
    }
    const locked=(await q("SELECT locked_until FROM rooms WHERE chat=?",chat).first())?.locked_until>now;
    return policy(m,{count:n,locked,trusted:trusted(user),verified:locked&&await verified(user)});
  }
  let result="uncertain";
  try{result=await handle();return result}
  finally{await q("UPDATE events SET result=? WHERE chat=? AND seq=?",result,chat,u.update_id).run()}
}
export async function purge(db,now){
  await db.batch([bind(db,"DELETE FROM events WHERE at<?",now-7*1440*minute),bind(db,"DELETE FROM challenges WHERE expires<=? AND verified_until<=?",now,now),bind(db,"DELETE FROM rooms WHERE locked_until<=?",now)]);
}
export default {
  scheduled(event,env,ctx){ctx.waitUntil(purge(env.GUARD_DB,event.scheduledTime))},
  async fetch(req,env){
    if(req.method!=="POST"||new URL(req.url).pathname!=="/guard")return new Response(null,{status:404});
    if(!env.GUARD_SECRET||env.GUARD_SECRET.length<32||req.headers.get("X-Telegram-Bot-Api-Secret-Token")!==env.GUARD_SECRET)return new Response(null,{status:403});
    if(!env.GUARD_DB||!env.GUARD_TOKEN||!env.GUARD_CHATS)return new Response(null,{status:503});
    const api=async(method,body)=>{
      const r=await fetch("https://api.telegram.org/bot"+env.GUARD_TOKEN+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
      const data=await r.json();
      if(!r.ok||!data.ok)throw Error("Telegram failed");
      return data.result;
    };
    try{await processUpdate(await req.json(),env,api);return new Response("ok")}
    catch{return new Response(null,{status:503})}
  }
};
