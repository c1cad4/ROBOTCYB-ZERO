// The caller first checks getMe and the private chat. An administrator must
// post as the configured bot. This function neither promotes nor moderates.
export function activeRoomBot(member,id,name){
  if(!Number.isSafeInteger(id)||id<=0||member?.user?.id!==id)return false;
  if(member.status==="member")return member.user.is_bot!==false;
  return member.status==="administrator" && member.is_anonymous===false &&
    member.can_manage_chat===true && member.user.is_bot===true &&
    typeof member.user.username==="string" && member.user.username.toLowerCase()===name;
}
