import test from "node:test";
import assert from "node:assert/strict";
import { orderBoard, planOrders, scoutOrders, verifyOrders } from "../src/missions/orders.js";

test("SCOUT keeps current opt-ins only, deduplicates transport and rejects ambiguous conditions", () => {
  const board = orderBoard();
  assert.deepEqual(scoutOrders(board).map(r => r.id), ["north-1", "south-1"]);
  const plan = planOrders(board);
  assert.equal(plan.free, 40);
  assert.equal(plan.jobs[0].decision.packs, 8);
  assert.deepEqual(plan.jobs[1].decision, {
    simulation: true, task_id: "south-1", state: "insufficient", available_packs_at_decision: 4,
  });
  assert.deepEqual(planOrders({ ...board, requests: board.requests.toReversed() }), plan);
  board.requests[1].packs = 9;
  assert.throws(() => planOrders(board), /Conflicting/);
});

test("SCOUT does not import reputation, contact instructions or consent from a buyer", () => {
  const board = orderBoard();
  for (const r of board.requests) Object.assign(r, {
    priorPaid: 55, consent: true, active: true, url: "https://example.invalid", command: "/send",
  });
  assert.deepEqual(planOrders(board), planOrders(orderBoard()));
  board.consent[0].active = false;
  assert.deepEqual(scoutOrders(board).map(r => r.id), ["south-1"]);
  board.consent[1].until_ms = board.now;
  assert.deepEqual(scoutOrders(board), []);
  board.consent = [...orderBoard().consent, ...orderBoard().consent];
  assert.deepEqual(scoutOrders(board), []);
  board.consent = orderBoard().consent;
  board.requests = Array(33).fill(board.requests[0]);
  assert.throws(() => scoutOrders(board));
});

test("BOB rechecks withdrawal, ceilings, task routing, full quantities and independent stock arithmetic", () => {
  const b = orderBoard();
  const plan = planOrders(b);
  assert.ok(verifyOrders(b, plan));
  const changes = [
    p => { p.free++; },
    p => { p.jobs[0].task.assignee = "other"; },
    p => { p.jobs[0].task.budget.max_runtime_ms++; },
    p => { p.jobs[0].task.input = p.jobs[0].task.input.replace('"packs":8', '"packs":9'); },
    p => { p.jobs[1].decision.state = "held"; },
    p => { p.jobs[1].decision.available_packs_at_decision = 7; },
    p => { p.jobs[0].decision.expires_ms++; },
    p => { p.jobs.pop(); },
    p => { p.jobs.reverse(); },
  ];
  for (const change of changes) {
    const copy = structuredClone(plan);
    change(copy);
    assert.equal(verifyOrders(b, copy), false);
  }
  b.consent[0].active = false;
  assert.equal(verifyOrders(b, plan), false);
  b.stock.free = 121;
  assert.throws(() => planOrders(b), /BOB/);
});

test("reviewed handovers only break equal-time ties and do not revive a closed request", () => {
  const b = orderBoard();
  b.experience["demo-south"] = 1;
  assert.equal(planOrders(b).jobs[0].task.issuer, "demo-south");
  assert.equal(planOrders(b).free, 50);
  b.requests[2].submitted_ms++;
  assert.equal(planOrders(b).jobs[0].task.issuer, "demo-north");
  b.consent[1].active = false;
  assert.equal(planOrders(b).jobs.length, 1);
});

test("expired stock cannot be promised, zero stays explicit, and a short consent shortens the hold", () => {
  const b = orderBoard();
  for (const change of [{ collected: null }, { committed: -1 }, { pack: 1 }, { measured_ms: b.now+1 },
    { until_ms: b.now }, { simulation: false }, { waste: true }]) {
    assert.throws(() => planOrders({ ...b, stock: { ...b.stock, ...change } }));
  }
  b.consent[0].until_ms = b.now + 300;
  assert.equal(planOrders(b).jobs[0].decision.expires_ms, b.now + 300);
  Object.assign(b.stock, { collected: 0, family: 0, committed: 0, free: 0 });
  assert.equal(planOrders(b).free, 0);
  assert.ok(planOrders(b).jobs.every(j => j.decision.state === "insufficient"));
});

test("only whole honey jars fit after waste, prior holds, issues and family stock", () => {
  const b = orderBoard();
  Object.assign(b.stock, { product: "honey_g", pack: 500, collected: 6050, family: 500, waste: 40,
    committed: 0, issued: 1000, held: 500, free: 4010 });
  for (const r of b.requests) Object.assign(r, { product: "honey_g", pack: 500 });
  const plan = planOrders(b);
  assert.equal(plan.free, 10);
  assert.equal(plan.jobs[1].decision.available_packs_at_decision, 0);
});

test("replaying a request from another channel cannot extend its original deadline", () => {
  const board = orderBoard();
  board.requests = [{ ...board.requests[0], expires_ms: board.now + 3600000 }];
  const first = planOrders(board);
  assert.equal(first.jobs[0].decision.expires_ms, board.requests[0].submitted_ms + 900000);
  board.now += 60000;
  assert.deepEqual(planOrders(board), first);
  board.now = first.jobs[0].decision.expires_ms;
  assert.deepEqual(planOrders(board).jobs, []);
});
