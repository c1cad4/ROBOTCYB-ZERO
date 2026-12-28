// Offline accounting for one replay. The only unit is simulated kopecks.
// There is no wallet address, signing interface, provider or transfer method.
export const unit = "TEST_RUB";
export const recipient = "demo-cicadafarm";
export const validId = id => typeof id === "string" && /^[a-z][a-z0-9-]{0,39}$/u.test(id);
export const money = n => Number.isSafeInteger(n) && n > 0 && n <= 100_000_000;

function indexReceipts(receipts) {
  if (!Array.isArray(receipts) || receipts.length > 64) throw Error("Invalid demo receipts");
  const byId = new Map();
  const conflicts = new Set();
  for (const row of receipts) {
    if (!validId(row?.id)) continue;
    const { id, order, payer, payee, currency, amount, status } = row;
    const entry = { id, order, payer, payee, currency, amount, status };
    const previous = byId.get(id);
    if (previous && !Object.keys(entry).every(key => previous[key] === entry[key])) {
      conflicts.add(id);
    }
    byId.set(id, entry);
  }
  return [...byId.values()].filter(row => !conflicts.has(row.id));
}

export function demoWallet(budget, receipts) {
  if (!money(budget)) throw Error("Invalid expense cap");
  const evidence = indexReceipts(receipts);
  const booked = new Set();
  let gross = 0, spent = 0;
  return {
    balance: () => ({ currency: unit, recipient, budget, gross, spent, net: gross - spent }),
    book({ id, agent, price, cost }, verified) {
      if (!validId(id) || !validId(agent) || !money(price) || !money(cost) ||
          cost > budget - spent || booked.has(id) || booked.size >= 32) {
        throw Error("Invalid, duplicate or over-budget demo order");
      }
      booked.add(id);
      spent += cost;
      const matches = evidence.filter(row => row.order === id);
      const row = matches[0];
      const paid = verified === true && matches.length === 1 && row.status === "settled" &&
        row.payer === agent && row.payee === recipient && row.currency === unit && row.amount === price;
      if (paid) gross += price;
      return { order: id, cost, received: paid ? price : 0, receipt: paid ? row.id : null };
    },
  };
}
