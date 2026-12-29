import { deliverReminders } from "../../src/worker.js";
import { deliverSocial } from "../../src/social.js";

const runId = "robotcyb-cron-test-20261220";
const newsId = 721220;
const news = "[ТЕСТ RobotCYB] Тест расписания: новость. Это не реальная новость.";
const reminder = "[ТЕСТ RobotCYB] Тест расписания: разовое напоминание. Ничего делать не нужно.";
const socialTitle = "RobotCYB · Сообщество 1";
const positive = value => Number.isSafeInteger(value) && value > 0;
const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const hash = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
  .map(byte => byte.toString(16).padStart(2, "0")).join("");

const configFor = db => db.prepare("SELECT * FROM delivery_pilot_run WHERE id=?").bind(runId).first();

async function doRun(env, config, check) {
  const db = env.CRON_PILOT_DB;
  const time = Date.now(), chatId = config.group_id;
  if (!Number.isSafeInteger(chatId) || chatId >= 0) return json({ error: "group_unverified" }, 412);
  if (!/^[0-9]+:[a-z0-9_-]+$/iu.test(env.BOB_PILOT_TOKEN ?? "")) return json({ error: "bob_unavailable" }, 412);
  if (config.started_at) return json({ state: config.finished_at ? "finished" : "unknown",
    news: config.news_receipt, reminder: config.reminder_receipt, never_repeated: true });
  if (time >= config.expires_at || config.expires_at - time > 3600000) return json({ error: "authorization_expired" }, 412);

  const call = async (method, body = {}) => {
    const response = await fetch("https://api.telegram.org/bot" + env.BOB_PILOT_TOKEN + "/" + method, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: (() => { const timer = new AbortController(); setTimeout(() => timer.abort(), 8000); return timer.signal; })()
    });
    const data = await response.json();
    if (!response.ok || data.ok !== true) throw Error("Telegram did not confirm");
    return data.result;
  };

  let me, group, admins, owner, direct, member;
  try {
    [me, group, admins] = await Promise.all([call("getMe"), call("getChat", { chat_id: chatId }),
      call("getChatAdministrators", { chat_id: chatId })]);
    if (me?.username !== "robotcyb_bob_bot" || me.is_bot !== true || !positive(me.id) ||
        group?.id !== chatId || !["group", "supergroup"].includes(group.type) || group.title !== "robotcyb agent" ||
        group.username || group.active_usernames?.length || group.is_forum || !Array.isArray(admins))
      return json({ error: "group_or_bot_unverified" }, 412);
    const creators = admins.filter(row => row.status === "creator" && row.user?.is_bot === false);
    if (creators.length !== 1 || creators[0].user.username?.toLowerCase() !== "robot_cyb" || !positive(creators[0].user.id))
      return json({ error: "owner_unverified" }, 412);
    owner = creators[0].user.id;
    [direct, member] = await Promise.all([call("getChat", { chat_id: owner }),
      call("getChatMember", { chat_id: chatId, user_id: me.id })]);
    if (direct?.id !== owner || direct.type !== "private" || direct.username?.toLowerCase() !== "robot_cyb" ||
        member?.user?.id !== me.id || !["member", "administrator"].includes(member.status))
      return json({ error: "private_chat_or_membership_unverified" }, 412);
  } catch {
    return json({ error: "recipient_preflight_unavailable" }, 412);
  }

  const count = await db.prepare("SELECT COUNT(*) AS n FROM everyday_items").first();
  if (count?.n !== 0) return json({ error: "pilot_database_not_empty" }, 412);
  if (check) return json({ state: "ready", database: "dedicated", group: true, owner_direct: true, sent: 0,
    scheduled_at: config.scheduled_at, trigger_seen: config.trigger_seen !== null });
  if (config.trigger_seen === null || Date.now() < config.scheduled_at) return json({ error: "outside_schedule" }, 412);

  const now = Date.now();
  const claim = await db.prepare("UPDATE delivery_pilot_run SET started_at=? WHERE id=? AND started_at IS NULL AND trigger_seen IS NOT NULL AND expires_at>?")
    .bind(now, runId, now).run();
  if (claim.meta.changes !== 1) return json({ state: "blocked", never_repeated: true }, 409);

  const scoped = async (method, body) => {
    if (method === "getChatAdministrators" && body.chat_id === chatId) return call(method, body);
    if (method !== "sendMessage") throw Error("Outbound call not allowlisted");
    const isNews = body.chat_id === chatId && body.text === "🟢 RobotCYB · ии\n" + news && !body.message_thread_id;
    const isReminder = body.chat_id === owner && body.text === "🔔 " + reminder && !body.message_thread_id;
    if (!isNews && !isReminder) throw Error("Outbound message not allowlisted");
    const attempt = isNews ? "news_started" : "reminder_started";
    const receipt = isNews ? "news_receipt" : "reminder_receipt";
    const claimed = await db.prepare(`UPDATE delivery_pilot_run SET ${attempt}=1 WHERE id=? AND ${attempt}=0 AND expires_at>?`)
      .bind(runId, Date.now()).run();
    if (claimed.meta.changes !== 1) throw Error("Outbound limit reached");
    const sent = await call(method, body);
    if (!positive(sent?.message_id) || sent.chat?.id !== body.chat_id) throw Error("Mismatched Telegram receipt");
    await db.prepare(`UPDATE delivery_pilot_run SET ${receipt}=? WHERE id=? AND ${attempt}=1 AND ${receipt} IS NULL`)
      .bind(sent.message_id, runId).run();
    return sent;
  };

  const social = JSON.stringify({ mode: "новости", topic: "ии", style: "база", thread: 0, user: owner, index: 0, silent: 0 });
  await db.batch([
    db.prepare(`INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at)
       VALUES('pilot-news',?,-8,'note',?,?,'saved',?,?)`).bind(chatId, socialTitle, social, now, now),
    db.prepare(`INSERT INTO everyday_items(id,owner_id,message_id,kind,title,content,state,created_at,due_at)
       VALUES('pilot-reminder',?,1,'reminder','Напоминание',?,'saved',?,?)`).bind(owner, reminder, now, now),
  ]);
  const access = [String(owner)];
  const source = async config => config.seen.includes(newsId) ? null : { id: newsId, q: news };
  await deliverSocial(db, now, scoped, access, undefined, source);
  await deliverReminders({ DB: db, PILOT_USER_IDS: String(owner) }, now, scoped);
  const receipts = await db.prepare("SELECT news_started,reminder_started,news_receipt,reminder_receipt FROM delivery_pilot_run WHERE id=?")
    .bind(runId).first();
  const reminderRow = await db.prepare("SELECT state FROM everyday_items WHERE id='pilot-reminder'").first();
  const newsRow = await db.prepare("SELECT content FROM everyday_items WHERE message_id=-12 AND owner_id=?").bind(chatId).first();
  const newsResult = JSON.parse(newsRow?.content ?? "{}")[newsId];
  const passed = receipts?.news_started === 1 && receipts.reminder_started === 1 &&
    positive(receipts.news_receipt) && positive(receipts.reminder_receipt) &&
    newsResult?.state === "confirmed" && newsResult.id === receipts.news_receipt && reminderRow?.state === "sent";
  await db.prepare("UPDATE delivery_pilot_run SET finished_at=? WHERE id=?").bind(Date.now(), runId).run();
  return json({ state: passed ? "passed" : "needs_reconciliation", news: receipts?.news_receipt,
    reminder: receipts?.reminder_receipt, never_repeated: true }, passed ? 200 : 502);
}
export default {
  async fetch(req, env) {
    // The dashboard and every external HTTP caller have no send path.
    if (req.method !== "GET" || new URL(req.url).pathname !== "/status" || !env.CRON_PILOT_DB)
      return json({ error: "not_found" }, 404);
    const key = req.headers.get("x-robotcyb-test-key") || "";
    if (!/^[a-f0-9]{64}$/u.test(key)) return json({ error: "not_found" }, 404);
    try {
      const config = await configFor(env.CRON_PILOT_DB);
      if (!config || config.auth_sha256 !== await hash(key)) return json({ error: "not_found" }, 404);
      return await doRun(env, config, true);
    } catch { return json({ state: "stopped_or_unknown" }, 502); }
  },
  async scheduled(event, env) {
    const db = env.CRON_PILOT_DB;
    if (!db) return;
    const config = await configFor(db);
    const now = Date.now();
    // A provider timestamp can have a seconds offset. Accept only the
    // authorized UTC minute, and never an early, future or expired event.
    if (!config || event.cron !== config.cron_spec || !positive(event.scheduledTime) ||
        event.scheduledTime>now || config.scheduled_at%60000!==0 ||
        Math.floor(event.scheduledTime/60000)*60000!==config.scheduled_at ||
        !positive(config.scheduled_at) || now < config.scheduled_at ||
        now >= config.expires_at || config.expires_at > config.scheduled_at + 180000) return;
    const gate = await db.prepare(`UPDATE delivery_pilot_run SET trigger_seen=?,trigger_status='invoked'
      WHERE id=? AND trigger_seen IS NULL AND scheduled_at=? AND expires_at>?`)
      .bind(now, runId, config.scheduled_at, now).run();
    if (gate.meta.changes !== 1) return;
    let status = "unknown";
    try {
      const result = await doRun(env, { ...config, trigger_seen: now }, false);
      const data = await result.json();
      status = data.state || data.error || "unknown";
    } finally {
      await db.prepare("UPDATE delivery_pilot_run SET trigger_status=? WHERE id=? AND trigger_seen=?")
        .bind(status, runId, now).run();
    }
  },
};
