import { avatarBase64 } from "./oracle-avatar.js";
import { posterBase64 } from "./oracle-poster.js";

const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>RobotCYB</title><link rel="stylesheet" href="/oracle/release.css"><script src="https://telegram.org/js/telegram-web-app.js"></script><script src="/oracle/release.js" defer></script></head>
<body><main><header><button type="button" id="journal">Мои прогнозы</button></header>
<section id="room"><div id="eye" aria-hidden="true"><img src="/oracle/avatar" width="640" height="360" alt="" fetchpriority="high"><span class="eye-trace"></span><span class="eye-wave"></span><span class="eye-touch"></span></div><h1>RobotCYB</h1>
<section id="conversation" aria-label="Диалог" aria-live="polite"><p class="greeting">Я RobotCYB. О чём поговорим?</p></section>
<p id="status" role="status"></p><form id="form"><label class="sr" for="question">Напиши RobotCYB</label><textarea id="question" maxlength="600" rows="1" required placeholder="Напиши RobotCYB…"></textarea>
<button class="send" type="submit" aria-label="Отправить">↑</button></form></section>
<section id="results" aria-label="Прогнозы" hidden></section></main></body></html>`;

const css = `*{box-sizing:border-box}body{margin:0;background:#000;color:#e8f4ec;font:16px system-ui,sans-serif}
main{width:min(100%,36rem);min-height:100dvh;margin:auto;padding:max(.85rem,env(safe-area-inset-top)) 1rem max(1.2rem,env(safe-area-inset-bottom))}
header{display:flex;justify-content:flex-end;margin-bottom:.6rem}button,textarea{font:inherit}button{border:1px solid #335c49;background:#102019;border-radius:.65rem;color:#deffed;padding:.6rem .75rem;cursor:pointer}button:disabled{opacity:.55}button:focus-visible,textarea:focus-visible{outline:2px solid #83ffc4;outline-offset:3px}
#room{display:flex;flex-direction:column;min-height:calc(100dvh - 5.2rem);align-items:stretch}
#eye{flex:none;align-self:center;position:relative;isolation:isolate;width:min(100%,29rem);aspect-ratio:16/9;margin:clamp(.15rem,4vh,2rem) 0 .45rem}#eye img{display:block;width:100%;height:auto}#eye::after{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at 50% 56%,#78ff9c6b,transparent 29%);mix-blend-mode:screen;opacity:.12;animation:breathe 5s ease-in-out infinite}#eye[data-active]::after{animation:thinking 1.05s ease-in-out infinite}#eye[data-answer]::after{animation:signal .65s ease-out both}@keyframes breathe{50%{opacity:.42}}@keyframes thinking{0%,100%{opacity:.36}50%{opacity:.92}}@keyframes signal{15%{opacity:.95}100%{opacity:.12}}#eye[data-listening]:not([data-active]):not([data-answer])::after{opacity:.55;animation:none}#eye[data-answer]::after{animation:signal .65s ease-out both}.eye-trace,.eye-wave,.eye-touch{position:absolute;pointer-events:none;mix-blend-mode:screen;opacity:0}.eye-trace{inset:15% 17% 48%;background:radial-gradient(ellipse at 63% 39%,#ff784834,transparent 43%);animation:trace 12s ease-in-out infinite}.eye-wave{inset:22% 24% 14%;border-radius:50%;border:1px solid #6affb5;box-shadow:0 0 .7rem #48ff9370}#eye[data-active] .eye-wave{animation:inward .85s ease-out both}#eye[data-answer] .eye-wave{animation:outward .65s ease-out both}.eye-touch{inset:0;background:radial-gradient(circle at var(--touch-x,50%) var(--touch-y,56%),#a1ffd76b,transparent 17%)}#eye[data-touch] .eye-touch{animation:touch-glint .7s ease-out both}@keyframes trace{0%,68%,100%{opacity:0}82%{opacity:.58}}@keyframes inward{from{transform:scale(1);opacity:.54}to{transform:scale(.18);opacity:0}}@keyframes outward{from{transform:scale(.2);opacity:.62}to{transform:scale(1);opacity:0}}@keyframes touch-glint{25%{opacity:.95}100%{opacity:0}}h1{text-align:center;margin:0 0 .7rem;font-size:clamp(1.75rem,8vw,3rem);letter-spacing:-.05em}
#conversation{flex:1;max-height:47dvh;overflow:auto;overscroll-behavior:contain}.greeting{text-align:center;color:#c2d7ca}
article{border:1px solid #284436;border-radius:.8rem;background:#111b17;padding:.7rem .85rem;margin:.5rem 0}article p{overflow-wrap:anywhere;margin:.35rem 0}.asked{color:#abd2bd;font-size:.86rem}.verdict{font-size:1.28rem;font-weight:750;color:#83ffc4}input[type="datetime-local"]{font:inherit;color:inherit;background:#111b17;border:1px solid #345447;padding:.55rem;border-radius:.55rem;color-scheme:dark;max-width:100%}.actions{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:.7rem}
form{display:flex;gap:.5rem;align-items:end}textarea{flex:1;min-width:0;min-height:2.9rem;max-height:8rem;background:#111b17;color:#e8f4ec;border:1px solid #345447;border-radius:.85rem;padding:.7rem;resize:vertical}.send{flex:none;min-width:2.9rem;min-height:2.9rem;background:#83ffc4;color:#082719;font-size:1.25rem;font-weight:800}.telegram{color:#83ffc4}#status{color:#add0ba;min-height:1.2rem;margin:.35rem 0;font-size:.92rem}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}[hidden]{display:none!important}@media(prefers-reduced-motion:reduce){#eye::after,#eye .eye-wave,#eye .eye-trace,#eye .eye-touch{animation:none}#eye[data-active]::after,#eye[data-answer]::after{opacity:.35}}`;

const js = `const app=window.Telegram?.WebApp;
app?.ready();
const byId=id=>document.getElementById(id);
const result=byId("results"), status=byId("status"), question=byId("question"), form=byId("form"), conversation=byId("conversation");
let timezone, busy=false, journal=false, forecastId, pendingRequest;
const eye=byId("eye");
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
eye.addEventListener("animationend",event=>{
  if(event.animationName==="signal")delete eye.dataset.answer;
  if(event.animationName==="touch-glint")delete eye.dataset.touch;
});
eye.addEventListener("pointerdown",event=>{
  if(reducedMotion.matches)return;
  const bounds=eye.getBoundingClientRect();
  const x=(event.clientX-bounds.left)/bounds.width;
  const y=(event.clientY-bounds.top)/bounds.height;
  if(((x-.5)/.39)**2+((y-.5)/.43)**2>1)return;
  eye.style.setProperty("--touch-x",(100*x)+"%");
  eye.style.setProperty("--touch-y",(100*y)+"%");
  eye.dataset.touch="";
});
function listening(){
  eye.toggleAttribute("data-listening",Boolean(question.value.trim()));
}
question.addEventListener("input",listening);
const history=[];
function control(label, fn) {
  const button=document.createElement("button");
  button.type="button"; button.textContent=label;
  button.addEventListener("click",()=>perform(fn));
  return button;
}
async function request(action, payload={}) {
  const response=await fetch("/oracle/api",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action,...payload,initData:app?.initData??""})});
  const data=await response.json();
  if (!response.ok || data.error) throw Error(data.error||"RobotCYB временно недоступен.");
  return data;
}
async function perform(fn) {
  if(busy)return;
  busy=true; status.textContent="";
  try{await fn();}catch(e){status.textContent=e.message||"RobotCYB временно недоступен.";}finally{
    busy=false; delete eye.dataset.active;
  }
}
function paragraph(parent, text, style) {
  const p=document.createElement("p"); p.textContent=text; if(style)p.className=style; parent.append(p);
}
function when(value) {
  return new Intl.DateTimeFormat("ru",{timeZone:timezone,dateStyle:"medium",timeStyle:"short"}).format(value);
}
function card(entry,check,spoken) {
  const el=document.createElement("article");
  if(entry.id)el.dataset.forecast=entry.id;
  paragraph(el,spoken||entry.question,"asked");
  if(entry.reply) paragraph(el,entry.reply);
  if(entry.verdict) paragraph(el,(entry.game?"Игровой вердикт · ":"")+entry.verdict,"verdict");
  if(entry.reason) paragraph(el,entry.reason);
  if(entry.outcome) paragraph(el,entry.outcome==="y"?"Исход: сбылось":"Исход: не сбылось");
  else if(entry.id) {
    if(entry.due) paragraph(el,"Проверка: "+when(entry.due));
    const actions=document.createElement("div"); actions.className="actions";
    const update=async(action,options)=>{
      const data=await request(action,{id:entry.id,previous:entry.due??null,...options});
      for(const existing of document.querySelectorAll("article[data-forecast]")) {
        if(existing.dataset.forecast===entry.id)existing.replaceWith(card(data.entry));
      }
    };
    if(!entry.due&&check?.due) actions.append(control("Проверить · "+check.label,()=>update("schedule",{due:check.due})));
    const dateEditor=document.createElement("section");
    dateEditor.className="actions"; dateEditor.hidden=true;
    const date=document.createElement("input");
    date.type="datetime-local"; date.setAttribute("aria-label","Дата и время проверки");
    dateEditor.append(date,control("Сохранить время",async()=>{
      if(!date.value){date.reportValidity();return;}
      await update("schedule",{localTime:date.value});
    }));
    date.required=true;
    const chooseTime=()=>{dateEditor.hidden=false;date.focus();};
    actions.append(control(entry.due?"Перенести":"Выбрать время",chooseTime));
    if(entry.due)actions.append(control("Отменить проверку",()=>update("cancel")));
    actions.append(control("Сбылось",()=>update("outcome",{value:"y"})),
      control("Не сбылось",()=>update("outcome",{value:"n"})),
      control("Ещё неизвестно",chooseTime));
    el.append(actions,dateEditor);
  }
  return el;
}
async function showJournal() {
  const data=await request("list");
  timezone=data.check.zone;
  result.replaceChildren();
  paragraph(result,"Проверено прогнозов: "+data.completed);
  for(const [title,entries] of [
    ["Ждут проверки", data.entries.filter(entry=>!entry.outcome)],
    ["Завершённые", data.entries.filter(entry=>entry.outcome)],
  ]) {
    if(!entries.length)continue;
    const heading=document.createElement("h2"); heading.textContent=title;
    result.append(heading,...entries.map(entry=>card(entry,entry.check)));
  }
  if(!data.entries.length) paragraph(result,"Здесь появятся твои прогнозы.");
}
byId("journal").addEventListener("click",()=>perform(async()=>{
  if(!journal)await showJournal();
  journal=!journal; byId("room").hidden=journal; result.hidden=!journal;
  byId("journal").textContent=journal?"Вернуться к RobotCYB":"Мои прогнозы";
}));
async function ask() {
  const value=question.value.trim();
  if(!value){question.reportValidity();return;}
  status.textContent="RobotCYB думает…";
  delete eye.dataset.answer;
  eye.dataset.active="";
  if(pendingRequest?.value!==value) {
    pendingRequest={value,id:Array.from(crypto.getRandomValues(new Uint8Array(6)),x=>x.toString(16).padStart(2,"0")).join("")};
  }
  const data=await request("chat",{question:value,requestId:pendingRequest.id,id:forecastId,history:history.slice(-4)});
  const entry=data.entry||data;
  if(entry.id)forecastId=entry.id;
  if(data.check?.zone)timezone=data.check.zone;
  if(data.reply&&data.entry)paragraph(conversation,data.reply);
  conversation.append(card(entry,data.check,value));
  while(conversation.children.length>13)conversation.firstElementChild.remove();
  history.push("Ты: "+value,"RobotCYB: "+(data.reply||entry.reply||[entry.verdict,entry.reason].filter(Boolean).join(" ")));
  if(history.length>8)history.splice(0,history.length-8);
  if(question.value.trim()===value)question.value="";
  listening();
  if(!reducedMotion.matches)eye.dataset.answer="";
  pendingRequest=null; status.textContent=""; conversation.scrollTop=conversation.scrollHeight;
}
form.addEventListener("submit",event=>{event.preventDefault();void perform(ask);});
question.addEventListener("keydown",event=>{
  if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){event.preventDefault();form.requestSubmit();}
});
if(!app?.initData) {
  status.textContent="Открой /eye в чате с RobotCYB.";
  const link=document.createElement("a"); link.href="https://t.me/robotcyb_bot?start=eye";
  link.textContent="Открыть RobotCYB в Telegram"; link.className="telegram"; conversation.append(link);
  for(const button of document.querySelectorAll("button")) button.disabled=true;
}`;

const assets = new Map([
  ["/oracle",[html,"text/html"]],
  ["/oracle/style.css",[css,"text/css"]],
  ["/oracle/live-eye.css",[css,"text/css"]],
  ["/oracle/release.css",[css,"text/css"]],
  ["/oracle/app.js",[js,"application/javascript"]],
  ["/oracle/release.js",[js,"application/javascript"]],
  ["/oracle/avatar",[Uint8Array.from(atob(avatarBase64),x=>x.charCodeAt(0)),"image/webp"]],
  ["/oracle/poster",[Uint8Array.from(atob(posterBase64),x=>x.charCodeAt(0)),"image/webp"]],
]);

export function oracleAppResponse(path) {
  const asset=assets.get(path);
  if(!asset)return null;
  return new Response(asset[0],{headers:{
    "Content-Type":asset[1],
    "Content-Security-Policy":"default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options":"nosniff",
    "Cache-Control":"no-cache",
  }});
}
