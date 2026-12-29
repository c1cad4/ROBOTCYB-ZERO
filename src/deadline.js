// Bound the wait, even when the provider never resolves.
export async function bounded(task, ms = 25000) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Inference timeout")), ms);
    })]);
  } finally { clearTimeout(timer); }
}
