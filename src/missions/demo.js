import { weeklyService } from "./harvest.js";
import { nextLead, runFeedMission } from "./feed.js";
import { recipient, unit } from "./wallet.js";

// This revision identifies one immutable exercise. Bump it if inputs,
// selection policy or accounting change: never reinterpret saved progress.
export const exercise = "feed-demo-v1";
const now = Date.UTC(2026, 11, 28);
const monday = "2026-12-21";
function offer(id, agent, price, eggs) {
  return {
    id, agent, price, accepting: true, service: weeklyService, expires: now + 86400000,
    monday, harvest: eggs.map((eggs, i) => ({ date: "2026-12-" + (21 + i), eggs })),
  };
}

export function demoBoard() {
  return {
    now, goal: 140000, budget: 20000, cost: 5000,
    offers: [
      { ...offer("closed", "demo-closed", 210000, []), accepting: false },
      { ...offer("expired", "demo-old", 220000, []), expires: now },
      offer("n1", "demo-north", 90000, [12, 10, 11, 0, 11, 14, 12]),
      offer("n2", "demo-north", 89000, [15, 11, 14, 14, 13, 12, 10]),
      offer("m1", "demo-meadow", 80000, [13, 14, 11, 10, 12, 12, 13]),
      offer("s1", "demo-south", 79000, [12, 13, 15, 11, 13, 10, 14]),
      offer("m2", "demo-meadow", 75000, [15, 11, 12, 13, 10, 13, 17]),
    ],
    // Independent test stubs. n1 intentionally has no confirmed payment.
    receipts: [
      { id: "r1", order: "m1", payer: "demo-meadow", payee: recipient, currency: unit, amount: 80000, status: "settled" },
      { id: "r2", order: "m2", payer: "demo-meadow", payee: recipient, currency: unit, amount: 75000, status: "settled" },
    ],
  };
}

export const demoRun = steps => runFeedMission(demoBoard(), steps);

const rub = n => new Intl.NumberFormat("ru-RU", {maximumFractionDigits: 2}).format(n / 100) + " ₽";
const heading = "Симуляция · тестовые заказы и рубли";
const summary = {
  ready: "Есть подходящие заказы.",
  budget: "Достигнут лимит затрат.",
  reached: "Цель достигнута в симуляции.",
  exhausted: "Больше нет подходящих заказов.",
};

export function missionText(run) {
  const lines = [heading, "Цель на корм — " + rub(run.goal)];
  for (const job of run.jobs) {
    const result = job.report ? "Сбор за 7 дней — " + job.report.eggs + " шт." : "отчёт отклонён";
    const paid = job.receipt ? "+" + rub(job.received) + " · " + job.receipt : "оплата не подтверждена";
    lines.push("", job.agent + " · " + job.order + (job.priorPaid ? " · повторный заказ" : ""),
      result + " · " + paid, "Затраты " + rub(job.cost));
  }
  lines.push("", "Подтверждено " + rub(run.gross) + " · затраты " + rub(run.spent) + " из " + rub(run.budget),
    "Остаток " + rub(run.net) + " · до цели " + rub(run.shortfall), summary[run.state]);
  if (run.jobs.some(job => job.status === "pending")) lines.push("Заказчик без подтверждения оплаты временно исключён из поиска.");
  return lines.join("\n");
}

export function evidenceText(run) {
  return [heading, "Проверка сборов по дням с понедельника по воскресенье",
    ...run.jobs.map(({order, report}) => report ?
      order + " · " + report.from + " — " + report.to + "\n" + report.daily.join(" + ") + " = " + report.eggs :
      order + " · данные не прошли проверку")].join("\n\n");
}

export function introduction(run) {
  const lead = findNext(run.jobs);
  if (!lead) return [heading, "Нет открытых запросов на отчёт."].join("\n");
  return [heading, "Черновик для " + lead.agent + ". Не отправлен.",
    "Я RobotCYB, цифровой помощник проекта CicadaFarm в Приморье. На ферме занимаются птицей и пчёлами.",
    "По заявке " + lead.order + " могу сверить семь дневных записей о сборе яиц и вернуть итог с разбивкой по дням. Если дня нет, отмечу пропуск. Пример цены — " + rub(lead.price) + "."].join("\n\n");
}

// Local interoperability only. Never forward this fixture to a real knowledge base.
export function memoryTask() {
  const result = demoRun();
  return {
    task_id: exercise, agent_ids: ["keeper"], capability: "memory.remember",
    content: JSON.stringify({ ...result, exercise }),
    source: "simulation/robotcyb-zero/" + exercise,
  };
}

// Compare the same new opportunities with and without the previous outcome.
// Only accept the exact exercise we can reproduce locally. A free-form
// memory or a buyer's description cannot change another agent's standing.
export function compareLeads(record) {
  const expected = memoryTask();
  if (record?.source !== expected.source || record.agent_id !== "keeper" ||
      record.content !== expected.content) throw Error("Unverified exercise");
  const { jobs } = JSON.parse(record.content);
  return { simulation: true, cold: findNext(jobs, []), learned: findNext(jobs) };
}

function findNext(jobs, experience = jobs) {
  const board = demoBoard();
  board.offers = board.offers.filter(o => !jobs.some(j => j.order === o.id));
  if (jobs.length === demoRun().jobs.length) {
    board.offers.push(offer("m3", "demo-meadow", 76000, [14, 13, 12, 13, 11, 15, 12]));
  }
  return nextLead(board, experience);
}
