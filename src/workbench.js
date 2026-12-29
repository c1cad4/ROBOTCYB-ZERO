import { internetReply } from "./internet.js";
import { personalityStore } from "./personality.js";

const feedHelp="Лента: погода Пластун; новости пчеловодство; github cyberia-to/cyber\nДо трёх тем. Запросы передаются в Open-Meteo, Google Новости или GitHub при чтении ленты. Не указывай личные данные.";
export async function readFeed(sources,compact=false) {
  const blocks=await Promise.all(sources.map(async source=>{
    const text=await internetReply(source);
    if(!text) return "Не распознал источник.";
    if(!compact) return text.slice(0,1150);
    const lines=text.split("\n").filter(Boolean);
    return lines.slice(0,/^погода/iu.test(source)?3:2).join(" ").slice(0,210);
  }));
  return blocks.join("\n\n");
}

export async function workbench(db,message,text,now,render,api) {
  const owner=message.from.id;
  const store=personalityStore(db);
  const config=/^лента:\s*(.+)$/iu.exec(text);
  if(config) {
    const topics=[...new Set(config[1].split(";").map(s=>s.trim().replace(/^github /iu,"/github ")))];
    if(topics.length>3 || topics.some(s=>!(/^(?:погода|новости) [\p{L}\p{N} .,–-]{1,70}$/iu.test(s) ||
      /^\/github [a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]{0,60}$/iu.test(s)))) return render(feedHelp);
    await store.set(owner,"feed",topics,now);
    return render("Темы сохранены. Читать — /feed. Для утреннего плана — «Включи утреннюю ленту».\n"+feedHelp);
  }
  if(/^(?:\/feed|моя лента|включи утреннюю ленту|выключи утреннюю ленту|удали ленту)$/iu.test(text)) {
    const p=await store.read(owner);
    if(/^удали/iu.test(text)) {
      await store.patch(owner,{feed:null,morningFeed:null},now);
      return render("Лента удалена.");
    }
    if(!p.feed?.length) return render(feedHelp);
    if(/^в/iu.test(text)) {
      const enable=/^включи/iu.test(text);
      await store.set(owner,"morningFeed",enable,now);
      return render(enable?"Лента добавлена в утренний план. Расписание — /brief.":"Утренняя лента отключена.");
    }
    return render((await readFeed(p.feed))+"\n\nНастройки — «Удали ленту» или «Выключи утреннюю ленту».");
  }
  if(/^(?:\/txt|сохрани ответ в файл)$/iu.test(text)) {
    const original=message.reply_to_message;
    if(original?.chat?.id!==owner || !original.from?.is_bot || !original.text || original.forward_origin)
      return render("Ответь на текст RobotCYB командой /txt.");
    await api("sendDocument",{chat_id:owner,document:new Blob([original.text],{type:"text/plain;charset=utf-8"})});
    return true;
  }
  if(!/^(?:\/compare|сравни (?:два )?последних документа|сравни документы)$/iu.test(text)) return false;
  const {results}=await db.prepare(`SELECT title,content FROM everyday_items WHERE owner_id=? AND kind='document'
    AND state='saved' ORDER BY created_at DESC,message_id DESC LIMIT 2`).bind(owner).all();
  if(results.length!==2) return render("Сохрани два документа в личном чате и напиши /compare. Сравню последние два по строкам.");
  const [b,a]=results;
  const lines=s=>s.split(/\r?\n/u).map(x=>x.trim().replace(/[ \t]+/gu," ")).filter(Boolean);
  function diff(one,two) {
    const counts=new Map();
    for(const x of two) counts.set(x,(counts.get(x)??0)+1);
    return one.filter(x=>{
      if(!counts.get(x)) return true;
      counts.set(x,counts.get(x)-1);
      return false;
    });
  }
  const old=lines(a.content),recent=lines(b.content);
  const del=diff(old,recent),add=diff(recent,old);
  const section=(label,rows)=>label+" · "+rows.length+"\n"+rows.slice(0,6).map(x=>"• "+x.slice(0,240)).join("\n");
  const info=del.length+add.length?section("Убрано",del)+"\n"+section("Добавлено",add):"Состав строк совпадает.";
  return render(a.title+" → "+b.title+"\n"+info+"\nПорядок и оформление не сравниваю. До шести примеров на раздел.");
}
