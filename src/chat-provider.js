export async function chatCompletion(ai, input) {
  try {
    const result = await ai.run("@cf/meta/llama-3.1-8b-instruct-fast", input);
    if (typeof result?.response === "string" && result.response.trim()) return result;
  } catch (error) {
    if ([400, 401, 403, 429].includes(error?.status)) throw error;
  }
  console.info("chat_fallback");
  return ai.run("@cf/meta/llama-3.2-3b-instruct", input);
}
