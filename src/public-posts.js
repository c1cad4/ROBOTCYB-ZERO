const xApi = "https://api.x.com/2/";
export const xHandle = /^[a-z0-9_]{1,15}$/iu;

export function xPostId(source) {
  return /(?:^|\s|[(])https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(?:[a-z0-9_]{1,15}\/status|i\/web\/status)\/([0-9]{1,19})(?=$|[\s?#),.!])/iu.exec(source)?.[1];
}

async function xData(path, env) {
  const response = await fetch(xApi + path, {
    headers: { authorization: "Bearer " + env.X_BEARER_TOKEN },
    signal: AbortSignal.timeout(4500), redirect: "manual",
  });
  if (!response.ok) throw new Error("X unavailable");
  return response.json();
}

export async function xAuthor(handle, env) {
  if (!xHandle.test(handle)) throw new Error("Invalid handle");
  const { data } = await xData("users/by/username/" + handle + "?user.fields=protected", env);
  return data?.protected === false && /^\d{1,19}$/u.test(data.id ?? "") ? data : null;
}

export async function xPosts(id, env, since, page) {
  if (!/^\d{1,19}$/u.test(id)) throw new Error("Invalid author");
  const params = new URLSearchParams({ exclude: "replies,retweets", max_results: "5", "tweet.fields": "created_at" });
  if (since) params.set(/^\d{1,19}$/u.test(since) ? "since_id" : "start_time", since);
  if (page) params.set("pagination_token", page);
  return xData("users/" + id + "/tweets?" + params, env);
}

export const xCard = (post) => (post.text ?? "").slice(0, 340) + "\nhttps://x.com/i/web/status/" + post.id;
export async function publicPostReply(source, env) {
  const postId = xPostId(source);
  const recent = /^(?:что нового у|последние посты)\s+@([a-z0-9_]{1,15})(?:\s+в\s+X)?[.!?]*$/iu.exec(source);
  if (!postId && !recent) return null;
  if (!env.X_BEARER_TOKEN) return "Доступ к X пока не подключён. Перешли текст поста и напиши, что нужно разобрать.";
  try {
    if (postId) {
      const { data } = await xData("tweets/" + postId, env);
      return data ? "Пост в X\n\n" + xCard(data) : "Пост недоступен. Перешли его текст.";
    }
    const author = await xAuthor(recent[1], env);
    if (!author) return "Публичный профиль не найден.";
    const { data } = await xPosts(author.id, env);
    return data?.length ? "Последние посты @" + author.username + "\n\n" + data.map(xCard).join("\n\n") : "Новых публичных постов не найдено.";
  } catch {
    return "X сейчас не отдал данные. Можно переслать текст поста.";
  }
}
