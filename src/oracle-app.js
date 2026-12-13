import { posterBase64 } from "./oracle-poster.js";

const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Око Вероятности · RobotCYB</title><link rel="stylesheet" href="/oracle/style.css"><script src="https://telegram.org/js/telegram-web-app.js"></script><script src="/oracle/app.js" defer></script></head>
<body><main><header><span>◆ ROBOTCYB</span><button type="button" id="journal">Мои прогнозы</button></header>
<section class="hero"><h1>Око<br>Вероятности</h1></section>
<section id="ask"><form id="form"><label for="question">О чём спросишь Око?</label><textarea id="question" maxlength="600" required placeholder="Я завтра получу двойку?"></textarea>
<button class="primary" type="submit">Узнать вердикт</button><button type="button" class="secondary" id="random">Наудачу</button></form></section>
<p id="status" role="status" aria-live="polite"></p><section id="results" aria-label="Прогнозы"></section></main></body></html>`;

const css = `*{box-sizing:border-box}body{margin:0;background:#080e0c;color:#e8f4ec;font:16px system-ui,sans-serif}main{max-width:38rem;margin:auto;padding:1rem 1rem 2rem}header{display:flex;align-items:center;justify-content:space-between;color:#83ffc4;font-weight:800;letter-spacing:.07em;padding:.35rem 0 1rem}button,textarea{font:inherit}button{border:1px solid #37705a;background:#13261c;border-radius:.65rem;color:#eaffef;padding:.75rem;cursor:pointer}button:disabled{opacity:.6;cursor:default}button:focus-visible,textarea:focus-visible{outline:2px solid #83ffc4;outline-offset:3px}.hero{display:flex;align-items:end;min-height:clamp(12.5rem,60vw,20rem);padding:1.15rem;border:1px solid #3b775a;border-radius:1rem;background:linear-gradient(0deg,#070e0bf5 4%,#06120b30 100%),url("/oracle/poster") center 43%/cover}
h1{font-size:clamp(2.2rem,10vw,3.8rem);line-height:.96;margin:0;text-shadow:0 2px 14px #000}form{display:grid;grid-template-columns:1fr auto;gap:.65rem;margin-top:1rem}label,textarea{grid-column:1/-1}label{font-weight:700}textarea{width:100%;min-height:5.75rem;background:#111b17;color:#e8f4ec;border:1px solid #345447;border-radius:.7rem;padding:.8rem;resize:vertical}.primary{color:#052215;background:#83ffc4;border-color:#83ffc4;font-weight:800}.secondary{padding-inline:.9rem}article{border:1px solid #345447;border-radius:.75rem;background:#111b17;padding:.9rem;margin:.75rem 0}article p{overflow-wrap:anywhere;margin:.45rem 0}.verdict{font-size:1.5rem;font-weight:800;color:#83ffc4}.actions{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:.7rem}.telegram{color:#83ffc4}#status{color:#add0ba;min-height:1.25rem;font-size:.92rem}`;

const js = `const app=window.Telegram?.WebApp;
app?.ready();
const byId=id=>document.getElementById(id);
const result=byId("results"), status=byId("status"), question=byId("question"), form=byId("form");
let check, busy=false, journal=false;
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
  if (!response.ok || data.error) throw Error(data.error||"Око временно недоступно.");
  return data;
}
async function perform(fn) {
  if(busy)return;
  busy=true; status.textContent="";
  try{await fn();}catch(e){status.textContent=e.message||"Око временно недоступно.";}finally{busy=false;}
}
function paragraph(parent, text, style) {
  const p=document.createElement("p"); p.textContent=text; if(style)p.className=style; parent.append(p);
}
function when(value) {
  return new Intl.DateTimeFormat("ru",{timeZone:check?.zone,dateStyle:"medium",timeStyle:"short"}).format(value);
}
function card(entry) {
  const el=document.createElement("article");
  paragraph(el,entry.question);
  paragraph(el,(entry.game?"Игровой вердикт · ":"")+entry.verdict,"verdict");
  paragraph(el,entry.reason);
  if(entry.outcome) paragraph(el,entry.outcome==="y"?"Исход: сбылось":"Исход: не сбылось");
  else if(entry.id) {
    if(entry.due) paragraph(el,"Проверка: "+when(entry.due));
    const actions=document.createElement("div"); actions.className="actions";
    const update=async(action,options)=>{
      const data=await request(action,{id:entry.id,...options});
      el.replaceWith(card(data.entry));
    };
    if(!entry.due&&check?.due) actions.append(control("Проверить завтра · "+check.label,()=>update("schedule",{due:check.due})));
    actions.append(control("Сбылось",()=>update("outcome",{value:"y"})),
      control("Не сбылось",()=>update("outcome",{value:"n"})));
    el.append(actions);
  }
  return el;
}
async function showJournal() {
  const data=await request("list");
  check=data.check;
  result.replaceChildren(...data.entries.map(card));
  if(!data.entries.length) paragraph(result,"Здесь появятся твои прогнозы.");
}
byId("journal").addEventListener("click",()=>perform(async()=>{
  if(!journal)await showJournal(); else result.replaceChildren();
  journal=!journal; byId("ask").hidden=journal;
  byId("journal").textContent=journal?"Спросить Око":"Мои прогнозы";
}));
async function ask(random) {
  const value=question.value.trim();
  if(!value){question.reportValidity();return;}
  status.textContent="Око проверяет сигнал…";
  const requestId=Array.from(crypto.getRandomValues(new Uint8Array(6)),x=>x.toString(16).padStart(2,"0")).join("");
  const entry=await request("ask",{question:random?"Наудачу: "+value:value,requestId});
  if(!check) check=(await request("list")).check;
  result.replaceChildren(card(entry)); status.textContent="";
}
form.addEventListener("submit",event=>{event.preventDefault();void perform(()=>ask(false));});
byId("random").addEventListener("click",()=>void perform(()=>ask(true)));
if(!app?.initData) {
  status.textContent="Для личных прогнозов открой /eye в чате с RobotCYB.";
  const link=document.createElement("a"); link.href="https://t.me/robotcyb_bot?start=eye";
  link.textContent="Открыть RobotCYB в Telegram"; link.className="telegram"; result.append(link);
  for(const button of document.querySelectorAll("button")) button.disabled=true;
}`;

const assets = new Map([
  ["/oracle",[html,"text/html"]],
  ["/oracle/style.css",[css,"text/css"]],
  ["/oracle/app.js",[js,"application/javascript"]],
  ["/oracle/poster",[Uint8Array.from(atob(posterBase64),x=>x.charCodeAt(0)),"image/webp"]],
]);

export function oracleAppResponse(path) {
  const asset=assets.get(path);
  if(!asset)return null;
  return new Response(asset[0],{headers:{
    "Content-Type":asset[1],
    "Content-Security-Policy":"default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options":"nosniff",
  }});
}
