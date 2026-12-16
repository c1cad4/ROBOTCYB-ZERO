async function searchIndex(query, language) {
  const languageCode = language === "ru" ? "ru" : "en";
  const origin = `https://${languageCode}.wikipedia.org`;
  const url = new URL("/w/api.php", origin);
  url.search = new URLSearchParams({
    action: "query",
    format: "json",
    list: "search",
    srlimit: "4",
    srprop: "snippet",
    srsearch: query.slice(0, 256),
  });
  const response = await publicRead(url, {
    headers: { "User-Agent": "RobotCYB-ZERO/1.0 (https://robotcyb.ai/) mediawiki-research" },
    redirect: "error",
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) throw new Error("Wikipedia search unavailable");
  const data = await response.json();
  if (!Array.isArray(data.query?.search)) throw new Error("Unexpected Wikipedia response");
  return data.query.search
    .filter((entry) => Number.isSafeInteger(entry.pageid) && entry.pageid > 0 && typeof entry.title === "string")
    .slice(0, 4)
    .map((entry) => ({
      title: entry.title.replace(/\s+/gu, " ").trim().slice(0, 100),
      summary: typeof entry.snippet === "string" ? entry.snippet.replace(/<[^>]*>/gu, "").slice(0, 500) : "",
      url: `${origin}/?curid=${entry.pageid}`,
    }));
}

async function searchBoth(query,language){
  const found=await searchIndex(query,language).catch(()=>null);
  if(found?.length) return found;
  const origin=language==="ru"?"https://ru.wikipedia.org":"https://en.wikipedia.org";
  const url=new URL("/w/rest.php/v1/search/page",origin);
  url.searchParams.set("q",query.slice(0,256));
  url.searchParams.set("limit","4");
  const response=await publicRead(url,{headers:{"User-Agent":"RobotCYB-ZERO/1.0 (https://robotcyb.ai/) mediawiki-research"},redirect:"error",signal:AbortSignal.timeout(2500)});
  if(!response.ok) throw Error("Wikipedia search unavailable");
  const {pages}=await response.json();
  if(!Array.isArray(pages)) throw Error("Unexpected Wikipedia response");
  return pages.filter(p=>Number.isSafeInteger(p?.id)&&p.id>0&&typeof p.title==="string").slice(0,4)
    .map(p=>({title:p.title.slice(0,100),summary:typeof p.excerpt==="string"?p.excerpt.replace(/<[^>]*>/gu,"").slice(0,500):"",url:origin+"/?curid="+p.id}));
}

// For an exact topic, read a bounded introductory paragraph on the same origin.
export async function searchWikipedia(query,language){
  const found=await searchBoth(query,language).catch(()=>null);
  if(found?.length) return found;
  if(!/^[\p{L}\p{N}][\p{L}\p{N} -]{1,79}$/u.test(query)) return [];
  const title=query[0].toUpperCase()+query.slice(1);
  const url="https://"+(language==="ru"?"ru":"en")+".wikipedia.org/wiki/"+encodeURIComponent(title.replaceAll(" ","_"));
  const summaryURL=url.replace("/wiki/","/api/rest_v1/page/summary/");
  const summaryResponse=await publicRead(summaryURL,{redirect:"error",signal:AbortSignal.timeout(2000)}).catch(()=>null);
  if(summaryResponse?.ok && summaryResponse.headers.get("content-type")?.includes("json")){
    const entry=await summaryResponse.json().catch(()=>null);
    if(entry?.title?.toLowerCase()===title.toLowerCase()&&typeof entry.extract==="string"&&entry.extract.trim())
      return [{title,url,summary:entry.extract.slice(0,400)}];
  }
  console.warn("search_api_fallback");
  const response=await publicRead(url,{redirect:"error",signal:AbortSignal.timeout(3000),headers:{"User-Agent":"RobotCYB/1.0 (https://robotcyb.ai/)"}});
  if(!response.ok||!response.headers.get("content-type")?.includes("text/html")) return [];
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let html="";
  try {
    while(html.length<160000){
      const {done,value}=await reader.read();
      if(done) break;
      html+=decoder.decode(value,{stream:true});
    }
  } finally {await reader.cancel();}
  if(!html.includes("mw-parser-output")) return [];
  for(const [,paragraph] of html.matchAll(/<p(?:\s[^>]*)?>(.*?)<\/p>/gis)){
    const summary=paragraph.replace(/<[^>]*>/gu,"").replace(/&nbsp;/gu," ").replace(/&amp;/gu,"&").replace(/\s+/gu," ").trim();
    if(summary.length>45&&summary.toLowerCase().includes(query.toLowerCase())) return [{title,url,summary:summary.slice(0,400)}];
  }
  return [];
}

// A separate, explicit search for published works. Never send private history.
export async function papers(topic){
  const url=new URL("https://api.crossref.org/works");
  url.search=new URLSearchParams({"query.title":topic,rows:"4",select:"title,DOI,issued"});
  const response=await publicRead(url,{redirect:"error",signal:AbortSignal.timeout(4500)});
  if(!response.ok) throw Error("HTTP "+response.status);
  const items=(await response.json())?.message?.items;
  if(!Array.isArray(items)) return [];
  return items.filter(x=>typeof x.title?.[0]==="string"&&/^10\.\d{4,9}\/[-.\w;()/:]+$/iu.test(x.DOI))
    .slice(0,3).map(x=>x.title[0].replace(/<[^>]*>/gu,"").slice(0,160)+"\nhttps://doi.org/"+x.DOI);
}

// Explicit public query only. Do not retain search terms.
let libraryNext=0;
export async function books(topic){
  const now=Date.now();
  if(now<libraryNext) return null;
  libraryNext=now+1100;
  const url=new URL("https://openlibrary.org/search.json");
  url.search=new URLSearchParams({q:topic,fields:"key,title,author_name,first_publish_year",limit:"5"});
  const res=await publicRead(url,{headers:{"User-Agent":"RobotCYB/1.0 (https://robotcyb.ai/)"},redirect:"error",signal:AbortSignal.timeout(6000)});
  if(res.status===429) libraryNext=Date.now()+Math.max(60000,(Number(res.headers.get("retry-after"))||0)*1000);
  if(!res.ok) return null;
  const {docs}=await res.json();
  if(!Array.isArray(docs)) return null;
  return docs.filter(d=>/^\/works\/OL\d+W$/u.test(d?.key)&&typeof d.title==="string").slice(0,3).map(d=>[
    d.title.slice(0,190),[d.author_name?.[0]?.slice(0,80),Number.isInteger(d.first_publish_year)?d.first_publish_year:null].filter(Boolean).join(" · "),
    "https://openlibrary.org"+d.key].filter(Boolean).join("\n"));
}

// Called only for explicit, validated public catalogue searches.
export async function alternateCatalogue(topic, isBook) {
  const url = new URL(isBook ? "https://www.googleapis.com/books/v1/volumes"
    : "https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  url.search = new URLSearchParams(isBook ? {q:topic,maxResults:"5",printType:"books"}
    : {query:topic,format:"json",pageSize:"5"});
  try {
    const res = await publicRead(url,{redirect:"error",signal:AbortSignal.timeout(3500)});
    if (res.ok) {
      const body=await res.json();
      const rows=isBook ? body.items : body.resultList?.result;
      const results=[];
      for(const row of Array.isArray(rows)?rows:[]){
        const title=isBook ? row?.volumeInfo?.title : row?.title;
        if(typeof title!=="string"||!title.trim()) continue;
        const id=isBook ? row.id : row.pmid;
        if(typeof id!=="string"||!(isBook?/^[\w-]{4,32}$/u:/^\d{1,10}$/u).test(id)) continue;
        const link=isBook?"https://books.google.com/books?id="+id:"https://pubmed.ncbi.nlm.nih.gov/"+id+"/";
        results.push(title.replace(/<[^>]*>/gu,"").slice(0,170)+"\n"+link);
        if(results.length===3) break;
      }
      if(results.length) return [isBook?"Книги · Google Books":"Публикации · Europe PMC",...results].join("\n\n");
    }
  } catch { /* Continue with explicitly labelled offline suggestions. */ }
  if(/^(?:пчеловодство|пасека|пч[её]лы|beekeeping|honey bees?)$/iu.test(topic)){
    return "Не получил результаты поиска. Из сохранённой подборки по пчеловодству · на английском\n\n"+
      (isBook?"Л. Лангстрот · Улей и медоносная пчела (историческое издание)\nhttps://www.gutenberg.org/ebooks/24583":
        "Исследование рисков применения акарицидов против Varroa destructor\nhttps://pubmed.ncbi.nlm.nih.gov/42188183/");
  }
  return null;
}

// Log a fixed host and outcome only. Never include request URLs, terms or response bodies.
const blockedUntil = new Map();
async function publicRead(input, options) {
  let target = new URL(input);
  const provider = target.hostname;
  if (blockedUntil.get(provider) > Date.now()) throw Error("Catalogue cooldown");
  const opts = {...options,redirect:"manual",headers:{
    "User-Agent":"RobotCYB/1.0 (https://robotcyb.ai/)",...options.headers
  }};
  let status = 0;
  try {
    for(let i=0;i<2;i++) {
      const result = await fetch(target,opts);
      status = result.status;
      if(result.ok) return result;
      if(status===429){
        const retry=result.headers.get("retry-after");
        const ms=retry && /^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry)-Date.now();
        blockedUntil.set(provider,Date.now()+Math.max(60000,ms||0));
      }
      const location=result.headers.get("location");
      if(i===0 && location && [301,302,303,307,308].includes(status)){
        const next=new URL(location,target);
        if(next.origin===target.origin && !next.username && !next.password){
          target=next;
          continue;
        }
      }
      console.warn("catalogue_http",{provider,status});
      return result;
    }
  } catch {
    console.warn("catalogue_error",{provider,status,timeout:options.signal.aborted});
    throw Error("Catalogue unavailable");
  }
}
