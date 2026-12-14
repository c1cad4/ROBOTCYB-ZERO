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
  const response = await fetch(url, {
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

export async function searchWikipedia(query,language){
  const found=await searchIndex(query,language).catch(()=>null);
  if(found?.length) return found;
  const origin=language==="ru"?"https://ru.wikipedia.org":"https://en.wikipedia.org";
  const url=new URL("/w/rest.php/v1/search/page",origin);
  url.searchParams.set("q",query.slice(0,256));
  url.searchParams.set("limit","4");
  const response=await fetch(url,{headers:{"User-Agent":"RobotCYB-ZERO/1.0 (https://robotcyb.ai/) mediawiki-research"},redirect:"error",signal:AbortSignal.timeout(2500)});
  if(!response.ok) throw Error("Wikipedia search unavailable");
  const {pages}=await response.json();
  if(!Array.isArray(pages)) throw Error("Unexpected Wikipedia response");
  return pages.filter(p=>Number.isSafeInteger(p?.id)&&p.id>0&&typeof p.title==="string").slice(0,4)
    .map(p=>({title:p.title.slice(0,100),summary:typeof p.excerpt==="string"?p.excerpt.replace(/<[^>]*>/gu,"").slice(0,500):"",url:origin+"/?curid="+p.id}));
}
