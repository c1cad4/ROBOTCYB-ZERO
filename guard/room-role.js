// The caller first checks getMe and the private chat. An administrator must
// post as the configured bot. This function neither promotes nor moderates.
export function activeRoomBot(member,id,name){
  if(!Number.isSafeInteger(id)||id<=0||member?.user?.id!==id)return false;
  if(member.status==="member")return member.user.is_bot!==false;
  return member.status==="administrator" && member.is_anonymous===false &&
    member.can_manage_chat===true && member.user.is_bot===true &&
    typeof member.user.username==="string" && member.user.username.toLowerCase()===name;
}

// A Telegram migration is a reason to stop and re-verify the destination.
// Do not store, print or follow the replacement ID supplied by the API.
export function roomMoved(method,chat,status,data){
  const next=data?.parameters?.migrate_to_chat_id;
  return ["getChat","getChatAdministrators","getChatMember"].includes(method) &&
    status===400 && data?.ok===false && data.error_code===400 &&
    Number.isSafeInteger(chat) && chat<0 && chat>-1_000_000_000_000 &&
    Number.isSafeInteger(next) && next < -1_000_000_000_000 && next >= -1_997_852_516_352;
}
