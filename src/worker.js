import { caseStore, draftLifetimeMs } from "./cases.js";

const copy = {
  ru: {
    welcome: "ROBOTCYB ZERO\n\nПерешлите текстовое сообщение или отправьте текст поручения. Проверьте карточку и нажмите «Сохранить».",
    privacy: "Бот сохраняет текст поручения, ваш Telegram ID и номер сообщения в D1. Черновики действуют 24 часа и удаляются при очередной очистке. Сохранённое дело можно удалить из карточки. Сообщения в самом Telegram удаляются отдельно.",
    add: "Перешлите сообщение или введите текст поручения.",
    continue: "Продолжить", save: "Сохранить", cancel: "Отмена", back: "Назад",
    remove: "Удалить", confirmRemove: "Удалить дело", confirmPrompt: "Удалить эту карточку из хранилища бота?",
    draft: "Черновик дела", saved: "Сохранённое дело", source: "Исходный текст",
    list: "Недавние дела", empty: "Здесь появятся сохранённые дела.",
    unavailable: "Карточка недоступна или срок черновика истёк.",
    cancelled: "Черновик отменён.", removed: "Дело удалено из хранилища бота.",
    textOnly: "Для карточки пришлите текст или подпись к пересланному сообщению.",
    tooLong: "Текст слишком длинный. Пришлите фрагмент до 3 400 символов.",
  },
  en: {
    welcome: "ROBOTCYB ZERO\n\nForward a text message or send an assignment. Review the card and choose Save.",
    privacy: "The bot stores the assignment text, your Telegram ID and the message number in D1. Drafts are valid for 24 hours and are removed by scheduled cleanup. You can delete saved cases from their cards. Telegram messages are deleted separately.",
    add: "Forward a message or enter an assignment.",
    continue: "Continue", save: "Save", cancel: "Cancel", back: "Back",
    remove: "Delete", confirmRemove: "Delete case", confirmPrompt: "Delete this card from the bot's storage?",
    draft: "Case draft", saved: "Saved case", source: "Original text",
    list: "Recent cases", empty: "Saved cases will appear here.",
    unavailable: "This card is unavailable or the draft has expired.",
    cancelled: "Draft cancelled.", removed: "Case deleted from the bot's storage.",
    textOnly: "Send text or a forwarded message with a caption to create a case.",
    tooLong: "The text is too long. Send an excerpt of up to 3,400 characters.",
  },
};

function button(text, callback_data) {
  return { text, callback_data };
}

function telegram(token) {
  return async (method, body) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    const data = await response.json();
    if (data.ok) return;
    if (method === "answerCallbackQuery" && data.error_code === 400) return;
    if (method === "editMessageText" && data.error_code === 400) {
      if (/message is not modified/i.test(data.description)) return;
      if (/message to edit not found|message can.t be edited/i.test(data.description)) {
        const { message_id, ...replacement } = body;
        return telegram(token)("sendMessage", replacement);
      }
    }
    const error = new Error("Telegram request failed");
    error.retryAfter = data.parameters?.retry_after;
    throw error;
  };
}

function makeView(api, chatId, messageId) {
  return (text, rows = []) => api(messageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(messageId ? { message_id: messageId } : {}),
    text,
    reply_markup: { inline_keyboard: rows },
  });
}

function showCard(render, item, t) {
  const draft = item.state === "draft";
  const actions = draft
    ? [button(t.save, `save:${item.id}`), button(t.cancel, `cancel:${item.id}`)]
    : [button(t.continue, "list"), button(t.remove, `ask:${item.id}`)];
  const text = `${draft ? t.draft : t.saved}\n${item.title}\n\n${t.source}\n${item.source_text}`;
  return render(text, [actions]);
}

function showList(render, items, t) {
  const rows = items.map((item) => [button(item.title, `open:${item.id}`)]);
  return render(rows.length ? t.list : t.empty, rows);
}

async function fromCallback(query, store, api, t, now) {
  const render = makeView(api, query.message.chat.id, query.message.message_id);
  await api("answerCallbackQuery", { callback_query_id: query.id });
  if (query.data === "list") return showList(render, await store.latest(query.from.id), t);

  const match = /^(save|cancel|open|ask|remove):([0-9a-f-]{36})$/u.exec(query.data ?? "");
  if (!match) return render(t.unavailable);
  const [, action, id] = match;
  const ownerId = query.from.id;
  const item = await store.get(ownerId, id);
  const listButton = [[button(t.continue, "list")]];
  if (!item || (item.state === "draft" && item.created_at <= now - draftLifetimeMs)) {
    return render(t.unavailable, listButton);
  }

  switch (action) {
    case "save": {
      await store.save(ownerId, id, now);
      const saved = await store.get(ownerId, id);
      return saved?.state === "saved" ? showCard(render, saved, t) : render(t.unavailable, listButton);
    }
    case "cancel": {
      const result = await store.remove(ownerId, id, "draft");
      if (result.meta.changes) return render(t.cancelled, listButton);
      const current = await store.get(ownerId, id);
      return current?.state === "saved" ? showCard(render, current, t) : render(t.unavailable, listButton);
    }
    case "open":
      return item.state === "saved" ? showCard(render, item, t) : render(t.unavailable, listButton);
    case "ask":
      if (item.state !== "saved") return render(t.unavailable, listButton);
      return render(t.confirmPrompt, [[button(t.confirmRemove, `remove:${id}`), button(t.back, `open:${id}`)]]);
    case "remove": {
      const result = await store.remove(ownerId, id, "saved");
      return render(result.meta.changes ? t.removed : t.unavailable, listButton);
    }
  }
}

async function fromMessage(message, store, api, t, now) {
  const render = makeView(api, message.chat.id);
  const listButton = [[button(t.continue, "list")]];
  const source = (message.text ?? message.caption ?? "").trim();
  if (!message.forward_origin && /^\//u.test(source)) {
    const command = source.split(/[\s@]/u, 1)[0];
    switch (command) {
      case "/start":
      case "/help":
        return render(t.welcome, listButton);
      case "/privacy":
        return render(t.privacy, listButton);
      case "/cases":
        return showList(render, await store.latest(message.from.id), t);
      default:
        return render(t.add, listButton);
    }
  }
  if (!source) return render(t.textOnly, listButton);
  if (source.length > 3_400) return render(t.tooLong, listButton);

  await store.addDraft(message.from.id, message.message_id, source, now);
  const item = await store.byMessage(message.from.id, message.message_id);
  if (!item || (item.state === "draft" && item.created_at <= now - draftLifetimeMs)) {
    return render(t.unavailable, listButton);
  }
  return showCard(render, item, t);
}

export async function handleUpdate(update, env, api = telegram(env.TELEGRAM_BOT_TOKEN), now = Date.now()) {
  const query = update?.callback_query;
  const message = query ? query.message : update?.message;
  const user = query ? query.from : message?.from;
  const allowed = (env.PILOT_USER_IDS ?? "").split(",").map((id) => id.trim());
  if (message?.chat?.type !== "private" || !Number.isSafeInteger(user?.id)
      || message.chat.id !== user.id || !allowed.includes(String(user.id))) return;

  const t = /^ru(?:-|$)/iu.test(user.language_code ?? "") ? copy.ru : copy.en;
  const store = caseStore(env.DB);
  if (query) return fromCallback(query, store, api, t, now);
  return fromMessage(message, store, api, t, now);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/health" && request.method === "GET") return new Response("ok");
    if (path !== "/telegram") return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (!env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.PILOT_USER_IDS) {
      return new Response(null, { status: 503 });
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response(null, { status: 403 });
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return new Response(null, { status: 400 });
    }
    try {
      await handleUpdate(update, env);
      return new Response("ok");
    } catch (error) {
      const headers = Number.isSafeInteger(error.retryAfter) ? { "Retry-After": String(error.retryAfter) } : {};
      return new Response(null, { status: 503, headers });
    }
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(caseStore(env.DB).purgeDrafts(event.scheduledTime));
  },
};
