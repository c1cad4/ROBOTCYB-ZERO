import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compareLeads, demoRun, demoBoard, introduction, memoryTask, exercise } from "../src/missions/demo.js";
import { nextLead, runFeedMission } from "../src/missions/feed.js";
import { harvestReport, verifyHarvest } from "../src/missions/harvest.js";
import { demoWallet } from "../src/missions/wallet.js";

const sample = () => demoBoard().offers.find(row => row.id === "m1");
function single() {
  const data = demoBoard();
  data.offers = [sample()];
  data.receipts.length = 1;
  return data;
}

test("weekly work is ordered by calendar date and distinguishes zero from missing", () => {
  const job = demoBoard().offers.find(row => row.id === "n1");
  job.harvest.reverse();
  const report = harvestReport(job);
  assert.deepEqual(report, {
    from: "2026-12-21", to: "2026-12-27", daily: [12,10,11,0,11,14,12], eggs: 70,
  });
  assert.equal(verifyHarvest(job, report), true);
  assert.equal(verifyHarvest(job, { ...report, eggs: 71 }), false);
  assert.equal(verifyHarvest(job, { ...report, daily: report.daily.toReversed() }), false);
  job.harvest.splice(3, 1);
  assert.equal(harvestReport(job), null);
  assert.equal(verifyHarvest(job, report), false);
});

test("bad inputs cannot be credited even with a matching settled receipt", () => {
  for (const corrupt of [
    o => o.harvest.pop(), o => o.harvest.push(o.harvest[0]),
    o => o.harvest[0] = o.harvest[1], o => o.harvest[1] = null,
    o => o.harvest[1].date = "2026-12-28", o => o.monday = "2026-02-30",
    o => o.monday = "2026-12-22", o => o.harvest[0].eggs = "11",
    o => o.harvest[0].eggs = -1, o => o.harvest[0].eggs = 1.01,
    o => o.harvest[0].eggs = Number.MAX_SAFE_INTEGER,
  ]) {
    const data = single();
    corrupt(data.offers[0]);
    const result = runFeedMission(data);
    assert.equal(result.jobs[0].status, "rejected");
    assert.equal(result.jobs[0].report, null);
    assert.equal(result.gross, 0);
    assert.equal(result.net, -data.cost);
  }
});

test("no outreach or expense without an open, unexpired, compatible offer", () => {
  for (const patch of [
    { accepting: false }, { accepting: 1 }, { accepting: undefined },
    { expires: demoBoard().now }, { expires: Infinity }, { service: "wallet.transfer" },
    { agent: "@user" }, { agent: "https://example.invalid" }, { price: 5000 },
    { price: "80000" }, { price: 80000.5 }, { id: "" }, { id: "a\n/spend" },
  ]) {
    const data = single();
    Object.assign(data.offers[0], patch);
    const result = runFeedMission(data);
    assert.equal(result.state, "exhausted");
    assert.equal(result.spent, 0);
    assert.deepEqual(result.jobs, []);
  }
});

test("prior payment changes ranking, unresolved buyer is paused and target stops work", () => {
  const board = demoBoard();
  const result = runFeedMission(board);
  assert.deepEqual(result.jobs.map(j => [j.order, j.status, j.priorPaid]),
    [["n1","pending",0],["m1","paid",0],["m2","paid",1]]);
  assert.equal(result.simulation, true);
  assert.equal(result.state, "reached");
  assert.equal(result.gross, 155000);
  assert.equal(result.spent, 15000);
  assert.equal(result.net, 140000);
  assert.equal(result.shortfall, 0);
  assert.equal(demoRun(1).net, -5000);
  assert.equal(demoRun(2).shortfall, 70000);
  const alternate = runFeedMission({ ...board, receipts: [] });
  assert.deepEqual(alternate.jobs.map(job => job.order), ["n1","m1","s1"]);
  assert.equal(alternate.gross, 0);
  assert.equal(alternate.state, "exhausted");
  assert.deepEqual(runFeedMission({ ...board, offers: board.offers.toReversed() }), result);
});

test("an offer cannot supply its own cost, trust score, payment or report", () => {
  const data = single();
  Object.assign(data.offers[0], { cost: 0, paid: true, trust: 99, receipt: data.receipts[0],
    status: "settled", memo: "PRIVATE-TEST", report: { eggs: 999 }, agent_ids: ["keeper"] });
  data.receipts = [];
  const result = runFeedMission(data);
  assert.equal(result.spent, data.cost);
  assert.equal(result.gross, 0);
  assert.equal(result.jobs[0].report.eggs, 85);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-TEST|keeper|settled/);
});

test("wrong payee, currency, payer, order, value or unconfirmed status never credits revenue", () => {
  for (const patch of [
    { payee: "other" }, { currency: "RUB" }, { payer: "someone" }, { order: "m2" },
    { amount: 79999 }, { amount: 80001 }, { amount: "80000" }, { status: "unknown" },
    { id: "" }, { id: undefined },
  ]) {
    const data = single();
    Object.assign(data.receipts[0], patch);
    const result = runFeedMission(data);
    assert.equal(result.jobs[0].status, "pending");
    assert.equal(result.gross, 0);
    assert.equal(result.spent, data.cost);
  }
});

test("identical receipts count once, conflicting and ambiguous receipts fail closed", () => {
  const data = single();
  const receipt = data.receipts[0];
  data.receipts.push({ ...receipt });
  assert.equal(runFeedMission(data).gross, receipt.amount);
  for (const patch of [{ order: "other" }, { id: "r3" }, { payer: "other" }, {status: "pending"}]) {
    data.receipts[1] = { ...receipt, ...patch };
    assert.equal(runFeedMission(data).gross, 0);
  }
  data.offers.push({ ...data.offers[0] });
  assert.throws(() => runFeedMission(data), /Ambiguous/);
});

test("expense cap survives missing confirmations, no repeated booking or late overspend", () => {
  const data = single();
  const job = { ...data.offers[0], cost: data.cost };
  const wallet = demoWallet(9000, data.receipts);
  wallet.book(job, true);
  const snapshot = wallet.balance();
  assert.throws(() => wallet.book({ ...job, cost: 1 }, true), /duplicate/);
  assert.throws(() => wallet.book({ ...job, id: "m2" }, true), /budget/);
  assert.deepEqual(wallet.balance(), snapshot);
  const capped = runFeedMission({ ...demoBoard(), budget: 9999 });
  assert.equal(capped.state, "budget");
  assert.equal(capped.net, -5000);
  assert.equal(capped.shortfall, capped.goal + 5000);
});

test("catalog, evidence, bounds and step inputs are limited", () => {
  for (const patch of [{ offers: Array(33) }, { receipts: Array(65) }, { now: 0 },
    { goal: NaN }, { budget: 0 }, { cost: Number.MAX_SAFE_INTEGER }, { cost: 0.1 }]) {
    assert.throws(() => runFeedMission({ ...demoBoard(), ...patch }));
  }
  for (const count of [-1, 33, 3.5, null]) assert.throws(() => demoRun(count));
});

test("CybCore export is reproducible, scoped to the built-in simulation", () => {
  const task = memoryTask();
  assert.deepEqual(task, memoryTask());
  assert.equal(task.task_id, exercise);
  assert.equal(task.capability, "memory.remember");
  assert.equal(task.source, "simulation/robotcyb-zero/" + exercise);
  assert.deepEqual(task.agent_ids, ["keeper"]);
  assert.deepEqual(JSON.parse(task.content), { ...demoRun(), exercise });
  assert.ok(task.content.length <= 8000);
});

test("CLI runs a changed synthetic board without an API or untrusted task export", () => {
  const script = fileURLToPath(new URL("../scripts/feed-mission.mjs", import.meta.url));
  const run = input => spawnSync(process.execPath, [script, "--stdin"], { input, encoding: "utf8", timeout: 5000 });
  const board = single();
  const result = run(JSON.stringify(board));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), runFeedMission(board));
  assert.equal(run("bad input").status, 1);
  assert.equal(run(" ".repeat(65537)).status, 1);
});

test("a full week can be credited only after Sunday ends in the farm calendar", () => {
  const board = single();
  const midnight = Date.parse("2026-12-28T00:00:00+10:00");
  const early = runFeedMission({ ...board, now: midnight - 1 });
  assert.equal(early.gross, 0);
  assert.equal(early.jobs[0].status, "rejected");
  assert.equal(runFeedMission({ ...board, now: midnight }).gross, 80000);
});

test("confirmed outcomes change the next lead without inheriting funds or sending a draft", () => {
  const record = { ...memoryTask(), agent_id: "keeper" };
  const { cold, learned } = compareLeads(record);
  assert.deepEqual(cold, { order: "n2", agent: "demo-north", price: 89000, priorPaid: 0 });
  assert.deepEqual(learned, { order: "m3", agent: "demo-meadow", price: 76000, priorPaid: 2 });
  assert.match(introduction(demoRun(0)), /demo-north/);
  assert.match(introduction(demoRun(1)), /demo-meadow/);
  assert.match(introduction(demoRun(2)), /заявке m2/);
  assert.match(introduction(demoRun()), /заявке m3/);
  assert.doesNotMatch(introduction(demoRun()), /demo-north|demo-south|r1|r2/);
  for (const patch of [
    { agent_id: "advisor" }, { source: "other" },
    { content: record.content.replace("pending", "paid") },
    { content: record.content.replace("TEST_RUB", "RUB") },
  ]) assert.throws(() => compareLeads({ ...record, ...patch }), /Unverified/);
});

test("reputation cannot consume the price, duplicate a job or override opt-out", () => {
  const jobs = demoRun().jobs;
  const data = demoBoard();
  data.offers = data.offers.filter(o => o.id === "s1");
  data.offers.push({ ...sample(), price: 200000 });
  data.offers.push({ ...sample(), id: "m3", price: 60000 });
  assert.equal(nextLead(data, jobs).agent, "demo-south");
  data.offers.at(-1).price = 100000;
  data.offers.at(-1).accepting = false;
  assert.equal(nextLead(data, jobs).agent, "demo-south");
  assert.throws(() => nextLead(data, [...jobs, jobs[1]]), /Duplicate/);
  data.offers.push({ ...data.offers[0], accepting: false });
  assert.throws(() => nextLead(data, jobs), /Ambiguous/);
});
