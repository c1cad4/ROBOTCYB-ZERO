import {draftKind} from "./brief-actions.js";
import { oraclePrompt } from "./oracle.js";
import { imageDocument, getImageRequest, telegramPhoto } from "./images.js";

const maxAttempts = 3;
const leaseMs = 180_000;
const repeatWindow = 120_000;
const retentionMs = 48 * 3_600_000;

export function mediaJobs(db) {
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  return {
    async enqueue(message, kind, now) {
      const owner = message.from.id;
      const id = message.message_id;
      const file = message[kind];
      const prior=message.reply_to_message;
      const same=prior?.chat?.id===owner;
      const compare=same && (telegramPhoto(message)||imageDocument(message.document)) &&
        /^(?:сравни|что изменилось)(?:\s|[?.!]|$)/iu.test(message.caption?.trim()??"");
      const previousFile=compare&&imageDocument(prior.document)&&prior.document.file_id.length<=512?prior.document:null;
      const forecast=same && message.voice && prior.from?.is_bot && prior.text?.startsWith("Прогноз запасов · ");
      const payload = JSON.stringify({
        message_id: id,
        chat: { id: owner, type: "private" },
        from: { id: owner, language_code: message.from.language_code },
        ...(file ? { [kind]: { file_id: file.file_id, file_size: file.file_size,
          duration: file.duration, file_name: file.file_name, mime_type: file.mime_type } } : {}),
        ...(message.photo ? { photo: [telegramPhoto(message)].filter(Boolean), caption: message.caption?.slice(0, 1000) } : {}),
        ...(message.forward_origin || message.forward_date ? { forward_origin: { type: "hidden_user" } } : {}),
        ...(message.document || message.voice ? { caption: message.caption?.slice(0, 1000) } : {}),
        ...(!file && !message.photo ? { text: message.text } : {}),
        ...(message.reply_to_message ? { reply_to_message: {
          from: { is_bot: message.reply_to_message.from?.is_bot },
          text: message.reply_to_message.text === oraclePrompt ? oraclePrompt : undefined,
          ...(forecast?{chat:{id:owner},text:prior.text.split("\n").filter((line,i)=>!i||/ · (?:шт|кг|л) — /u.test(line)).slice(0,3).map(line=>line.slice(0,120)).join("\n")}:{ }),
          ...(previousFile?{chat:{id:owner},document:{file_id:previousFile.file_id,file_size:previousFile.file_size,mime_type:previousFile.mime_type,file_name:previousFile.file_name?.slice(-100)}}:{}),
          caption: same || (!prior.chat && prior.from?.is_bot && prior.caption?.startsWith("🎨 ")) ? prior.caption?.slice(0,1024):undefined,
          ...(message.reply_to_message.chat?.id === owner && telegramPhoto(message.reply_to_message)
            ? { chat: { id: owner }, photo: [telegramPhoto(message.reply_to_message)] }
            : { photo: message.reply_to_message.photo?.length ? [{}] : undefined }),
        } } : {}),
      });
      const { meta } = await q(`INSERT INTO media_jobs
        (owner_id, message_id, kind, payload, created_at, ready_at, state)
        SELECT ?, ?, ?, ?, ?, ?, 'pending'
        WHERE NOT EXISTS (SELECT 1 FROM media_jobs WHERE owner_id = ? AND state IN ('pending','running') LIMIT 1 OFFSET 2)
          AND NOT EXISTS (SELECT 1 FROM media_jobs WHERE owner_id = ? AND created_at >= ? LIMIT 1 OFFSET 11)
          AND NOT EXISTS (SELECT 1 FROM media_jobs WHERE state IN ('pending','running') LIMIT 1 OFFSET 99)
        ON CONFLICT(owner_id, message_id) DO NOTHING`,
      owner, id, kind, payload, now, now, owner, owner, now - repeatWindow).run();
      if (meta.changes) return "queued";
      return await q("SELECT 1 FROM media_jobs WHERE owner_id = ? AND message_id = ?", owner, id).first()
        ? "duplicate" : "busy";
    },
    claim(owner, id, now) {
      return q(`UPDATE media_jobs SET state = 'running', attempts = attempts + 1, lease_until = ?
        WHERE owner_id = ? AND message_id = ? AND attempts < ? AND ready_at <= ?
          AND (state = 'pending' OR (state = 'running' AND lease_until <= ?))
        RETURNING owner_id, message_id, kind, payload, created_at, attempts, lease_until`,
      now + leaseMs, owner, id, maxAttempts, now, now).first();
    },
    async pressure(now) {
      return q("SELECT COUNT(*) AS active, coalesce(sum(CASE WHEN state='running' THEN 1 ELSE 0 END),0) AS running, min(CASE WHEN state='pending' AND ready_at<=? THEN ready_at END) AS oldest FROM media_jobs WHERE state IN ('pending','running')",now).first();
    },
    async ready(now) {
      return (await q(`SELECT owner_id, message_id, ready_at FROM (
        SELECT owner_id,message_id,ready_at,kind,
          ROW_NUMBER() OVER (PARTITION BY owner_id ORDER BY ready_at,message_id) AS turn
        FROM media_jobs WHERE attempts < ? AND ready_at <= ?
          AND (state = 'pending' OR (state = 'running' AND lease_until <= ?))
        ) ORDER BY turn, CASE WHEN ready_at<=? THEN 0 WHEN kind='voice' THEN 1 ELSE 2 END,
          ready_at,owner_id,message_id LIMIT 4`, maxAttempts, now, now, now-120000).all()).results;
    },
    active(job) {
      return q(`SELECT 1 FROM media_jobs WHERE owner_id = ? AND message_id = ?
        AND state = 'running' AND lease_until = ?`, job.owner_id, job.message_id, job.lease_until).first();
    },
    finish(job, state) {
      return q(`UPDATE media_jobs SET state = ?, payload = NULL, lease_until = NULL
        WHERE owner_id = ? AND message_id = ? AND state = 'running' AND lease_until = ?`,
      state, job.owner_id, job.message_id, job.lease_until).run();
    },
    retry(job, now, retryAfter) {
      if (job.attempts >= maxAttempts) return this.finish(job, "failed");
      return q(`UPDATE media_jobs SET state = 'pending', ready_at = ?, lease_until = NULL
        WHERE owner_id = ? AND message_id = ? AND state = 'running' AND lease_until = ?`,
      now + Math.max(job.attempts * 60_000, Number.isSafeInteger(retryAfter) && retryAfter <= 86400 ? retryAfter * 1000 : 0), job.owner_id, job.message_id, job.lease_until).run();
    },
    async sweep(now) {
      await db.batch([
        q(`UPDATE media_jobs SET state = 'failed', payload = NULL, lease_until = NULL
          WHERE state = 'running' AND attempts >= ? AND lease_until <= ?`, maxAttempts, now),
        q("DELETE FROM media_jobs WHERE created_at < ? AND state IN ('done','failed')", now - retentionMs),
      ]);
    },
    async exportAll(owner) {
      const rows = (await q(`SELECT message_id, kind, state, created_at, payload FROM media_jobs
        WHERE owner_id = ? ORDER BY created_at, message_id LIMIT 5001`, owner).all()).results;
      if (rows.length > 5000) throw new Error("Export exceeds safe item limit");
      return rows.map(({ payload, ...details }) => ({ ...details, pending_message: payload ? JSON.parse(payload) : null }));
    },
  };
}

export function voiceRequest(message) {
  // Audio attachments are always transcripts. Never execute commands in them.
  const audio=message.audio??(/\.(?:ogg|opus|mp3|wav|m4a)$/iu.test(message.document?.file_name??"")?message.document:null);
  if(!message.voice && audio?.file_id){
    const {audio:unused,document,reply_to_message,...rest}=message;
    return {...rest,voice:audio,caption:"Расшифруй",forward_origin:message.forward_origin??{type:"hidden_user"}};
  }
  const prior=message.reply_to_message;
  if(!message.forward_origin&&!message.forward_date&&!message.document&&!message.photo&&!message.voice&&
     prior?.chat?.id===message.from?.id&&message.chat?.id===message.from?.id&&imageDocument(prior?.document)&&
     /^(?:сверь суммы|идея ролика|посчитай предметы|проверь ценник|сделай мем|пост по фото|что на|что изображено|что здесь|что тут|что это|кто это|кто на|какая порода|какого цвета|видно ли|есть ли|опиши|сколько|какой|какая|какие|покажи|прочитай|улучши|измени|переведи|разбери|таблица|распознай)(?:\s|$|[?!])/iu.test(message.text?.trim()??"")){
    const {reply_to_message,text,...rest}=message;
    return {...rest,document:prior.document,caption:text.trim()};
  }
  if(message.forward_origin || message.forward_date || message.voice || !prior?.voice?.file_id ||
     prior.chat?.id!==message.from?.id || (!draftKind(message.text) && !/^(?:расшифруй(?: голосовое)?|итоги встречи|выдели задачи|\/transcript)[.!]?$/iu.test(message.text?.trim()??""))) return message;
  const {reply_to_message,text,...rest}=message;
  return {...rest,voice:prior.voice,caption:text.trim()};
}

export function mediaUpdate(update, allowlist) {
  if(update?.message?.from?.is_bot)return null;
  const message = update?.message && voiceRequest(update.message);
  const owner = message?.from?.id;
  if (!Number.isSafeInteger(owner) || !Number.isSafeInteger(message.message_id) ||
      message.chat?.type !== "private" || message.chat.id !== owner ||
      !allowlist.includes(String(owner))) return null;
  // D1 uses its existing document category for non-audio media work.
  if (message.reply_to_message?.chat?.id === owner && telegramPhoto(message.reply_to_message)
      && message.text && !message.text.startsWith("/") && !message.forward_origin) {
    return { message, kind: "document" };
  }
  if (telegramPhoto(message) || (typeof message.text === "string"
    && message.text.length <= 1030 && getImageRequest(message))) {
    return { message, kind: "document" };
  }
  const kind = message.voice?.file_id ? "voice" : message.document?.file_id ? "document" : null;
  if (!kind || typeof message[kind].file_id !== "string" || message[kind].file_id.length > 512) return null;
  return { message, kind };
}

export async function commitMedia(jobs,job,outcome){
  // Retry the lease-guarded DB write, never the Telegram call, on a transient commit failure.
  try{return await jobs.finish(job,outcome);}
  catch{
    console.warn("media_commit_retry");
    return jobs.finish(job,outcome);
  }
}
