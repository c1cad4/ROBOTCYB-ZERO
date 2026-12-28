// This is a prediction over two fixed, overlapping requests. The Worker
// never contacts a farm. scripts/check-hive-mission.py checks it against
// CybCore's SQLite decisions in a disposable directory.
const requests = {
  a: { issuer: "demo-north", offer: "hive2", quantity: 3, title: "А · 3 улья на 2 года" },
  b: { issuer: "demo-meadow", offer: "hive3", quantity: 2, title: "Б · 2 улья на 3 года" },
};
const stock = 4;
const now = Date.UTC(2026, 11, 28);
const start = "2027-01-01";
const expires_ms = now + 600_000;

function task(issuer, task_id, capability, fields) {
  return {
    version: 1, task_id, issuer, assignee: "demo-farm",
    capability, input: JSON.stringify({ simulation: true, ...fields }),
    budget: { max_runtime_ms: 3000, max_output_bytes: 1024 },
  };
}

function hold({ issuer, offer, quantity }, id) {
  return task(issuer, id, "farm.hives.hold", { offer, quantity, start, expires_ms });
}

export function hiveScenario(first) {
  if (first !== "a" && first !== "b") throw Error("Unknown hive scenario");
  const winner = requests[first], other = requests[first === "a" ? "b" : "a"];
  const accepted = hold(winner, "first");
  const declined = hold(other, "second");
  const cancel = task(winner.issuer, "cancel-first", "farm.hives.cancel", { hold_id: "first" });
  const fresh = hold(other, "new-request");
  return {
    simulation: true, now, free: stock - winner.quantity,
    tasks: [accepted, declined, accepted, cancel, declined, fresh],
  };
}

export function hivePreview(first, cancelled) {
  const heading = "Симуляция · 4 улья на пасеке";
  if (!first) return [heading, "Обе аренды начинаются 1 января 2027 года.",
    requests.a.title, requests.b.title, "", "Чья заявка пришла первой?",
    "Реальных броней и платежей нет."].join("\n");
  const { free } = hiveScenario(first);
  const winner = requests[first], other = requests[first === "a" ? "b" : "a"];
  return [heading, "", winner.title + " — бронь на 10 минут.",
    other.title + " — не хватает ульев. Свободно " + free + " из " + stock + ".",
    "Количество без согласия не меняем.", "",
    cancelled ? "Первая бронь отменена. Повтор прежнего запроса сохранил отказ.\n" +
      "Новая заявка " + other.title + " принята. Свободно " + (stock - other.quantity) + " из " + stock + "."
      : "Повтор первой заявки не занимает дополнительные ульи.",
    "", "Реальных броней и платежей нет."].join("\n");
}
