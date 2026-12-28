import { harvestReport, verifyHarvest, weeklyService } from "./harvest.js";
import { demoWallet, money, validId } from "./wallet.js";

const maxOrders = 32;
const timestamp = n => Number.isSafeInteger(n) && n > 0;

function candidates(offers, now, cost) {
  if (!Array.isArray(offers) || offers.length > maxOrders) throw Error("Invalid order board");
  const seen = new Set();
  return offers.filter(offer => {
    if (!validId(offer?.id)) return false;
    if (seen.has(offer.id)) throw Error("Ambiguous order id");
    seen.add(offer.id);
    return validId(offer.agent) && offer.accepting === true &&
      offer.service === weeklyService && timestamp(offer.expires) && offer.expires > now &&
      money(offer.price) && offer.price > cost;
  });
}

// One open receivable per counterparty. Confirmed work influences the next
// choice for this service only. A buyer's self-reported score is never used.
function choose(pool, experience) {
  const eligible = pool.filter(o => !experience.get(o.agent)?.pending);
  // A modest, capped preference in the demo. Never use this score as money.
  const score = o => o.price * (experience.get(o.agent)?.paid ? 110 : 100);
  return eligible.sort((a, b) => score(b) - score(a) || b.price - a.price ||
    (a.id < b.id ? -1 : a.id === b.id ? 0 : 1))[0];
}

function learn(experience, job) {
  const history = experience.get(job.agent) ?? { paid: 0, pending: false };
  if (job.status === "paid") history.paid++;
  else history.pending = true;
  experience.set(job.agent, history);
}

// The caller supplies verified jobs from this service only. A recommendation
// carries neither a previous balance nor permission to execute or contact.
export function nextLead({ offers, now, cost }, verifiedJobs) {
  if (!money(cost) || !timestamp(now)) throw Error("Invalid demo policy");
  const experience = new Map();
  const seen = new Set();
  for (const job of verifiedJobs) {
    if (seen.has(job.order)) throw Error("Duplicate observation");
    seen.add(job.order);
    learn(experience, job);
  }
  const pool = candidates(offers, now, cost).filter(o => !seen.has(o.id));
  const lead = choose(pool, experience);
  return lead ? { order: lead.id, agent: lead.agent, price: lead.price,
    priorPaid: experience.get(lead.agent)?.paid ?? 0 } : null;
}

// Replay from a bounded snapshot. Cost and receipts are independent inputs,
// never read from the request for work. No messages or model calls here.
export function runFeedMission({ offers, receipts, now, goal, budget, cost }, steps = maxOrders) {
  if (!money(goal) || !money(cost) || !timestamp(now) ||
      !Number.isInteger(steps) || steps < 0 || steps > maxOrders) throw Error("Invalid demo policy");
  const wallet = demoWallet(budget, receipts);
  const pool = candidates(offers, now, cost);
  const experience = new Map();
  const jobs = [];
  let state;
  for (;;) {
    const { net, spent } = wallet.balance();
    if (net >= goal) { state = "reached"; break; }
    if (spent + cost > budget) { state = "budget"; break; }
    const order = choose(pool, experience);
    if (!order) { state = "exhausted"; break; }
    if (jobs.length >= steps) { state = "ready"; break; }
    pool.splice(pool.indexOf(order), 1);
    const report = harvestReport(order);
    // The service covers closed farm weeks in the pilot's UTC+10 calendar.
    const verified = verifyHarvest(order, report) &&
      Date.parse(report.to + "T23:59:59.999+10:00") < now;
    const entry = wallet.book({ id: order.id, agent: order.agent, price: order.price, cost }, verified);
    const status = !verified ? "rejected" : entry.receipt ? "paid" : "pending";
    const job = { ...entry, agent: order.agent, price: order.price, status,
      priorPaid: experience.get(order.agent)?.paid ?? 0, report: verified ? report : null };
    jobs.push(job);
    learn(experience, job);
  }
  const balance = wallet.balance();
  return { simulation: true, service: weeklyService, goal, state, ...balance,
    shortfall: Math.max(0, goal - balance.net), jobs };
}
