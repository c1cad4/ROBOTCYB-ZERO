export const draftLifetimeMs = 24 * 60 * 60 * 1000;

export function caseStore(db) {
  function statement(sql, ...params) {
    return db.prepare(sql).bind(...params);
  }

  return {
    addDraft(ownerId, messageId, source, now) {
      const firstLine = source.split(/\r?\n/, 1)[0].replace(/\s+/gu, " ");
      const characters = Array.from(firstLine);
      const title = characters.length > 72 ? characters.slice(0, 71).join("") + "…" : firstLine;
      return statement(
        `INSERT INTO cases (id, owner_id, source_message_id, title, source_text, state, created_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?)
         ON CONFLICT (owner_id, source_message_id) DO NOTHING`,
        crypto.randomUUID(), ownerId, messageId, title, source, now,
      ).run();
    },
    byMessage(ownerId, messageId) {
      return statement("SELECT * FROM cases WHERE owner_id = ? AND source_message_id = ?", ownerId, messageId).first();
    },
    get(ownerId, id) {
      return statement("SELECT * FROM cases WHERE owner_id = ? AND id = ?", ownerId, id).first();
    },
    async latest(ownerId) {
      const result = await statement(
        `SELECT id, title FROM cases WHERE owner_id = ? AND state = 'saved'
         ORDER BY saved_at DESC, id DESC LIMIT 10`, ownerId,
      ).all();
      return result.results;
    },
    save(ownerId, id, now) {
      return statement(
        `UPDATE cases SET state = 'saved', saved_at = ?
         WHERE owner_id = ? AND id = ? AND state = 'draft' AND created_at > ?`,
        now, ownerId, id, now - draftLifetimeMs,
      ).run();
    },
    remove(ownerId, id, state) {
      return statement("DELETE FROM cases WHERE owner_id = ? AND id = ? AND state = ?", ownerId, id, state).run();
    },
    purgeDrafts(now) {
      return statement("DELETE FROM cases WHERE state = 'draft' AND created_at <= ?", now - draftLifetimeMs).run();
    },
  };
}
