export function dialogStore(db) {
  const bind = (sql, ...args) => db.prepare(sql).bind(...args);

  return {
    active(owner) {
      return bind("SELECT id, title FROM dialogs WHERE owner_id = ? AND active = 1", owner).first();
    },
    latest(owner) {
      return bind("SELECT id FROM dialogs WHERE owner_id = ? ORDER BY created_at DESC, id LIMIT 1", owner).first();
    },
    ensureFirst(owner, title, now) {
      return bind(
        `INSERT INTO dialogs (id, owner_id, title, created_at, active)
         SELECT ?, ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM dialogs WHERE owner_id = ?)`,
        crypto.randomUUID(), owner, title, now, owner,
      ).run();
    },
    async list(owner) {
      const { results } = await bind(
        `SELECT d.id, d.title, (SELECT t.prompt FROM dialog_turns t
           WHERE t.owner_id = d.owner_id AND t.dialog_id = d.id ORDER BY t.message_id LIMIT 1) AS first_prompt
         FROM dialogs d WHERE d.owner_id = ? ORDER BY d.created_at DESC, d.id LIMIT 15`, owner,
      ).all();
      return results.map(({ id, title, first_prompt }) => {
        const words = first_prompt?.replace(/\s+/gu, " ").trim();
        if (!words) return { id, title };
        const characters = Array.from(words);
        return { id, title: characters.length > 42 ? characters.slice(0, 41).join("") + "…" : words };
      });
    },
    async create(owner, title, now) {
      const id = crypto.randomUUID();
      await db.batch([
        bind("UPDATE dialogs SET active = 0 WHERE owner_id = ? AND active = 1", owner),
        bind("INSERT INTO dialogs (id, owner_id, title, created_at, active) VALUES (?, ?, ?, ?, 1)",
          id, owner, title, now),
      ]);
      return { id, title };
    },
    async select(owner, id) {
      const result = await db.batch([
        bind(`UPDATE dialogs SET active = 0 WHERE owner_id = ? AND active = 1
              AND EXISTS (SELECT 1 FROM dialogs WHERE owner_id = ? AND id = ?)`, owner, owner, id),
        bind("UPDATE dialogs SET active = 1 WHERE owner_id = ? AND id = ?", owner, id),
      ]);
      return Boolean(result[1].meta.changes);
    },
    pause(owner) {
      return bind("UPDATE dialogs SET active = 0 WHERE owner_id = ? AND active = 1", owner).run();
    },
    answer(owner, messageId) {
      return bind("SELECT answer FROM dialog_turns WHERE owner_id = ? AND message_id = ?", owner, messageId).first();
    },
    async history(owner, dialog, before) {
      const { results } = await bind(
        `SELECT prompt, answer FROM dialog_turns WHERE owner_id = ? AND dialog_id = ? AND message_id < ?
         ORDER BY message_id DESC LIMIT 6`, owner, dialog, before,
      ).all();
      return results.reverse();
    },
    async save(owner, dialog, messageId, prompt, answer) {
      const { meta } = await bind(
        `INSERT INTO dialog_turns (owner_id, dialog_id, message_id, prompt, answer)
         SELECT owner_id, id, ?, ?, ? FROM dialogs WHERE owner_id = ? AND id = ?
         ON CONFLICT(owner_id, message_id) DO NOTHING`, messageId, prompt, answer, owner, dialog,
      ).run();
      return Boolean(meta.changes);
    },
    async exportAll(owner) {
      const [dialogs, turns] = await db.batch([
        bind("SELECT id, title, created_at, active FROM dialogs WHERE owner_id = ? ORDER BY created_at, id LIMIT 5001", owner),
        bind("SELECT dialog_id, message_id, prompt, answer FROM dialog_turns WHERE owner_id = ? ORDER BY message_id LIMIT 5001", owner),
      ]);
      if (dialogs.results.length > 5000 || turns.results.length > 5000) throw new Error("Export exceeds safe item limit");
      return { dialogs: dialogs.results, dialog_turns: turns.results };
    },
  };
}
