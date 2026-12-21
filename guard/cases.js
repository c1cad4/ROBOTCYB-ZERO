// Case records are scoped to one chat, store no message content, and never
// issue moderation actions. Commands are handled only after update dedup.
const day=86400000, ttl=7*day;
const positive=x=>Number.isSafeInteger(x)&&x>0;
const caseId=x=>/^[1-9]\d{0,14}$/.test(x||'')&&positive(Number(x))?Number(x):null;
export async function caseCommand({op,args,m,u,chat,user,now,q,say,active,isAdmin,guardId}){
 const notify=async text=>{if(active)await say(text)};
 if(op==='report'){
  const target=m.reply_to_message;
  const category=args||'other';
  if(!['spam','scam','abuse','other'].includes(category)||!positive(u.update_id)||
     !positive(target?.message_id)||target.chat?.id!==chat||!positive(target.from?.id)||
     target.from.id===user||String(target.from.id)===guardId||target.sender_chat||m.external_reply||
     (m.is_topic_message||target.is_topic_message)&&m.message_thread_id!==target.message_thread_id){
   await notify('Ответьте на сообщение: /report spam, scam, abuse или other.');return 'invalid-report';
  }
  // Atomic per-reporter daily cap and dedup across different update IDs.
  const row=await q(`INSERT OR IGNORE INTO guard_cases(chat,case_id,reporter,target,target_message,category,state,created_at,updated_at)
    SELECT ?,?,?,?,?,?,'open',?,?
    WHERE (SELECT count(*) FROM guard_cases WHERE chat=? AND reporter=? AND created_at>?)<5
    RETURNING case_id`,chat,u.update_id,user,target.from.id,target.message_id,category,now,now,chat,user,now-day).first();
  if(!row){
   const old=await q('SELECT case_id FROM guard_cases WHERE chat=? AND reporter=? AND target_message=?',chat,user,target.message_id).first();
   await notify(old?'Жалоба #'+old.case_id+' уже зарегистрирована.':'Лимит жалоб на сегодня.');
   return old?'duplicate-report':'report-rate-limit';
  }
  await notify('Жалоба #'+row.case_id+' зарегистрирована. Решение принимает модератор.');return 'report-open';
 }
 if(op==='appeal'){
  const n=caseId(args);if(!n)return 'invalid-appeal';
  const row=await q(`UPDATE guard_cases SET state='appealed',appealed_at=?,updated_at=?
    WHERE chat=? AND case_id=? AND target=? AND state='confirmed' AND appealed_at IS NULL
      AND created_at>? RETURNING case_id`,now,now,chat,n,user,now-ttl).first();
  await notify(row?'Апелляция #'+n+' принята.':'Апелляция недоступна.');
  return row?'appeal-open':'invalid-appeal';
 }
 // OBSERVE cannot consult admin APIs, message the room, or resolve cases.
 if(!active)return 'observe-command';
 if(!await isAdmin())return 'denied';
 if(op==='cases'){
  if(args)return 'invalid-case-command';
  const row=await q(`SELECT count(*) n,
    count(*) FILTER(WHERE state='open') pending,
    count(*) FILTER(WHERE state='appealed') appeals
    FROM guard_cases WHERE chat=? AND created_at>?`,chat,now-ttl).first();
  await notify('GUARD · Жалоб за 7 дней: '+row.n+'. Открыто: '+row.pending+'. Апелляций: '+row.appeals+'.');return 'case-stats';
 }
 if(op==='resolve'){
  const match=/^([1-9]\d{0,14})\s+(confirm|dismiss)$/.exec(args);
  if(!match||!caseId(match[1]))return 'invalid-case-command';
  const n=caseId(match[1]),state=match[2]==='confirm'?'confirmed':'dismissed';
  const row=await q(`UPDATE guard_cases SET state=?,updated_at=?
    WHERE chat=? AND case_id=? AND state IN ('open','appealed') AND created_at>?
    RETURNING case_id`,state,now,chat,n,now-ttl).first();
  await notify(row?'Рассмотрение #'+n+' завершено: '+(state==='confirmed'?'подтверждено':'отклонено')+'. Санкции не применялись.':'Обращение недоступно.');
  return row?'case-'+state:'invalid-case-command';
 }
 return 'invalid-case-command';
}
export async function purgeCases(db,now){
 try{await db.prepare('DELETE FROM guard_cases WHERE created_at<=?').bind(now-ttl).run()}
 catch(e){if(!/no such table|does not exist/i.test(e?.message||''))throw e}
}
