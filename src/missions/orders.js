// Offline proposals only. The farm supplies the clock, consent registry,
// stock snapshot and reviewed history separately from the incoming requests.
import { validId } from "./wallet.js";

const validTime = n => Number.isSafeInteger(n) && n > 0;
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;
const packSize = product => product === "eggs" ? 10 : product === "honey_g" ? 500 : 0;

export function orderBoard() {
  const now = Date.UTC(2026, 11, 28);
  const farm = "demo-farm", lot = "friday";
  const request = (id, buyer, packs) => ({ id, buyer, farm, lot, product: "eggs", pack: 10,
    packs, submitted_ms: now - 60000, expires_ms: now + 600000 });
  const north = request("north-1", "demo-north", 8);
  return {
    simulation: true, farm, now,
    stock: { simulation: true, lot, product: "eggs", collected: 150, committed: 20,
      family: 10, waste: 0, measured_ms: now - 60000, until_ms: now + 7200000,
      held: 0, issued: 0, free: 120, pack: 10 },
    consent: ["demo-north", "demo-south"].map(buyer => ({
      farm, buyer, lot, active: true, until_ms: now + 3600000,
    })),
    experience: {},
    requests: [north, { ...north }, request("south-1", "demo-south", 7),
      request("closed", "demo-closed", 4), { ...request("old", "demo-south", 5), expires_ms: now }],
  };
}

function stockReady(board) {
  const s = board?.stock;
  return board?.simulation === true && validId(board.farm) && validTime(board.now) &&
    s?.simulation === true && validId(s.lot) && s.pack > 0 && s.pack === packSize(s.product) &&
    [s.collected, s.committed, s.family, s.waste, s.held, s.issued, s.free].every(count) &&
    validTime(s.measured_ms) && validTime(s.until_ms) && s.measured_ms <= board.now &&
    board.now < s.until_ms && s.until_ms - s.measured_ms <= 86400000;
}

function permit(board, buyer) {
  const rows = board.consent.filter(c => c?.buyer === buyer && c.farm === board.farm && c.lot === board.stock.lot);
  return rows.length === 1 && rows[0].active === true && validTime(rows[0].until_ms) &&
    rows[0].until_ms > board.now ? rows[0].until_ms : 0;
}

// A tie only. A completed order never grants a permission or overrides FIFO.
function reviewed(board, buyer) {
  const n = board.experience?.[buyer];
  return Number.isSafeInteger(n) && n > 0;
}

function compare(board, a, b) {
  return a.submitted_ms - b.submitted_ms ||
    Number(reviewed(board, b.buyer)) - Number(reviewed(board, a.buyer)) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : a.buyer < b.buyer ? -1 : a.buyer > b.buyer ? 1 : 0);
}

export function scoutOrders(board) {
  if (!stockReady(board) || !Array.isArray(board.requests) || board.requests.length > 32 ||
      !Array.isArray(board.consent) || board.consent.length > 32) throw Error("Missing or stale order inputs");
  const { stock, farm, now } = board;
  const byKey = new Map();
  for (const r of board.requests) {
    if (r?.farm !== farm || !validId(r.buyer) || !validId(r.id) || !permit(board, r.buyer)) continue;
    const key = r.buyer + "/" + r.id;
    // Compare the commercial fields only. Never use a buyer's label, link,
    // permissions, reputation, destination or optional free text.
    const { id, buyer, lot, product, pack, packs, submitted_ms, expires_ms } = r;
    const order = { id, buyer, lot, product, pack, packs, submitted_ms, expires_ms };
    if (byKey.has(key) && JSON.stringify(byKey.get(key)) !== JSON.stringify(order))
      throw Error("Conflicting request");
    byKey.set(key, order);
  }
  return [...byKey.values()].filter(r => r.lot === stock.lot && r.product === stock.product &&
    r.pack === stock.pack && Number.isSafeInteger(r.packs) && r.packs > 0 && r.packs <= 100000 &&
    validTime(r.submitted_ms) && r.submitted_ms <= now && now-r.submitted_ms < 900000 &&
    validTime(r.expires_ms) && now < r.expires_ms)
    .sort((a, b) => compare(board, a, b));
}

function propose(board, rows) {
  const { stock, farm } = board;
  let free = stock.free;
  const jobs = rows.map(r => {
    // Derive the ceiling from the original intake, so re-planning a retry
    // cannot silently extend a reservation or change its task payload.
    const expires_ms = Math.min(r.submitted_ms + 900000, stock.until_ms, r.expires_ms, permit(board, r.buyer));
    const task = {
      version: 1, task_id: r.id, issuer: r.buyer, assignee: farm, capability: "farm.goods.hold",
      input: JSON.stringify({ simulation: true, lot: stock.lot, product: stock.product,
        pack: stock.pack, packs: r.packs, expires_ms }),
      budget: { max_runtime_ms: 3000, max_output_bytes: 1024 },
    };
    const room = Math.floor(free / stock.pack);
    const decision = { simulation: true, task_id: r.id };
    if (r.packs > room) Object.assign(decision, { state: "insufficient", available_packs_at_decision: room });
    else {
      Object.assign(decision, { state: "held", packs: r.packs, expires_ms });
      free -= r.packs * stock.pack;
    }
    return { task, decision };
  });
  return { simulation: true, jobs, free };
}

// BOB checks each proposed task against source requests and current consent.
// Reconstruct the balance from the original counts, not the proposed free field.
export function verifyOrders(board, plan) {
  if (!stockReady(board) || plan?.simulation !== true || !Array.isArray(plan.jobs)) return false;
  const { stock: s, now } = board;
  let used = s.committed + s.family + s.waste + s.held + s.issued;
  if (s.free + used !== s.collected) return false;
  try {
    const rows = scoutOrders(board);
    if (plan.jobs.length !== rows.length) return false;
    for (const [i, { task: t, decision: d }] of plan.jobs.entries()) {
      const r = rows[i];
      if (t.version !== 1 || t.capability !== "farm.goods.hold" || t.issuer !== r.buyer ||
          t.assignee !== board.farm || t.task_id !== r.id || d.task_id !== r.id || d.simulation !== true ||
          t.budget?.max_runtime_ms !== 3000 || t.budget?.max_output_bytes !== 1024 ||
          Object.keys(t.budget).length !== 2 || Object.keys(t).length !== 7) return false;
      const body = JSON.parse(t.input);
      const end = Math.min(r.expires_ms, permit(board, r.buyer), s.until_ms, r.submitted_ms + 900000);
      if (JSON.stringify(body) !== t.input || Object.keys(body).length !== 6 || body.simulation !== true || body.lot !== r.lot ||
          body.product !== r.product || body.pack !== r.pack || body.packs !== r.packs ||
          body.expires_ms !== end || end <= now) return false;
      if (used + r.pack * r.packs <= s.collected) {
        if (d.state !== "held" || d.packs !== r.packs || d.expires_ms !== end || Object.keys(d).length !== 5) return false;
        used += r.pack * r.packs;
      } else {
        const rest = s.collected - used;
        if (d.state !== "insufficient" || Object.keys(d).length !== 4 ||
            d.available_packs_at_decision !== (rest - rest % r.pack) / r.pack) return false;
      }
    }
  } catch { return false; }
  return used + plan.free === s.collected && count(plan.free);
}

export function planOrders(board) {
  const plan = propose(board, scoutOrders(board));
  if (!verifyOrders(board, plan)) throw Error("BOB could not reconcile stock");
  return plan;
}

export function orderPreview(mode) {
  const board = orderBoard();
  if (mode === "history") board.experience["demo-south"] = 1;
  if (mode === "withdraw") board.consent[0].active = false;
  const plan = planOrders(board);
  const names = { "demo-north": "Север", "demo-south": "Юг" };
  const lines = ["Симуляция · яйца к пятнице",
    "Сбор 150 шт. Уже занято 20, семье 10. Доступно 12 десятков.",
    mode === "history" ? "У Юга одна подтверждённая выдача в примере. При равном времени он первый." :
      mode === "withdraw" ? "Север отозвал согласие. Его заявка исключена." :
        "SCOUT сверил согласия и сроки. Повтор с сайта учтён один раз.", ""];
  for (const { task, decision } of plan.jobs) {
    const packs = JSON.parse(task.input).packs;
    lines.push(names[task.issuer] + " просит " + packs + " дес. " + (decision.state === "held"
      ? "Хватает на всю заявку."
      : "Доступно " + decision.available_packs_at_decision + " дес. Нужна новая заявка на меньшее количество."));
  }
  lines.push("", "BOB сверил расчёт. Остаток " + plan.free + " шт.",
    "Никому не писали. Реальных броней и платежей нет.");
  return lines.join("\n");
}
