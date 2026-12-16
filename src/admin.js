import { oracleTitle } from "./everyday.js";
import { profileTitle } from "./personality.js";

export async function ownerReport(db, now) {
  const cutoff = now - 300_000;
  const [media, reminders, eye, weekly, growth, agents] = await db.batch([
    db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE state = 'failed') AS failed,
      count(*) FILTER (WHERE state IN ('pending','running')) AS active,
      count(*) FILTER (WHERE state = 'running' AND lease_until < ?) AS expired
      FROM media_jobs WHERE created_at >= ?`).bind(now, now - 86_400_000),
    db.prepare(`SELECT min(due_at) AS oldest, count(*) AS pending, count(*) FILTER (WHERE due_at <= ?) AS late
      FROM everyday_items WHERE kind = 'reminder' AND state = 'saved' AND due_at IS NOT NULL`).bind(cutoff),
    db.prepare(`SELECT count(*) AS total, count(DISTINCT owner_id) AS players,
      count(*) FILTER (WHERE json_extract(content,'$.outcome') IS NOT NULL) AS closed,
      count(*) FILTER (WHERE due_at <= ?) AS late
      FROM everyday_items WHERE kind = 'note' AND title = ? AND json_valid(content)`).bind(cutoff, oracleTitle),
    db.prepare(`SELECT count(*) AS subscribers FROM everyday_items
      WHERE kind = 'note' AND title = ? AND message_id = 0 AND state = 'saved'
      AND CASE WHEN json_valid(content) THEN json_extract(content,'$.weekly') END = 1`).bind(profileTitle),
    db.prepare(`SELECT count(*) FILTER (WHERE json_extract(content,'$.usage.day')=?) AS active,
      sum(CASE WHEN json_extract(content,'$.usage.day')=? THEN json_extract(content,'$.usage.total') ELSE 0 END) AS requests,
      count(json_extract(content,'$.referral')) AS referrals,
      count(*) FILTER (WHERE json_extract(content,'$.feedback')='bug') AS bugs,
      count(*) FILTER (WHERE json_extract(content,'$.feedback')='good') AS good,
      count(*) FILTER (WHERE json_extract(content,'$.feedback')='confusing') AS confusing,
      count(*) FILTER (WHERE json_extract(content,'$.proInterest')=1) AS interested,
      count(*) FILTER (WHERE json_extract(content,'$.proChoice')='ai') AS vote_ai,
      count(*) FILTER (WHERE json_extract(content,'$.proChoice')='media') AS vote_media,
      count(*) FILTER (WHERE json_extract(content,'$.proChoice')='agents') AS vote_agents,
      count(*) FILTER (WHERE json_extract(content,'$.proChoice')='team') AS vote_team
      FROM everyday_items WHERE kind='note' AND title=? AND message_id=0`)
      .bind(Math.floor(now / 86400000),Math.floor(now / 86400000),profileTitle),
    db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE due_at<=?) AS late,
      count(*) FILTER (WHERE json_extract(content,'$.sent')>=?) AS delivered,
      count(*) FILTER (WHERE json_extract(content,'$.status') IN ('доставка не подтверждена','неполная проверка','частично','лимит Telegram')) AS issues
      FROM everyday_items WHERE message_id=-1 AND kind='note' AND title='Автоконтроль RobotCYB' AND state='saved'`).bind(cutoff,now-86400000),
  ]).then(results => results.map(result => result.results[0]));
  return [
    "🟢 RobotCYB · Состояние системы",
    new Date(now).toLocaleString("ru-RU", { timeZone: "Asia/Vladivostok" }) + " · Владивосток",
    "",
    "ИИ-чат сегодня (UTC) · аккаунтов " + growth.active + ", запросов " + (growth.requests ?? 0),
    "Новых запусков по приглашениям — " + growth.referrals,
    "Отзывы · удобно " + growth.good + ", ошибки " + growth.bugs + ", сложно " + growth.confusing,
    "Интерес к PRO — " + growth.interested,
    "Выбор PRO · ИИ "+growth.vote_ai+", медиа "+growth.vote_media+", агенты "+growth.vote_agents+", команда "+growth.vote_team,
    "Медиа за сутки — " + media.total + " заданий, ошибок " + media.failed,
    "В очереди и работе за сутки — " + media.active + ", истёк срок обработки у " + media.expired,
    "Напоминаний в расписании — " + reminders.pending,
    "Максимальное опоздание напоминаний, мин — "+Math.max(0,Math.floor((now-(reminders.oldest??now))/60000)),
    "Автоконтроль · включён у "+agents.total+", аккаунтов с принятой Telegram сводкой за сутки "+agents.delivered+", сбоев или неполных проверок "+agents.issues+", задержек более 5 мин "+agents.late,
    "Подписок на воскресную историю — " + weekly.subscribers,
    "",
    "👁 Око · игроки с записями — " + eye.players,
    "Прогнозов — " + eye.total + ", отмечено исходов — " + eye.closed,
    "",
    "Срок прошёл более 5 минут назад",
    "Напоминания — " + reminders.late + ", проверки Ока — " + eye.late,
  ].join("\n");
}
