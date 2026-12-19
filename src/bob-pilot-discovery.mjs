const username="robotcyb_bob_bot";
const title="robotcyb agent";
const marker="/pilot_discover@robotcyb_bob_bot robotcyb-agent-stage-20261219";
const hour=3_600_000;

function closedGroup(chat){
  return Number.isSafeInteger(chat?.id)&&chat.id<0&&
    ["group","supergroup"].includes(chat.type)&&chat.title===title&&
    !chat.username&&!chat.active_usernames?.length;
}
function positive(value){return Number.isSafeInteger(value)&&value>0;}
async function call(api,method,args){
  try{return await api(method,args);}catch{throw Error("pilot_discovery_"+method+"_failed");}
}

// Expected client returns Telegram result only and logs neither requests nor responses.
// Never use this helper with a live polling bot or an account with unrelated updates.
export async function discoverPilotTarget(api,now=Date.now()){
  if(typeof api!=="function"||!positive(now))throw Error("pilot_discovery_arguments");
  const bot=await call(api,"getMe",{});
  if(!positive(bot?.id)||bot.is_bot!==true||bot.username?.toLowerCase()!==username)throw Error("pilot_discovery_identity_mismatch");
  const hook=await call(api,"getWebhookInfo",{});
  if(hook?.url!=="")throw Error("pilot_discovery_webhook_present_or_unknown");
  // No offset or allowed_updates: don't acknowledge updates or change update routing.
  const updates=await call(api,"getUpdates",{limit:100,timeout:0});
  if(!Array.isArray(updates))throw Error("pilot_discovery_update_result_invalid");
  let candidate;
  for(const update of updates){
    const m=update?.message;
    // Inspect text only after matching group metadata, identity shape and freshness.
    if(!closedGroup(m?.chat)||m.sender_chat||m.forward_origin||m.forward_date||m.via_bot||
       m.is_topic_message||m.message_thread_id!=null||!positive(m.message_id)||
       !positive(m.from?.id)||m.from.is_bot!==false||!positive(m.date)||
       m.date*1000>now||now-m.date*1000>=hour||m.text!==marker)continue;
    const c={chatId:m.chat.id,ownerId:m.from.id,approvedAt:m.date*1000};
    if(candidate&&(candidate.chatId!==c.chatId||candidate.ownerId!==c.ownerId))
      throw Error("pilot_discovery_marker_ambiguous");
    if(!candidate || c.approvedAt < candidate.approvedAt)candidate=c;
  }
  if(!candidate)throw Error("pilot_discovery_marker_not_found");
  const chat=await call(api,"getChat",{chat_id:candidate.chatId});
  if(!closedGroup(chat)||chat.id!==candidate.chatId)throw Error("pilot_discovery_target_not_closed");
  const admins=await call(api,"getChatAdministrators",{chat_id:candidate.chatId});
  const creators=Array.isArray(admins)?admins.filter(row=>row?.status==="creator"):[];
  if(creators.length!==1||creators[0].user?.id!==candidate.ownerId||creators[0].user.is_bot!==false)
    throw Error("pilot_discovery_marker_not_from_creator");
  return Object.freeze({...candidate,adminId:candidate.ownerId,botId:bot.id,botUsername:username,title,expiresAt:candidate.approvedAt+hour});
}
