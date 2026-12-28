import {actionable,blocked,meetingTitle,stamp} from "./project-clock.js";
import {personalityStore} from "./personality.js";

export async function projectMemory(db,owner,text,now,render,priorId){
  if(priorId){
    const row=await db.prepare("SELECT content FROM everyday_items WHERE owner_id=? AND id=? AND kind='note' AND state='saved' AND title=? AND json_valid(content)").bind(owner,priorId,meetingTitle).first();
    if(!row)return render("Проект недоступен. Открой /projects.");
    text+=" по проекту "+JSON.parse(row.content).name;
  }
  const match=/^(что (?:мы )?решили|что осталось|что просрочено|история) (?:по проекту|проекта|в проекте) [«"]?([^«»"\n]{1,48}?)[»"]?[?!.]*$/iu.exec(text);
  if(!match)return false;
  if((await personalityStore(db).read(owner)).memoryPaused)return render("Память на паузе. Настройки — /profile.");
  const key=match[2].trim().toLowerCase(), mode=match[1].toLowerCase();
  const {results}=await db.prepare("SELECT id,content,created_at FROM everyday_items WHERE owner_id=? AND kind='note' AND state='saved' AND title=? AND CASE WHEN json_valid(content) THEN json_extract(content,'$.key') END=? ORDER BY created_at DESC,id DESC LIMIT 21").bind(owner,meetingTitle,key).all();
  const lines=[],buttons=[];
  let count=0;
  for(const row of results.slice(0,20)){
    const m=JSON.parse(row.content);
    if(m.version!==1||!Array.isArray(m.parts))continue;
    const zone=m.zone||"UTC";
    let shown=false;
    for(const p of m.parts){
      const late=actionable(p)&&!p.done&&p.due&&p.due<=now;
      if(mode.includes("решили")?p.type!=="Решение":mode.includes("осталось")?!actionable(p)||p.done:mode.includes("просрочено")?!late:false)continue;
      if(++count>10)continue;
      const state=p.done?"✓":late?"Просрочено":p.type;
      lines.push(stamp(row.created_at,zone)+" · "+state+" — "+p.text.slice(0,200)+(p.due?" · срок "+stamp(p.due,zone):"")+(blocked(m.parts,p)?" · ждёт №"+(p.after+1):""));
      shown=true;
    }
    if(shown&&buttons.length<4)buttons.push([{text:"Открыть · "+stamp(row.created_at,zone),callback_data:"sec:open:"+row.id}]);
  }
  if(!results.length)return render("Такого сохранённого проекта не нашёл. Список — /projects.");
  return render([match[2],...lines,!count?"Подходящих пунктов нет.":"",count>10?"Показано 10 из "+count+".":"",results.length>20?"Проверены последние 20 записей.":""].filter(Boolean).join("\n"),buttons);
}
