// Staging-only, one-shot service function. No HTTP route or cron is registered.
const repos = new Set(["openai/openai-agents-python", "google/adk-python", "langchain-ai/langgraph"]);
const positive = n => Number.isSafeInteger(n) && n > 0;
const negative = n => Number.isSafeInteger(n) && n < 0;
const roles = new Set(["creator", "administrator"]);
const member = m => m && (["member","administrator","creator"].includes(m.status) ||
  (m.status === "restricted" && m.is_member === true && m.can_send_messages === true));

export async function publishPinnedPilotNews({db, api, runtime, plan, now = Date.now(), clock = Date.now, fetchRelease = fetch}) {
  if(runtime !== "robotcyb-zero-staging" || !plan || !negative(plan.chatId) ||
     !positive(plan.adminId) || !positive(plan.botId) || !positive(plan.releaseId) ||
     !positive(plan.approvedAt) || !positive(plan.expiresAt) || !positive(now) ||
     plan.approvedAt > now || now >= plan.expiresAt || plan.expiresAt - plan.approvedAt > 3600000 ||
     !repos.has(plan.repo) || typeof plan.tag !== "string" || !/^[-a-z0-9._+]{1,90}$/i.test(plan.tag) ||
     typeof plan.title !== "string" || !plan.title.trim() ||
     typeof plan.botUsername !== "string" || !/^[a-z0-9_]{5,32}$/i.test(plan.botUsername) ||
     (plan.threadId !== undefined && !positive(plan.threadId))) return {state:"blocked"};
  const existing = await db.prepare("SELECT state,telegram_message_id FROM social_news_attempts WHERE chat_id=? AND release_id=?").bind(plan.chatId,plan.releaseId).first();
  if(existing) return {state:"not_repeated", prior:existing.state, messageId:existing.telegram_message_id};
  const link = "https://github.com/" + plan.repo + "/releases/tag/" + encodeURIComponent(plan.tag);
  let release, me, chat, bot, admins;
  try {
    const response = await fetchRelease("https://api.github.com/repos/" + plan.repo + "/releases/" + plan.releaseId,
      {headers:{"User-Agent":"RobotCYB"},redirect:"error",signal:AbortSignal.timeout(4500)});
    if(!response.ok) return {state:"unavailable"};
    release = await response.json();
    const stamp = Date.parse(release?.published_at);
    if(release?.id !== plan.releaseId || release.tag_name !== plan.tag || release.html_url !== link ||
       release.draft !== false || release.prerelease !== false || !Number.isFinite(stamp) || stamp > now ||
       now - stamp > 72 * 3600000) return {state:"release_rejected"};
    [me,chat,admins,bot] = await Promise.all([
      api("getMe", {}), api("getChat",{chat_id: plan.chatId}),
      api("getChatAdministrators",{chat_id:plan.chatId}),
      api("getChatMember",{chat_id:plan.chatId,user_id:plan.botId})
    ]);
    if(me?.id !== plan.botId || me.is_bot !== true || me.username?.toLowerCase() !== plan.botUsername.toLowerCase() ||
       chat?.id !== plan.chatId || !["group","supergroup"].includes(chat.type) || chat.title !== plan.title ||
       chat.username || chat.active_usernames?.length || chat.has_visible_history === true ||
       (chat.is_forum === true) !== (plan.threadId !== undefined) ||
       !Array.isArray(admins) || !admins.some(a=>a.user?.id===plan.adminId && roles.has(a.status)) ||
       bot?.user?.id !== plan.botId || !member(bot)) return {state:"destination_rejected"};
  } catch { return {state:"unavailable"}; }

  if(clock() >= plan.expiresAt) return {state:"blocked"};
  const claim = await db.prepare(`INSERT INTO social_news_attempts(chat_id,release_id,state,attempted_at)
    VALUES(?,?,'started',?) ON CONFLICT(chat_id,release_id) DO NOTHING`).bind(plan.chatId,plan.releaseId,now).run();
  if(!claim.meta.changes) return {state:"not_repeated"};
  try {
    const day = new Date(Date.parse(release.published_at)+10*3600000).toISOString().slice(0,10);
    const sent = await api("sendMessage", {chat_id:plan.chatId,
      ...(plan.threadId ? {message_thread_id:plan.threadId} : {}),
      text:"🟢 RobotCYB · Тестовый выпуск\nИИ-агенты · " + day + "\nВышла версия " + plan.tag + " проекта " + plan.repo + "\n" + link});
    if(!positive(sent?.message_id) || sent.chat?.id !== plan.chatId ||
       (plan.threadId && sent.message_thread_id !== plan.threadId)) throw Error("No matching receipt");
    const receipt = await db.prepare(`UPDATE social_news_attempts SET state='confirmed',telegram_message_id=?
      WHERE chat_id=? AND release_id=? AND state='started'`).bind(sent.message_id,plan.chatId,plan.releaseId).run();
    if(!receipt.meta.changes) throw Error("No matching reservation");
    return {state:"confirmed",messageId:sent.message_id};
  } catch {
    try {
      await db.prepare(`UPDATE social_news_attempts SET state='unknown'
        WHERE chat_id=? AND release_id=? AND state='started'`).bind(plan.chatId,plan.releaseId).run();
    } catch { /* Leave started: safe to reconcile, never resend blindly. */ }
    return {state:"unknown"};
  }
}

