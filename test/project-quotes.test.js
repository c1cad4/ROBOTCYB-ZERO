import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {storedQuote,refreshProjectQuotes} from "../src/market.js";
test("Both token snapshots remain independent on partial outages, old polls, invalid pools and expiry",async t=>{
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
 const db={prepare(s){const stmt=sql.prepare(s);return {bind(...v){return {first:()=>stmt.get(...v),run:()=>stmt.run(...v)}}}}};
 const now=Date.now();
 const a={mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",source:"GeckoTerminal",price:1,reserve:100,fetchedAt:now};
 const b={...a,mint:"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump",address:"B".repeat(43)};
 assert.equal(await refreshProjectQuotes(db,now,async()=>[a,b]),2);
 assert.equal(await refreshProjectQuotes(db,now,async()=>[{...a,fetchedAt:now-50},{...b,price:0}]),0);
 assert.equal(await refreshProjectQuotes(db,now,async()=>[{...a,address:b.address}]),0);
 for(const token of [a,b]){
   assert.match(await storedQuote(db,token,now),/архивный снимок/);
   assert.equal(await storedQuote(db,token,now+86400000),null);
   assert.equal(sql.prepare("select fetched_at from project_quotes where mint=?").get(token.mint).fetched_at,now);
 }
});

test("quote diagnostics distinguish disabled, missing, fresh, archival, expired and invalid",async t=>{
 const {projectQuoteStatus}=await import("../src/market.js");
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
 const db={prepare(s){const stmt=sql.prepare(s);return {bind(...v){return {first:()=>stmt.get(...v),run:()=>stmt.run(...v)}}}}};
 const now=Date.now();
 const a={mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",source:"GeckoTerminal",price:1,reserve:100,fetchedAt:now};
 const states=async(db,at)=> (await projectQuoteStatus(db,at)).map(r=>r.state);
 assert.deepEqual(await states(null,now),["disabled","disabled"]);
 assert.deepEqual(await states(db,now),["missing","missing"]);
 await refreshProjectQuotes(db,now,async()=>[a]);
 assert.deepEqual(await states(db,now),["fresh","missing"]);
 assert.deepEqual(await states(db,now+600000),["archival","missing"]);
 assert.deepEqual(await states(db,now+86400000),["expired","missing"]);
 sql.prepare("UPDATE project_quotes SET fetched_at=?").run(now+1);
 assert.deepEqual(await states(db,now+60000),["invalid","missing"]);
});

test("failed USD polls persist separate verified chain ratios and never fabricate USD prices",async t=>{
 const {storedReserve,projectQuoteStatus}=await import("../src/market.js");
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
 const db={prepare(s){const stmt=sql.prepare(s);return {bind(...v){return {first:()=>stmt.get(...v),run:()=>stmt.run(...v)}}}}};
 const now=Date.now();
 const a={mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",slot:100,base:1000,sol:1,at:now};
 const b={...a,mint:"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump",address:"4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii",sol:-1};
 let calls=0;
 assert.equal(await refreshProjectQuotes(db,now,async()=>[],async()=>{calls++;return [a,b]}),0);
 assert.equal(calls,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM project_quotes").get().n,0);
 assert.deepEqual(await storedReserve(db,a,now),a);
 assert.equal(await storedReserve(db,b,now),null);
 assert.equal(await storedReserve(db,a,now+1800001),null);
 const health=await projectQuoteStatus(db,now);
 assert.deepEqual(health.map(r=>r.state),["missing","missing"]);
 assert.deepEqual(health.map(r=>r.outcome),["no_verified_usd","no_verified_usd"]);
 assert.equal(health[0].rpcAge,0);
 await refreshProjectQuotes(db,now+60000,async()=>[],async()=>[{...a,address:"B".repeat(43),at:now+60000}]);
 assert.deepEqual(await storedReserve(db,a,now+60000),a);
 assert.equal((await projectQuoteStatus(db,now+60000))[0].attemptedAt,now+60000);
});
