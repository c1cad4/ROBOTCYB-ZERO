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
export async function observePoll(env,api,now){
  if(env.GUARD_TRANSPORT!=="poll"||env.GUARD_MODE!=="observe"||!env.GUARD_TOKEN||
     !/^-[1-9]\d*$/.test(env.GUARD_CHATS)||!Number.isSafeInteger(Number(env.GUARD_CHATS)))return;
  const db=env.GUARD_DB,chat=Number(env.GUARD_CHATS);
  const old=await bind(db,"SELECT cursor FROM guard_poll WHERE singleton=?",1).first();
  let cursor=old?.cursor||0,state="unavailable",stage="preflight";
  const call=(method,body)=>{stage=method;return api(method,body)};
  try{
    const me=await call("getMe");
    if(!me?.is_bot||!id(me.id)||me.username?.toLowerCase()!=="robotcyb_guard_bot"||
       String(me.id)!==env.GUARD_TOKEN.split(":")[0]){state="wrong-bot";return}
    const hook=await call("getWebhookInfo");
    if(hook?.url!==""){state="webhook-present";return}
    const group=await call("getChat",{chat_id:chat});
    if(group?.id!==chat||group.title!=="robotcyb agent"||group.username||group.active_usernames?.length||
       !["group","supergroup"].includes(group.type)){state="wrong-room";return}
    const member=await call("getChatMember",{chat_id:chat,user_id:me.id});
    if(member?.user?.id!==me.id||member.status!=="member"){state="membership-required";return}
    const updates=await call("getUpdates",{offset:cursor,timeout:0,limit:20,allowed_updates:["message","edited_message"]});
    stage="events";
    if(!Array.isArray(updates))throw Error("telegram-json");
    let processed=0;
    for(const update of updates){
      if(!Number.isSafeInteger(update.update_id)||update.update_id<cursor)continue;
      const m=update.message||update.edited_message;
      if(m?.chat?.id===chat&&Number.isSafeInteger(m.date)&&Math.abs(now-(m.edit_date||m.date)*1000)<=300000){
        const result=await processUpdate(update,env,async()=>{throw Error("observer cannot send")},now);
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
export default {
  scheduled(event,env,ctx){
    if(event.cron==="17 2 * * *")ctx.waitUntil(purge(env.GUARD_DB,event.scheduledTime));
    if(event.cron==="* * * * *")ctx.waitUntil(observePoll(env,telegram(env.GUARD_TOKEN,{readOnly:true}),event.scheduledTime));
  },
  async fetch(req,env){
    if(env.GUARD_TRANSPORT==="poll"||req.method!=="POST"||new URL(req.url).pathname!=="/guard")return new Response(null,{status:404});
    if(!env.GUARD_SECRET||env.GUARD_SECRET.length<32||req.headers.get("X-Telegram-Bot-Api-Secret-Token")!==env.GUARD_SECRET)return new Response(null,{status:403});
    if(!env.GUARD_DB||!env.GUARD_TOKEN||!env.GUARD_CHATS)return new Response(null,{status:503});
    try{await processUpdate(await req.json(),env,telegram(env.GUARD_TOKEN));return new Response("ok")}
    catch{return new Response(null,{status:503})}
  }
};
