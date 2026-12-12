const botLink = "https://t.me/robotcyb_bot?start=domino";
const share = "https://t.me/share/url?url=" + encodeURIComponent(botLink);
const examples = {
  coffee: ["Пролил кофе", "Пролил кофе → зашёл за салфетками → встретил знакомого, который чинил кофемашины → вместе запустили ремонт по субботам → через месяц очередь стоит за починкой, а кофе ты наконец пьёшь сидя."],
  bus: ["Опоздал на автобус", "Опоздал на автобус → пошёл дворами → нашёл обменную полку с книгами → оставил книгу с запиской о своём проекте → через месяц сосед с той же полки помогает собрать первый прототип."],
};
export async function publicDemo(update, api, pilot) {
  const query = update.callback_query;
  const message = query?.message ?? update.message;
  const user = query?.from ?? message?.from;
  if (message?.chat?.type !== "private" || !Number.isSafeInteger(user?.id) || message.chat.id !== user.id) return false;
  const start = !query && /^\/start(?:@\w+)?\s+domino\s*$/iu.test(message.text ?? "");
  const input = query && /^demo:(coffee|bus)$/u.exec(query.data ?? "");
  if (!start && !input) return false;
  if (!input) {
    console.info("robotcyb_event", { event: "demo_opened" });
    await api("sendMessage", { chat_id: user.id, text: "Эффект Домино. Выбери мелочь из дня и посмотри, во что она может вырасти.",
      reply_markup: { inline_keyboard: [Object.entries(examples).map(([id, [label]]) => ({ text: label, callback_data: "demo:" + id }))] } });
    return true;
  }
  await api("answerCallbackQuery", { callback_query_id: query.id });
  console.info("robotcyb_event", { event: "demo_completed" });
  await api("sendMessage", { chat_id: user.id, text: "Эффект Домино · вымышленная история\n\n" + examples[input[1]][1],
    reply_markup: { inline_keyboard: [[{ text: "Поделиться", url: share }, pilot
      ? { text: "Попробовать со своей историей", callback_data: "cyb:mode:domino" }
      : { text: "Открыть RobotCYB", url: "https://t.me/robotcyb_bot?start=share" }]] } });
  return true;
}

export async function inlineDemo(query, api) {
  if (typeof query?.id !== "string") return;
  const input = (typeof query.query === "string" ? query.query : "").trim().toLowerCase();
  const candidates = Object.entries(examples).filter(([id, [title]]) =>
    !input || input === "домино" || id.includes(input) || title.toLowerCase().includes(input));
  return api("answerInlineQuery", {
    inline_query_id: query.id,
    cache_time: 300,
    results: candidates.map(([id, [title, story]]) => ({
      type: "article",
      id: "domino-" + id,
      title,
      description: "Эффект Домино · вымышленная история",
      input_message_content: { message_text: "Эффект Домино · вымышленная история\n\n" + story },
      reply_markup: { inline_keyboard: [[{ text: "Попробовать Робота", url: botLink }]] },
    })),
  });
}
