async function get(url, json = true) {
  const response = await fetch(url, {
    redirect: "manual", signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "RobotCYB/1.0 (https://robotcyb.ai)" },
    cf: { cacheEverything: true, cacheTtl: 300 },
  });
  if (!response.ok) throw new Error("Source unavailable");
  return json ? response.json() : response.text();
}

async function weather(city) {
  if (!city || city.length > 80) return "Напиши «Погода в Пластуне» или /weather Владивосток.";
  const query = city.replace(/^пластуне?$/iu, "Пластун").replace(/^владивостоке$/iu, "Владивосток");
  const places = await get("https://geocoding-api.open-meteo.com/v1/search?" +
    new URLSearchParams({ name: query, language: "ru", count: "3" }));
  const place = places.results?.[0];
  if (!place) return "Город не найден. Попробуй название в именительном падеже.";
  const data = await get("https://api.open-meteo.com/v1/forecast?" +
    new URLSearchParams({ latitude: place.latitude, longitude: place.longitude, timezone: "auto",
      forecast_days: "3", wind_speed_unit: "ms", current: "temperature_2m,wind_speed_10m",
      daily: "temperature_2m_min,temperature_2m_max,precipitation_probability_max" }));
  const value = (n, unit) => Number.isFinite(n) ? n + unit : "нет данных";
  const { current, daily } = data;
  return [[place.name, place.admin1, place.country].filter(Boolean).join(", "),
    current.time.replace("T", " ") + " · местное время",
    value(current.temperature_2m, " °C") + ", ветер " + value(current.wind_speed_10m, " м/с"),
    ...daily.time.map((date, i) => date + " · " + value(daily.temperature_2m_min[i], "°") + " … " +
      value(daily.temperature_2m_max[i], "°") + " · осадки " + value(daily.precipitation_probability_max[i], "%")),
    "https://open-meteo.com/"].join("\n");
}

async function github(repo) {
  const commits = await get("https://api.github.com/repos/" + repo + "/commits?per_page=3");
  if (!Array.isArray(commits) || !commits.length) return "У репозитория пока нет доступных коммитов.";
  return ["GitHub · " + repo, ...commits.map(({ sha, commit }) =>
    commit.author.date.slice(0, 10) + " · " + commit.message.split("\n")[0].slice(0, 200) +
    "\nhttps://github.com/" + repo + "/commit/" + sha)].join("\n\n");
}

async function news(topic) {
  if (topic.length > 100) return "Сократи тему до 100 символов.";
  const params = new URLSearchParams({ hl: "ru", gl: "RU", ceid: "RU:ru" });
  if (topic) params.set("q", topic);
  const xml = await get("https://news.google.com/rss" + (topic ? "/search" : "") + "?" + params, false);
  const entries = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gu)) {
    const title = /<title>(.*?)<\/title>/u.exec(match[1])?.[1];
    const link = /<link>(https:\/\/news\.google\.com\/[^<>\s]+)<\/link>/u.exec(match[1])?.[1];
    if (!title || !link || link.length > 950) continue;
    entries.push(title.replaceAll("&amp;", "&").replaceAll("&quot;", '"').slice(0, 230) +
      "\n" + link.replaceAll("&amp;", "&"));
    if (entries.length === 3) break;
  }
  return entries.length ? ["Google Новости · заголовки", ...entries].join("\n\n") : "Не удалось получить заголовки по этой теме.";
}

export async function internetReply(text) {
  const city = /^(?:погода(?: в)?|\/weather)(?:\s+([^?!\n]+))?[?!]*$/iu.exec(text);
  const repo = /^(?:(?:\/github|что нового в)\s+|https:\/\/github\.com\/)([a-z0-9-]+\/[a-z0-9_.-]+)\/?[?]?$/iu.exec(text);
  const headlines = /^(?:новости|\/news)(?:\s+(.+))?$/iu.exec(text);
  try {
    if (city) return await weather(city[1]?.trim());
    if (repo && !/\/\.{1,2}$/u.test(repo[1])) return await github(repo[1]);
    if (headlines) return await news(headlines[1]?.trim() ?? "");
    return null;
  } catch {
    return "Источник временно недоступен. Попробуй повторить запрос позже.";
  }
}
