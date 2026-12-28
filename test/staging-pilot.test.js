// Both Worker entry points with four disposable databases and mocked transports.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/worker.js";
import guard from "../guard/worker.js";
import { MAIN, SCOUT, BOB, handleRoomAsk } from "../src/agent-room.js";
import { sharedChat } from "../src/shared-chat.js";
import { newsDeliveryStatus } from "../src/social.js";
import { hubQuotes, projectQuoteStatus } from "../src/market.js";

const sunday = Date.UTC(2026, 11, 27, 9); // 19:00 in Vladivostok
const room = { id: -123, title: "robotcyb agent", type: "group" };
const bots = { [MAIN]: 101, [SCOUT]: 102, [BOB]: 103 };
const human = id => ({ id, is_bot: false });
const bot = username => ({ username, id: bots[username], is_bot: true });
const observer = { id: 104, is_bot: true, username: "robotcyb_guard_bot" };

function storage(t, files) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const file of files) sql.exec(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  const binding = {
    prepare(query) {
      const s = sql.prepare(query);
      const bound = values => ({
        bind: (...args) => bound(args), first: async () => s.get(...values),
        all: async () => ({ results: s.all(...values) }), run: async () => ({ meta: s.run(...values) }), executeBatch: () => ({ meta: s.run(...values) }),
      });
      return bound([]);
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const rows = [];
        for (const s of stmts) rows.push(s.executeBatch());
        sql.exec("COMMIT");
        return rows;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
  return { sql, binding };
}

function scenario(t) {
  const files = readdirSync(new URL("../migrations/", import.meta.url)).filter(f => f.endsWith(".sql")).sort();
  const primary = storage(t, files.map(file => "migrations/" + file));
  const chat = storage(t, ["migrations/0004_everyday.sql", "pilot/agent-room/schema.sql"]);
  const market = storage(t, ["pilot/market.sql"]);
  const review = storage(t, ["guard/schema.sql"]);
  const env = {
    DB: primary.binding, AGENT_ROOM_DB: chat.binding, MARKET_DB: market.binding,
    PILOT_USER_IDS: "11,12", TELEGRAM_BOT_TOKEN: "101:fixture", AGENT_ROOM_REACTIONS: "on",
    AGENT_ROOM_CONFIG: JSON.stringify({ chat: room.id, owner: 11, people: [11,12], bots }),
  };
  const sentinel = {
    GUARD_MODE: "observe", GUARD_DB: review.binding, GUARD_TRANSPORT: "poll", GUARD_CHATS: String(room.id),
    GUARD_TRUSTED_IDS: "101,102,103", GUARD_TOKEN: "104:fixture",
  };
  return { env, sentinel, primary, review };
}

async function tick(handler, env, scheduledTime, cron = "* * * * *") {
  const jobs = [];
  await handler.scheduled({ cron, scheduledTime }, env, { waitUntil: job => jobs.push(job) });
  await Promise.all(jobs);
}

test("staging rehearsal never polls quote providers with a private or room database binding", async t => {
  const { env, sentinel } = scenario(t);
  env.GUARD_DB = sentinel.GUARD_DB;
  t.mock.method(Date, "now", () => sunday);
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(null, {status:503}));
  for (const MARKET_DB of [env.DB, env.AGENT_ROOM_DB, env.GUARD_DB])
    await tick(worker, { ...env, MARKET_DB }, sunday);
  assert.equal(requests.mock.callCount(), 0);
});

test("staging rehearsal runs Sunday scheduler, two users, reactions, two quotes and GUARD with no live transport", async t => {
  const { env, sentinel, primary, review } = scenario(t);
  const posts = [], reactions = [], observed = [], denied = [], offsets = [];
  const warnings = [];
  t.mock.method(console, "warn", name => warnings.push(name));
  let now = sunday - 60000, sequence = 100;
  t.mock.method(Date, "now", () => now);
  const message = (from, text) => ({ from, chat: room, message_id: sequence++, date: now/1000, text });
  const record = m => observed.push({ update_id: m.message_id, message: m });
  const api = actor => async (method, body) => {
    if (body.chat_id !== room.id) { denied.push("wrong destination"); return false; }
    if (method === "getChat") return room;
    if (method === "getChatAdministrators") return [{ status:"creator", user:human(11) }];
    if (method === "setMessageReaction") { reactions.push(body); return true; }
    if (method === "sendMessage") {
      const post = message(bot(actor), body.text);
      posts.push(post);
      record(post);
      return post;
    }
    denied.push(method);
  };
  const reply = result => Response.json({ ok: true, result });
  const pools = [
    ["8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump","5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",0.001],
    ["9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump","4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii",0.002],
  ];
  t.mock.method(globalThis, "fetch", async (raw, options) => {
    const url = new URL(raw);
    if (url.hostname === "api.telegram.org") {
      const method = url.pathname.split("/").at(-1);
      const body = JSON.parse(options.body);
      if (url.pathname.startsWith("/bot101:fixture/")) return reply(await api(MAIN)(method, body));
      if (url.pathname.startsWith("/bot104:fixture/")) {
        const data = { getMe:observer, getChat:room, getWebhookInfo:{url:""},
          getChatMember:{status:"member", user:observer} };
        if (Object.hasOwn(data, method)) return reply(data[method]);
        if (method === "getUpdates") {
          offsets.push(body.offset);
          return reply([...observed.toReversed(),observed[0]]);
        }
      }
    }
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/releases/latest")) {
      const repo = url.pathname.split("/").slice(2,4).join("/");
      return Response.json({ id: 800 + repo.length, published_at:new Date(now-3600000).toISOString(),
        tag_name:"v1-test", html_url:"https://github.com/"+repo+"/releases/tag/v1-test" });
    }
    if (url.hostname === "api.geckoterminal.com") {
      const [mint,address,price] = pools.find(([m,a]) => url.pathname.includes(m)||url.pathname.endsWith(a));
      const data = { attributes:{ address, base_token_price_usd:price, reserve_in_usd:100 },
        relationships:{base_token:{data:{id:"solana_"+mint}}} };
      return Response.json({ data: url.pathname.endsWith("/pools") ? [data] : data });
    }
    denied.push(url.hostname);
    return new Response(null,{status:503});
  });

  await sharedChat({message:message(human(11),"/social дайджест ии")},env,api(MAIN),[],now);
  for (const [actor, target] of [[human(11), MAIN], [human(12), SCOUT], [bot(MAIN), BOB]]) {
    const ask = message(actor, "/ask@" + target + " Спасибо!");
    record(ask);
    const run = () => handleRoomAsk(ask,env,api(target),target,now,async () => "Пожалуйста!");
    await Promise.all([run(),run()]);
  }
  assert.equal(reactions.length,3);
  assert.equal(new Set(reactions.map(r => r.message_id)).size,3);
  assert.ok(new Set(reactions.map(r => r.reaction[0].emoji)).size > 1);
  now = sunday;
  await tick(worker,env,now,"17 * * * *");
  assert.deepEqual((await projectQuoteStatus(env.MARKET_DB,now)).map(r=>r.state),["missing","missing"]);
  await Promise.all([tick(worker,env,now),tick(worker,env,now)]);
  assert.deepEqual((await projectQuoteStatus(env.MARKET_DB,now)).map(r=>r.state),["fresh","fresh"]);
  assert.match(await hubQuotes(env.MARKET_DB,now,"ru"), /ROBOTCYB.*0\.001.*CICADAFARM.*0\.002/su);
  const stats = await newsDeliveryStatus(env.AGENT_ROOM_DB,room.id);
  assert.deepEqual(stats.sunday,{ slot:sunday, state:"confirmed" });
  assert.equal(posts.filter(p=>p.text.includes("Последние релизы за 7 дней")).length,1);
  assert.equal(primary.sql.prepare("SELECT count(*) n FROM everyday_items WHERE owner_id<0").get().n,0);

  const edit = message(bot(SCOUT),"");
  edit.edit_date = now/1000;
  edit.rich_message = { blocks:[{ type:"buttons", buttons:[{ text:"telegram.org",url:"https://example.invalid" }] }] };
  observed.push({update_id:edit.message_id,edited_message:edit});
  await tick(guard,sentinel,now);
  await tick(guard,sentinel,now+60000);
  assert.deepEqual(offsets,[0,edit.message_id+1]);
  assert.equal(review.sql.prepare("SELECT count(*) n FROM events").get().n,observed.length);
  assert.equal(review.sql.prepare("SELECT count(*) n FROM events WHERE result='link-mismatch'").get().n,1);
  assert.deepEqual(denied,[]);
  assert.deepEqual(warnings.filter(w => w === "incomplete_project_quotes"), []);
});
