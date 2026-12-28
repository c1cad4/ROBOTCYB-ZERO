// Project visible RichMessage fields onto the same UTF-16 offsets used by
// ordinary Telegram entities. Never traverse user objects, media metadata,
// callback_data, reply history or URLs as content. Never dispatch commands.
export function projectRichMessage(rich, keyboard) {
  let text = "", nodes = 0;
  const entities = [];
  const incomplete = {};
  function append(s) {
    if (typeof s !== "string" || text.length + s.length > 32768) throw incomplete;
    text += s;
  }
  function visit(value, depth, separate = false) {
    if (depth > 24 || ++nodes > 1024) throw incomplete;
    if (typeof value === "string") return append(value);
    if (Array.isArray(value)) {
      for (const child of value) {
        if (separate && text) append("\n");
        visit(child, depth + 1, separate);
      }
      return;
    }
    if (!value || typeof value !== "object") throw incomplete;
    if (value.type === "button") return visit(value.button, depth + 1);
    if (value.type === "custom_emoji") return append(value.alternative_text);
    if (value.type === "mathematical_expression") return append(value.expression);

    // RichTextUrl and RichMessageButton can both have a visible label.
    const url = value.url ?? value.login_url?.url ?? value.web_app?.url;
    const offset = text.length;
    if (value.text !== undefined) visit(value.text, depth + 1);
    if (url !== undefined || value.type === "url") {
      if (typeof url !== "string" || !url || url.length > 2048 ||
          text.length === offset || entities.length >= 128) throw incomplete;
      entities.push({ type: "text_link", offset, length: text.length - offset, url });
    }
    for (const key of ["summary", "blocks", "items", "cells", "buttons", "caption", "credit"]) {
      const field = value[key];
      if (field === undefined) continue;
      const group = key === "blocks" || key === "items" || key === "cells" || key === "buttons";
      if (group && !Array.isArray(field)) throw incomplete;
      if (!group && text) append("\n");
      visit(field, depth + 1, group);
    }
  }

  try {
    if (rich !== undefined) {
      if (!Array.isArray(rich?.blocks) || !rich.blocks.length) throw incomplete;
      visit(rich.blocks, 0, true);
    }
    if (keyboard !== undefined) {
      if (!Array.isArray(keyboard)) throw incomplete;
      visit(keyboard, 0, true);
    }
    return { text, entities, incomplete: false };
  } catch (error) {
    if (error !== incomplete) throw error;
    return { text, entities, incomplete: true };
  }
}
