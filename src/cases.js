export const draftLifetimeMs = 24 * 60 * 60 * 1000;
export const deletionRequestLifetimeMs = 10 * 60 * 1000;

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
    async exportAll(ownerId) {
      // Fail explicitly instead of returning an incomplete "full" export.
      const items = [];
      const pageSize = 100;
      for (let offset = 0; offset <= 5000; offset += pageSize) {
        const response = await statement(
          `SELECT id, owner_id, source_message_id, title, source_text, state,
                  created_at, saved_at
             FROM cases WHERE owner_id = ?
             ORDER BY created_at, id LIMIT ? OFFSET ?`,
          ownerId, pageSize, offset,
        ).all();
        const page = response.results ?? [];
        if (offset === 5000 && page.length) throw new Error("Export exceeds safe item limit");
        items.push(...page);
        if (page.length < pageSize) return items;
      }
      return items;
    },
    requestDeletion(ownerId, token, now) {
      return statement(
        `INSERT INTO deletion_requests (owner_id, token, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET
           token = excluded.token, created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
        ownerId, token, now, now + deletionRequestLifetimeMs,
      ).run();
    },
    // D1 batch is atomic: a repeated/expired callback cannot erase later data.
    async confirmDeletion(ownerId, token, now) {
      const processing = `SELECT 1 FROM media_jobs
        WHERE owner_id = ? AND state = 'running' AND lease_until > ?`;
      const authorized = `SELECT 1 FROM deletion_requests
        WHERE owner_id = ? AND token = ? AND expires_at > ?`;
      const result = await db.batch([
        statement(`SELECT 1 AS busy WHERE EXISTS (${authorized}) AND EXISTS (${processing})`,
          ownerId, token, now, ownerId, now),
        statement(`UPDATE everyday_items SET content=json_remove(content,'$.member')
          WHERE title='Общий список RobotCYB' AND kind='note' AND CASE WHEN json_valid(content) THEN json_extract(content,'$.member') END=?
          AND EXISTS (${authorized}) AND NOT EXISTS (${processing})`,ownerId,ownerId,token,now,ownerId,now),
        statement(`DELETE FROM everyday_items WHERE title='Заявка на список RobotCYB' AND kind='note'
          AND content IN (SELECT id FROM everyday_items WHERE owner_id=? AND title='Общий список RobotCYB')
          AND EXISTS (${authorized}) AND NOT EXISTS (${processing})`,ownerId,ownerId,token,now,ownerId,now),
        // Remove the account's references from shared state in the same authorized transaction.
        statement(`UPDATE everyday_items SET content=json_set(content,'$.items',json((
          SELECT json_group_array(json(CASE
            WHEN json_extract(value,'$.author')=? AND json_extract(value,'$.owner.id')=? THEN json_remove(value,'$.author','$.owner')
            WHEN json_extract(value,'$.author')=? THEN json_remove(value,'$.author')
            WHEN json_extract(value,'$.owner.id')=? THEN json_remove(value,'$.owner')
            ELSE value END)) FROM json_each(everyday_items.content,'$.items'))))
          WHERE owner_id<0 AND kind='note' AND message_id<=-10000000000 AND title='RobotCYB · Общая доска 1'
          AND EXISTS (${authorized}) AND NOT EXISTS (${processing})
          AND EXISTS (SELECT 1 FROM json_each(everyday_items.content,'$.items')
            WHERE json_extract(value,'$.author')=? OR json_extract(value,'$.owner.id')=?)`,
          ownerId,ownerId,ownerId,ownerId,ownerId,token,now,ownerId,now,ownerId,ownerId),
        statement(`UPDATE everyday_items SET content=json_remove(content,'$.round'),due_at=NULL
          WHERE owner_id<0 AND kind='note' AND message_id=-9 AND title='RobotCYB · Совет 1'
          AND json_extract(content,'$.round.owner')=? AND EXISTS (${authorized}) AND NOT EXISTS (${processing})`,
          ownerId,ownerId,token,now,ownerId,now),
        statement(`UPDATE everyday_items SET content=json_remove(content,'$.user','$.last'),due_at=NULL
          WHERE owner_id<0 AND kind='note' AND message_id=-8 AND title='RobotCYB · Сообщество 1'
          AND json_extract(content,'$.user')=? AND EXISTS (${authorized}) AND NOT EXISTS (${processing})`,
          ownerId,ownerId,token,now,ownerId,now),
        ...["cases", "dialog_turns", "dialogs", "everyday_items", "reminder_settings", "media_jobs", "external_subscriptions"].map((table) => statement(
          `DELETE FROM ${table} WHERE owner_id = ?
           AND EXISTS (${authorized}) AND NOT EXISTS (${processing})`,
          ownerId, ownerId, token, now, ownerId, now,
        )),
        statement(
          `DELETE FROM deletion_requests WHERE owner_id = ? AND token = ? AND expires_at > ?
           AND NOT EXISTS (${processing})`,
          ownerId, token, now, ownerId, now,
        ),
      ]);
      return {
        authorized: Boolean(result.at(-1)?.meta?.changes),
        busy: Boolean(result[0]?.results?.length),
        removed: result.slice(1, -1).reduce((total, item) => total + (item.meta?.changes ?? 0), 0),
      };
    },
    cancelDeletion(ownerId) {
      return statement("DELETE FROM deletion_requests WHERE owner_id = ?", ownerId).run();
    },
    purgeExpiredDeletionRequests(now) {
      return statement("DELETE FROM deletion_requests WHERE expires_at <= ?", now).run();
    },
    purgeDrafts(now) {
      return statement("DELETE FROM cases WHERE state = 'draft' AND created_at <= ?", now - draftLifetimeMs).run();
    },
  };
}
