export async function searchWikipedia(query, language) {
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
