import { personalityStore, profileTitle } from "./personality.js";

const labels = {
  ru: ["Чат", "Дела", "Инструменты", "Настройки", "Диалоги", "Примеры", "Поиск", "Знания", "Режимы", "Профиль", "Учёт", "Пригласить", "Отзыв", "Язык", "Назад"],
  en: ["Chat", "Tasks", "Tools", "Settings", "Chats", "Examples", "Research", "Knowledge", "Modes", "Profile", "Ledger", "Invite", "Feedback", "Language", "Back"],
  zh: ["聊天", "任务", "工具", "设置", "对话", "示例", "搜索", "知识", "模式", "个人资料", "记账", "邀请", "反馈", "语言", "返回"],
};
const button = (text, callback_data) => ({ text, callback_data });
const languages = [[button("Русский","hub:ru"), button("English","hub:en"), button("中文","hub:zh")]];
const titles = {
  ru: "Что сделать?", en: "What would you like to do?", zh: "需要我做什么？",
};
const languageOf = (language) => Object.hasOwn(labels, language) ? language : "ru";

export function homeButtons(language, ai, oracleUrl) {
  const l = labels[languageOf(language)];
  return [
    [...(ai ? [button(l[0],"mode:chat")] : []), button(l[1],"mode:tasks")],
    [button(({ru:"Память",en:"Memory",zh:"记忆"})[languageOf(language)],"personal:show"),button(l[2],"hub:tools"), button(l[3],"cyb:settings")],
    ...(oracleUrl ? [[{text: "👁 " + ({ru:"Око",en:"Oracle",zh:"预言"}[languageOf(language)]), web_app:{url:oracleUrl}},button("📖 /eyes","eye:journal")]] : []),
  ];
}

const scope = "kind='note' AND title=? AND message_id=0";
export async function registerInvite(db, owner, text, now) {
  const code = /^\/start ref_([a-f0-9]{32})$/u.exec(text)?.[1];
  if (!code) return;
  await db.prepare(`INSERT OR IGNORE INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at)
    SELECT ?,?,0,'note',?,?,'saved',? WHERE EXISTS
    (SELECT 1 FROM everyday_items WHERE ${scope} AND owner_id != ? AND json_extract(content,'$.invite')=?)
    AND NOT EXISTS (SELECT 1 FROM dialogs WHERE owner_id=?)
    AND NOT EXISTS (SELECT 1 FROM cases WHERE owner_id=?)`)
    .bind(crypto.randomUUID(),owner,profileTitle,JSON.stringify({referral:code}),now,profileTitle,owner,code,owner,owner).run();
}

export async function hub(action, db, owner, render, now, language) {
  const store = personalityStore(db);
  const p = await store.read(owner);
  const lang = languageOf(p.language ?? language);
  const l = labels[lang];
  const back = [button(l[14],"home")];
  if (Object.hasOwn(labels,action)) {
    await store.set(owner,"language",action,now);
    return render(titles[action], [[button(labels[action][14],"home")]]);
  }
  if (action === "language") return render("Язык меню · Menu language · 菜单语言", [...languages,back]);
  if (action === "tools") return render(titles[lang], [
    ...(lang==="ru"?[[button("Обзор дня","mind:review"),button("Планирование","mind:guide")],[button("Медиастудия","studio:guide")]]:[]),
    [button(({ru:"Личные дела",en:"Personal lists",zh:"个人事务"})[lang],"life:0")],
    ...(lang==="ru"?[[button("Мои дела","mgr:main"),button("Агенты","auto:menu")]]:[]),
    [button(l[4],"mode:list"),button(l[5],"help:ideas")],
    [button(l[6],"help:research"),button(l[7],"help:knowledge")],
    [button(l[8],"cyb:modes"),button(l[9],"personal:show")],
    [button(l[10],"hub:business"),button(l[11],"hub:invite")],
    [button(l[12],"hub:feedback"),button(l[13],"hub:language")],
    [button("📋 /cases","list"),button("PRO","hub:pro")],back,
  ]);
  if (action === "business") return render("/farm · /orders · /csv · /plan · /contacts · /projects · /progress · /insights · /brief · /business · /waiting · /watches · /subscriptions", [back]);
  if (action === "invite") {
    if (!p.invite) {
      await store.set(owner,"invite",crypto.randomUUID().replaceAll("-",""),now);
    }
    const code = (await store.read(owner)).invite;
    const count = await db.prepare(`SELECT count(*) AS n FROM everyday_items WHERE ${scope}
      AND json_extract(content,'$.referral')=?`).bind(profileTitle,code).first();
    const url = "https://t.me/robotcyb_bot?start=ref_" + code;
    return render(url + "\nНовых запусков по ссылке — " + count.n,
      [[{text:l[11],url:"https://t.me/share/url?url="+encodeURIComponent(url)}],back]);
  }
  if (action === "feedback") return render("Что улучшить? Сохраняю только последнюю оценку.", [
    [button("👍 Всё удобно","hub:good"),button("Есть ошибка","hub:bug")],
    [button("Сложно разобраться","hub:confusing")],back]);
  if (action === "pro") return render("RobotCYB PRO · изучаем спрос. Платежи отключены.",
    [[button(p.proInterest ? "Убрать интерес" : "Мне интересно",p.proInterest ? "hub:no" : "hub:yes")],back]);
  if (["yes","no"].includes(action)) await store.set(owner,"proInterest", Number(action === "yes"), now);
  else if (["good","bug","confusing"].includes(action)) await store.set(owner,"feedback",action,now);
  else return render(titles[lang],[back]);
  return render("Спасибо, учёл.",[back]);
}

// One atomic reservation for a primary chat request, including its fallback.
export async function reserveChat(db, owner, now) {
  const minute = Math.floor(now / 60000);
  const day = Math.floor(now / 86400000);
  const start = JSON.stringify({usage:{minute,day,burst:1,total:1}});
  const result = await db.prepare(`INSERT INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at)
    VALUES (?,?,0,'note',?,?,'saved',?)
    ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=json_set(content,
      '$.usage.minute', ?, '$.usage.day', ?,
      '$.usage.burst', CASE WHEN json_extract(content,'$.usage.minute')=? THEN json_extract(content,'$.usage.burst')+1 ELSE 1 END,
      '$.usage.total', CASE WHEN json_extract(content,'$.usage.day')=? THEN json_extract(content,'$.usage.total')+1 ELSE 1 END)
    WHERE title=excluded.title AND (json_extract(content,'$.usage.minute') IS NOT ? OR json_extract(content,'$.usage.burst')<12)
      AND (json_extract(content,'$.usage.day') IS NOT ? OR json_extract(content,'$.usage.total')<200)`)
    .bind(crypto.randomUUID(),owner,profileTitle,start,now,minute,day,minute,day,minute,day).run();
  return Boolean(result.meta.changes);
}
