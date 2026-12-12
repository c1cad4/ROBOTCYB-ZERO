import { marketReply } from "./market.js";
import { publicPostReply } from "./public-posts.js";

export async function sharedChat(update, env, api, allowed) {
  const guest = update.guest_message;
  const message = guest ?? update.message;
  if (!message) return;
  const username = env.TELEGRAM_BOT_USERNAME || "robotcyb_bot";
  const group = ["group", "supergroup"].includes(message.chat?.type);
  const mention = (message.entities ?? message.caption_entities ?? []).find((entity) =>
    entity.type === "mention" && (message.text ?? message.caption ?? "").slice(entity.offset, entity.offset + entity.length).toLowerCase() === "@" + username.toLowerCase());
  const sender = guest ? (message.guest_bot_caller_user ?? message.from) : message.from;
  if (sender?.is_bot || !allowed.includes(String(sender?.id))) return;
  if (!guest && !group) return;
  if (!guest && message.new_chat_members?.some((member) => member.is_bot && member.username?.toLowerCase() === username.toLowerCase())) {
    return api("sendMessage", { chat_id: message.chat.id, text: "Привет! Я RobotCYB. Позови меня по имени или ответь на моё сообщение. Могу разобрать ссылку на пул или показать пост из X." });
  }
  if (guest ? typeof message.guest_query_id !== "string" :
    !mention && message.reply_to_message?.from?.username?.toLowerCase() !== username.toLowerCase()) return;
  const incoming = message.text ?? message.caption ?? "";
  const context = message.reply_to_message?.text ?? message.reply_to_message?.caption ?? message.quote?.text ?? "";
  const source = (mention ? incoming.slice(0, mention.offset) + incoming.slice(mention.offset + mention.length) : incoming).trim();
  const reply = await marketReply(source, env) ?? await marketReply(context, env)
    ?? await publicPostReply(source, env) ?? await publicPostReply(context, env)
    ?? "Привет! Я RobotCYB. Пришли ссылку на пул GeckoTerminal, пост из X или попроси показать SOL и BTC.";
  if (guest) return api("answerGuestQuery", {
    guest_query_id: message.guest_query_id,
    result: { type: "article", id: "robotcyb", title: "RobotCYB", input_message_content: { message_text: reply } },
  });
  return api("sendMessage", {
    chat_id: message.chat.id, text: reply,
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
    ...(message.is_topic_message ? { message_thread_id: message.message_thread_id } : {}),
  });
}
