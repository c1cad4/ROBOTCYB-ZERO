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
 assert.equal(await refreshProjectQuotes(db,now,async()=>[{...a,fetchedAt:now-50},{...b,price:0}]),1);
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
