const projects=["openai/openai-agents-python","google/adk-python","langchain-ai/langgraph"];
const prompts=["Какую задачу вы бы поручили этому агенту первой?","На каком примере проверим новую версию?","Какие риски стоит проверить перед обновлением?"];

export async function agentNews(c,now){
  const local=new Date(now+36000000);
  const weekly=(c.mode==="дайджест"||c.mode==="воскресенье")&&local.getUTCDay()===0&&local.getUTCHours()===19;
  if(c.mode==="воскресенье"&&!weekly)return null;
  const digestId=8000000000000+Math.floor(local.getTime()/86400000);
  if(weekly&&c.seen?.includes(digestId))return null;
  const articles=await Promise.all(projects.map(async repo=>{
    try{
      const res=await fetch("https://api.github.com/repos/"+repo+"/releases/latest",{
        headers:{"User-Agent":"RobotCYB"},redirect:"manual",signal:AbortSignal.timeout(4500),
        cf:{cacheEverything:true,cacheTtl:600}
      });
      if(!res.ok)return;
      const r=await res.json(),date=Date.parse(r.published_at);
      if(r.draft||r.prerelease||!Number.isFinite(date)||date>now||now-date>(weekly?168:72)*3600000||
        !Number.isSafeInteger(r.id)||!/^[-a-z0-9._+]{1,90}$/i.test(r.tag_name)||
        typeof r.tag_name!=="string"||(!weekly&&c.seen?.includes(r.id)))return;
      const url="https://github.com/"+repo+"/releases/tag/"+encodeURIComponent(r.tag_name);
      if(r.html_url!==url)return;
      return {id:r.id,date,repo,url,tag:r.tag_name};
    }catch{return;}
  }));
  if(weekly){
    const lines=articles.filter(Boolean).sort((a,b)=>b.date-a.date)
      .map(a=>a.repo+" · "+a.tag+"\n"+a.url);
    return lines.length?{id:digestId,f:null,q:"ИИ-агенты · Последние релизы за 7 дней\n\n"+lines.join("\n\n")}:null;
  }
  const item=articles.filter(Boolean).sort((a,b)=>b.date-a.date)[0];
  if(!item)return null;
  const day=new Date(item.date+36000000).toISOString().slice(0,10);
  return {id:item.id,f:null,q:"ИИ-агенты · "+day+"\nВышла версия "+item.tag+" проекта "+item.repo+"\n"+item.url+"\n\n"+prompts[c.index%3]};
}
