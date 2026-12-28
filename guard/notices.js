// Warning-only pilot. One durable attempt per room/minute, no user identifiers,
// no quotes of untrusted content, no restriction or deletion methods.
const minute=60000;
const messages={
  'phishing-review':'Не отправляйте коды входа, приватные ключи или фразы восстановления. Проверьте запрос у модератора.',
  'link-mismatch':'Адрес ссылки выглядит необычно. Проверьте домен перед переходом.',
  'scam-review':'Осторожно с обещаниями наград и гарантированной прибыли. Проверьте источник.',
  'flood':'Слишком много сообщений за короткое время. Пожалуйста, снизьте темп.',
  'raid':'Замечена серия вступлений. Модератору стоит проверить новые аккаунты.'
};
export async function warn({env,m,kind,actor,result,now,q,api}){
  if(env.GUARD_MODE!=='challenge'||env.GUARD_WARNINGS!=='on'||env.GUARD_TRANSPORT==='poll'||
     actor.is_bot||!Object.hasOwn(messages,result)||m.chat.username||m.chat.active_usernames?.length||
     !/^-[1-9]\d*$/.test(env.GUARD_CHATS)||String(m.chat.id)!==env.GUARD_CHATS)return;
  // Never publish a warning for a stale delivery or a forwarded message.
  const at=(kind==='edit'?m.edit_date:m.date)*1000;
  if(!Number.isSafeInteger(at)||at<=0||at>now+15000||now-at>120000||
     m.forward_origin||m.forward_date||m.via_bot)return;
  const chat=m.chat.id;
  const claimed=await q(`INSERT INTO guard_notices(chat,attempted_at,category,outcome)
    VALUES(?,?,?,'uncertain') ON CONFLICT(chat) DO UPDATE SET attempted_at=excluded.attempted_at,
    category=excluded.category,outcome='uncertain'
    WHERE guard_notices.attempted_at<=excluded.attempted_at-60000 RETURNING chat`,chat,now,result).first();
  if(!claimed)return;
  let outcome='uncertain';
  try{
    // Do not assume a group remains private or has not been repurposed.
    const room=await api('getChat',{chat_id:chat});
    if(room?.id!==chat||room.title!=='robotcyb agent'||room.username||room.active_usernames?.length||
      room.is_forum===true||room.has_visible_history===true||!['group','supergroup'].includes(room.type)){
      outcome='blocked';return;
    }
    const sent=await api('sendMessage',{chat_id:chat,text:'🛡 GUARD · '+messages[result],
      link_preview_options:{is_disabled:true},disable_notification:true});
    if(Number.isSafeInteger(sent?.message_id)&&sent.message_id>0&&sent.chat?.id===chat)outcome='confirmed';
  }catch{/* Ambiguous delivery must not cause another attempt in the window. */}
  finally{await q('UPDATE guard_notices SET outcome=? WHERE chat=? AND attempted_at=?',outcome,chat,now).run()}
}
export async function purgeNotices(db,now){
  try{await db.prepare('DELETE FROM guard_notices WHERE attempted_at<=?').bind(now-7*1440*minute).run()}
  catch(e){if(!/no such table|does not exist/i.test(e?.message||''))throw e}
}
