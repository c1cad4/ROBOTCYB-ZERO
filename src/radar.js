import {papers,searchWikipedia} from "./research.js";
import {internetReply} from "./internet.js";

const safeTopic=s=>/^[\p{L}][\p{L}\d -]{1,64}$/u.test(s)&&!/\d{6}|секрет|парол|токен доступа|ключ api|password/iu.test(s);
const hosts=new Set(["robotcyb.ai","core.telegram.org","developers.cloudflare.com","ru.wikipedia.org","en.wikipedia.org"]);
export function pageURL(input){
  const u=new URL(input);
  if(u.protocol!=="https:"||u.port||u.username||u.password||u.search||u.hash||!hosts.has(u.hostname)||u.href.length>500||
    !/^\/[\p{L}\d_./()-]*$/u.test(decodeURIComponent(u.pathname)))throw Error("page");
  return u.href;
}
async function read(url){
  const res=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(6000),headers:{"User-Agent":"RobotCYB/1.0 (https://robotcyb.ai)"}});
  if(!res.ok||!res.body||Number(res.headers.get("content-length"))>750000)throw Error("source");
  const stream=res.body.getReader(),decoder=new TextDecoder();
  let html="",size=0;
  for(;;){
    const {value,done}=await stream.read();
    if(done)break;
    if((size+=value.length)>750000){await stream.cancel();throw Error("size");}
    html+=decoder.decode(value,{stream:true});
  }
  return html+decoder.decode();
}
export async function pageData(url){
  const raw=await read(pageURL(url));
  const strip=s=>s.replace(/<[^>]{1,2048}>/gu," ").replace(/&nbsp;/gu," ").replace(/&amp;/gu,"&").replace(/\s+/gu," ").trim();
  const title=strip(raw.match(/<title[^>]*>([^<]*)</iu)?.[1]||"").slice(0,120);
  const body=raw.match(/<body\b[^>]*>([\s\S]*?)<\/body>/iu)?.[1];
  if(!body)throw Error("body");
  const text=strip(body.replace(/<(script|style|noscript|svg|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/giu," ").replace(/<!--[\s\S]*?-->/gu," "));
  if(text.length<40)throw Error("empty");
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(title+"\n"+text));
  return {hash:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join(""),title,text};
}
export async function location(city){
  if(!safeTopic(city))throw Error("city");
  const geo=JSON.parse(await read("https://geocoding-api.open-meteo.com/v1/search?"+new URLSearchParams({name:city,count:3,language:"ru"})));
  const p=geo.results?.[0];
  if(!p||!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude))throw Error("location");
  return {lat:p.latitude,lon:p.longitude,label:[p.name,p.admin1,p.country].filter(Boolean).join(", ").slice(0,140)};
}
export async function temperature(p){
  if(!Number.isFinite(p.lat)||!Number.isFinite(p.lon))throw Error("invalid");
  const data=JSON.parse(await read("https://api.open-meteo.com/v1/forecast?"+new URLSearchParams({latitude:p.lat,longitude:p.lon,current:"temperature_2m",timezone:"auto"})));
  const t=data.current?.temperature_2m;
  if(!Number.isFinite(t)||data.current_units?.temperature_2m!=="°C")throw Error("temperature");
  return t;
}
export const triggered=(item,t)=>item.direction==="ниже"?t<item.limit:t>item.limit;

async function findProjects(topic){
 const query=new URLSearchParams({q:topic+" telegram in:name,description,readme archived:false",sort:"updated",per_page:"5"});
 const data=JSON.parse(await read("https://api.github.com/search/repositories?"+query));
 return (data.items||[]).filter(x=>/^[\w-]+\/[\w.-]+$/u.test(x.full_name)&&!x.fork&&!x.archived).map(x=>
   "https://github.com/"+x.full_name+"\nОбновлён "+String(x.pushed_at||"—").slice(0,10)+" · ★ "+(x.stargazers_count||0));
}
export async function radar(text,now,render){
  if(text==="/radar")return render("Публичные запросы отправляются внешним источникам. Не указывай личные данные.\nПоиск по источникам: пчеловодство\nНайди проекты агентов: python\nНайди проекты сообществ: open source\nПрочитай страницу https://robotcyb.ai/\nСледи за страницей https://robotcyb.ai/\nСледи за температурой Пластун ниже -15\nСледи за новостями: пасека\nПодписки — /watches. Сохранить ответ — /save в ответ на него.");
  const page=/^прочитай страницу (https:\/\/\S+)$/iu.exec(text);
  const m=/^(поиск по источникам|найди проекты агентов|найди проекты сообществ)[: ]+(.+)$/iu.exec(text);
  if(!page&&!m)return false;
  const at="Запрос · "+new Date(now).toISOString().slice(0,16).replace("T"," ")+" UTC";
  if(page){
    try{
      const u=pageURL(page[1]),p=await pageData(u);
      return render([p.title,"Фрагмент страницы",p.text.slice(0,1700),u,at].join("\n"));
    }catch{return render("Страница недоступна. Поддерживаются статические страницы до 750 КБ без перенаправлений · "+[...hosts].join(", "));}
  }
  const topic=m[2].trim();
  if(!safeTopic(topic))return render("Укажи публичную тему до 65 символов без личных данных.");
  if(/^найди/iu.test(m[1])){
    const results=await findProjects((/агентов/iu.test(m[1])?"agent ":"community ")+topic).catch(()=>null);
    return render([at,"GitHub · открытые проекты. Активность групп и поддержка /ask не проверены.",...(results?.length?results:[results?"Совпадений нет.":"GitHub временно недоступен."])].join("\n\n"));
  }
  const [wiki,science,news]=await Promise.all([
    searchWikipedia(topic,"ru").catch(()=>[]),papers(topic).catch(()=>[]),internetReply("новости "+topic).catch(()=>null)
  ]);
  const entries=wiki.slice(0,2).map(x=>x.title+"\n"+x.url);
  const headlines=(news||"").split("\n\n").filter(x=>x.includes("\nhttps://news.google.com/")&&x.length<900).slice(0,1);
  const sources=[["Википедия",entries],["Crossref",science.filter(x=>x.length<450).slice(0,2)],["Google Новости",headlines]];
  const n=sources.filter(([,a])=>a.length).length;
  return render(["Поиск · "+topic,at,"Источников с результатами — "+n+" из 3. Совпадение темы не подтверждает утверждение.",...sources.map(([s,a])=>s+"\n"+(a.join("\n")||"Нет доступных результатов."))].join("\n\n"));
}