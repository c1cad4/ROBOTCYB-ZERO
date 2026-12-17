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
  if(lang==="ru" && action==="tools") return render(titles.ru,[
    [button("Мои дела","mgr:main"),button("Медиастудия","studio:guide")],
    [button(l[5],"help:ideas"),button(l[6],"help:research")],
    [button(l[4],"mode:list"),button("Записи","list")],
    [button(l[7],"help:knowledge"),button(l[8],"cyb:modes")],
    [button("Ещё","hub:more"),...back],
  ]);
  if(action==="more") return render("Другие инструменты",[
    [button("Обзор дня","mind:review"),button("Планирование","mind:guide")],
    [button("Личные дела","life:0"),button("Агенты","auto:menu")],
    [button(l[10],"hub:business"),button(l[9],"personal:show")],
    [button(l[11],"hub:invite"),button(l[12],"hub:feedback")],
    [button(l[13],"hub:language"),button("PRO","hub:pro")],
    [button("К инструментам","hub:tools")],
  ]);
  if (action === "tools") return render(titles[lang], [
    [button(({ru:"Личные дела",en:"Personal lists",zh:"个人事务"})[lang],"life:0")],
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
      // Concurrent opens must keep the first issued link valid.
      await db.prepare(`INSERT INTO everyday_items (id,owner_id,message_id,kind,title,content,state,created_at)
        VALUES (?,?,0,'note',?,?,'saved',?)
        ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=json_patch(everyday_items.content,excluded.content)
        WHERE everyday_items.title=excluded.title AND json_extract(everyday_items.content,'$.invite') IS NULL`)
        .bind(crypto.randomUUID(),owner,profileTitle,JSON.stringify({invite:crypto.randomUUID().replaceAll("-","")}),now).run();
    }
    const code = (await store.read(owner)).invite;
    if(!/^[a-f0-9]{32}$/u.test(code??""))return render("Ссылка пока недоступна. Попробуй позже.",[back]);
    const count = await db.prepare(`SELECT count(*) AS n FROM everyday_items WHERE ${scope}
      AND json_extract(content,'$.referral')=?`).bind(profileTitle,code).first();
    const url = "https://t.me/robotcyb_bot?start=ref_" + code;
    return render(url + "\nНовых запусков по ссылке — " + count.n,
      [[{text:l[11],url:"https://t.me/share/url?url="+encodeURIComponent(url)+"&text="+encodeURIComponent("Попробуй RobotCYB. Скажи голосом «Через 20 минут напомни проверить насос».")}],back]);
  }
  if (action === "feedback") return render("Что улучшить? Сохраняю только последнюю оценку.", [
    [button("👍 Всё удобно","hub:good"),button("Есть ошибка","hub:bug")],
    [button("Сложно разобраться","hub:confusing")],back]);
  const choices={ai:"Больше запросов ИИ",media:"Фото и документы",agents:"Автоматизация",team:"Команда и семья"};
  if(action.startsWith("vote:")&&Object.hasOwn(choices,action.slice(5))){
    await store.patch(owner,{proInterest:1,proChoice:action.slice(5)},now);
    return hub("pro",db,owner,render,now,language);
  }
  if(action==="pro"){
    const selected=choices[p.proChoice];
    return render(["RobotCYB PRO · изучаем спрос. Платежи отключены.\nПример тарифов — /plans · Баланс — /balance.",
      "Что тебе пригодится больше всего? Сохраняю один выбор в твоём профиле. Это не подписка.",
      selected?"Твой выбор · "+selected:p.proInterest?"Интерес отмечен.":"Можно пропустить."].join("\n\n"),
      [...Object.entries(choices).map(([k,v])=>[button((p.proChoice===k?"✓ ":"")+v,"hub:vote:"+k)]),
      [button(p.proInterest?"Убрать интерес":"Мне интересно",p.proInterest?"hub:no":"hub:yes")],back]);
  }
  if (["yes","no"].includes(action)) await store.patch(owner,action==="yes"?{proInterest:1}:{proInterest:0,proChoice:null},now);
  else if (["good","bug","confusing"].includes(action)) await store.set(owner,"feedback",action,now);
  else return render(titles[lang],[back]);
  return render("Спасибо, учёл.",[back]);
}

// One atomic reservation for a primary chat request, including its fallback.
export async function reserveChat(db, owner, now) {
  const minute = Math.floor(now / 60000);
  const day = Math.floor(now / 86400000);
  const start = JSON.stringify({usage:{minute,day,burst:1,total:1,firstDay:day,days:1,requests:1,d2:0,d7:0}});
  const result = await db.prepare(`INSERT INTO everyday_items
    (id,owner_id,message_id,kind,title,content,state,created_at)
    VALUES (?,?,0,'note',?,?,'saved',?)
    ON CONFLICT(owner_id,message_id,kind) DO UPDATE SET content=json_set(content,
      '$.usage.firstDay',coalesce(json_extract(content,'$.usage.firstDay'),?),
      '$.usage.days',CASE WHEN json_extract(content,'$.usage.firstDay') IS NULL THEN 1 ELSE json_extract(content,'$.usage.days')+(json_extract(content,'$.usage.day') IS NOT ?) END,
      '$.usage.requests',coalesce(json_extract(content,'$.usage.requests'),0)+1,
      '$.usage.d2',CASE WHEN json_extract(content,'$.usage.firstDay')+2=? THEN 1 ELSE coalesce(json_extract(content,'$.usage.d2'),0) END,
      '$.usage.d7',CASE WHEN json_extract(content,'$.usage.firstDay')+7=? THEN 1 ELSE coalesce(json_extract(content,'$.usage.d7'),0) END,
      '$.usage.minute', ?, '$.usage.day', ?,
      '$.usage.burst', CASE WHEN json_extract(content,'$.usage.minute')=? THEN json_extract(content,'$.usage.burst')+1 ELSE 1 END,
      '$.usage.total', CASE WHEN json_extract(content,'$.usage.day')=? THEN json_extract(content,'$.usage.total')+1 ELSE 1 END)
    WHERE title=excluded.title AND (json_extract(content,'$.usage.minute') IS NOT ? OR json_extract(content,'$.usage.burst')<12)
      AND (json_extract(content,'$.usage.day') IS NOT ? OR json_extract(content,'$.usage.total')<200)`)
    .bind(crypto.randomUUID(),owner,profileTitle,start,now,day,day,day,day,minute,day,minute,day,minute,day).run();
  return Boolean(result.meta.changes);
}
