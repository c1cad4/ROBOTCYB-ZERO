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
 const b={...a,mint:"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump",address:farmPool};
 assert.equal(await refreshProjectQuotes(db,now,async()=>[{...b,address:"B".repeat(43)}]),0);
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

test("scheduled quote refresh falls back after stale or invalid primary success",async t=>{
 const {collectPublicPools}=await import("../src/market.js?fresh-provider-fallback");
 const robot="8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",farm="9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump";
 const ra="5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",fa="4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii";
 let now=Date.now(),round=0; t.mock.method(Date,"now",()=>now);
 const pool=(mint,address,price)=>({attributes:{address,base_token_price_usd:price,reserve_in_usd:100},relationships:{base_token:{data:{id:"solana_"+mint}}}});
 const dex=(mint,address)=>({chainId:"solana",pairAddress:address,baseToken:{address:mint},quoteToken:{address:"So11111111111111111111111111111111111111112"},priceUsd:"0.01",liquidity:{usd:100}});
 const calls=[];
 t.mock.method(globalThis,"fetch",async raw=>{
   const url=new URL(raw);calls.push(url.hostname+url.pathname);
   if(url.hostname==="api.geckoterminal.com"){
     if(round&&url.pathname.endsWith(ra))return new Response(null,{status:503});
     if(url.pathname.endsWith(ra))return Response.json({data:pool(robot,ra,1)});
     if(url.pathname.endsWith(farm+"/pools"))return Response.json({data:[pool(farm,fa,round?null:1)]});
   }
   if(url.hostname==="api.dexscreener.com")return Response.json(url.pathname.endsWith(ra)?{pairs:[dex(robot,ra)]}:[dex(farm,fa)]);
   assert.fail("unexpected upstream: "+url.hostname);
 });
 assert.equal((await collectPublicPools()).length,2);
 round=1;now+=120000;
 const rows=await collectPublicPools();
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(r=>r.source),["DEX Screener","DEX Screener"]);
 assert.ok(rows.every(r=>r.price===0.01&&r.fetchedAt===now));
 assert.ok(calls.some(s=>s.includes("api.dexscreener.com")));
});

test("one token database write failure does not suppress the other token refresh",async t=>{
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec(readFileSync(new URL("../pilot/market.sql",import.meta.url),"utf8"));
 const now=Date.now(),a={mint:"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump",address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",source:"GeckoTerminal",price:1,reserve:100,fetchedAt:now};
 const b={...a,mint:"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump",address:"4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii"};
 const db={prepare(s){const stmt=sql.prepare(s);return {bind(...v){return {first:()=>stmt.get(...v),run:()=>{if(s.includes("INSERT INTO project_quotes")&&v[0]===a.mint)throw Error("synthetic write failure");return stmt.run(...v)}}}}}};
 assert.equal(await refreshProjectQuotes(db,now,async()=>[a,b]),1);
 assert.equal(sql.prepare("select mint from project_quotes").get().mint,b.mint);
 assert.equal(sql.prepare("select outcome from project_quote_health where mint=?").get(b.mint).outcome,"updated");
 assert.equal(sql.prepare("select outcome from project_quote_health where mint=?").get(a.mint).outcome,"no_verified_usd");
});

const robotMint="8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump";
const farmMint="9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump";
const robotPool="5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
const farmPool="4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii";
const otherMint="So11111111111111111111111111111111111111112";
const otherPool="B".repeat(43);
const thirdPool="C".repeat(43);
function providerPool(mint,address,price,liquidity,side="base"){
 const opposite=side==="base"?"quote":"base";
 return {attributes:{address,[side+"_token_price_usd"]:price,[opposite+"_token_price_usd"]:"99",reserve_in_usd:liquidity},
  relationships:{[side+"_token"]:{data:{id:"solana_"+mint}},[opposite+"_token"]:{data:{id:"solana_"+otherMint}}}};
}
function dexPair(base,quote,address,price,liquidity){
 return {chainId:"solana",pairAddress:address,baseToken:{address:base},quoteToken:{address:quote},priceUsd:price,liquidity:{usd:liquidity}};
}

test("GeckoTerminal chooses a priced lower-liquidity pool instead of an unpriced top pool",async t=>{
 const {collectPublicPools,marketReply}=await import("../src/market.js?gecko-verified-ranking");
 const hosts=[];
 t.mock.method(globalThis,"fetch",async raw=>{
   const url=new URL(raw);hosts.push(url.hostname);
   if(url.hostname==="api.geckoterminal.com"&&url.pathname.endsWith(robotPool))
     return Response.json({data:providerPool(robotMint,robotPool,"0.002",100)});
   if(url.hostname==="api.geckoterminal.com"&&url.pathname.endsWith(farmMint+"/pools"))
     return Response.json({data:[
       providerPool(farmMint,otherPool,null,100000),
       providerPool(otherMint,thirdPool,"0.5",200000),
       providerPool(farmMint,farmPool,"0.003",100,"quote"),
     ]});
   return new Response(null,{status:503});
 });
 const rows=await collectPublicPools();
 assert.deepEqual(rows.map(({mint,address,price})=>({mint,address,price})),[
   {mint:robotMint,address:robotPool,price:0.002},
   {mint:farmMint,address:farmPool,price:0.003},
 ]);
 const card=await marketReply("Наши токены",{});
 assert.ok(card.includes(farmPool));
 assert.ok(!card.includes(otherPool));
 assert.deepEqual(hosts,["api.geckoterminal.com","api.geckoterminal.com"]);
});

test("DEX Screener ranks only positive direct base prices; quote-side prices never become project prices",async t=>{
 const {collectPublicPools}=await import("../src/market.js?dex-verified-ranking");
 t.mock.method(globalThis,"fetch",async raw=>{
   const url=new URL(raw);
   if(url.hostname==="api.dexscreener.com"){
     if(url.pathname.endsWith(robotPool))return Response.json({pairs:[
       dexPair(robotMint,otherMint,otherPool,"50",100000),
       dexPair(robotMint,otherMint,robotPool,"0.002",100),
     ]});
     if(url.pathname.endsWith(farmMint))return Response.json([
       dexPair(otherMint,farmMint,otherPool,"99",200000),
       dexPair(farmMint,otherMint,thirdPool,"0",100000),
       dexPair(farmMint,otherMint,farmPool,"0.004",100),
     ]);
   }
   return new Response(null,{status:503});
 });
 const rows=await collectPublicPools();
 assert.deepEqual(rows.map(({mint,address,price,source})=>({mint,address,price,source})),[
   {mint:robotMint,address:robotPool,price:0.002,source:"DEX Screener"},
   {mint:farmMint,address:farmPool,price:0.004,source:"DEX Screener"},
 ]);
});

test("CoinGecko Onchain fallback checks all matching pools before giving up",async t=>{
 const {collectPublicPools}=await import("../src/market.js?coingecko-verified-ranking");
 t.mock.method(globalThis,"fetch",async raw=>{
   const url=new URL(raw);
   if(url.hostname==="api.coingecko.com"&&url.pathname.endsWith(robotPool))
     return Response.json({data:providerPool(robotMint,robotPool,"0.002",100)});
   if(url.hostname==="api.coingecko.com"&&url.pathname.endsWith(farmMint+"/pools"))
     return Response.json({data:[providerPool(farmMint,otherPool,"0",200000),
       providerPool(farmMint,farmPool,"0.005",100)]});
   return new Response(null,{status:503});
 });
 const rows=await collectPublicPools();
 assert.deepEqual(rows.map(r=>[r.mint,r.address,r.price,r.source]),[
    [robotMint,robotPool,0.002,"CoinGecko Onchain"],
    [farmMint,farmPool,0.005,"CoinGecko Onchain"],
 ]);
});

test("no direct verified price for quote-side DEX token leaves only the independent valid quote",async t=>{
 const {collectPublicPools}=await import("../src/market.js?dex-quote-only");
 t.mock.method(globalThis,"fetch",async raw=>{
   const url=new URL(raw);
   if(url.hostname==="api.geckoterminal.com"&&url.pathname.endsWith(robotPool))
     return Response.json({data:providerPool(robotMint,robotPool,"0.002",100)});
   if(url.hostname==="api.dexscreener.com"&&url.pathname.endsWith(farmMint))
     return Response.json({pairs:[dexPair(otherMint,farmMint,farmPool,"99",200000)]});
   return new Response(null,{status:503});
 });
 assert.deepEqual((await collectPublicPools()).map(r=>[r.mint,r.price]),[[robotMint,0.002]]);
});

function quoteStore(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../pilot/market.sql", import.meta.url), "utf8"));
  const db = {prepare(query) {
    const stmt = sql.prepare(query);
    return {bind: (...values) => ({
      run: () => stmt.run(...values), first: () => stmt.get(...values),
      all: () => ({results:stmt.all(...values)}),
    })};
  }};
  return {sql, db};
}

test("scheduled USD selection cannot choose a larger unsupported pool over a displayable one", async t => {
  const {collectPublicPools} = await import("../src/market.js?hub-pinned-pools");
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw);
    if (url.hostname === "api.geckoterminal.com" && url.pathname.endsWith(robotPool))
      return Response.json({data:providerPool(robotMint, robotPool, "0.002", 100)});
    if (url.hostname === "api.geckoterminal.com" && url.pathname.endsWith(farmMint + "/pools"))
      return Response.json({data:[providerPool(farmMint, otherPool, "9", 1e7),
        providerPool(farmMint, farmPool, "0.003", 100)]});
    return new Response(null, {status:503});
  });
  assert.deepEqual((await collectPublicPools()).map(r => r.address), [robotPool, farmPool]);
});

test("unlisted primary farm pools continue to the independent DEX source", async t => {
  const {collectPublicPools} = await import("../src/market.js?unlisted-primary");
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw);
    if (url.hostname === "api.geckoterminal.com" && url.pathname.endsWith(robotPool))
      return Response.json({data:providerPool(robotMint, robotPool, "0.002", 100)});
    if (url.hostname === "api.geckoterminal.com" && url.pathname.endsWith(farmMint + "/pools"))
      return Response.json({data:[providerPool(farmMint, otherPool, "9", 1e7)]});
    if (url.hostname === "api.dexscreener.com" && url.pathname.endsWith(farmMint))
      return Response.json([dexPair(farmMint,otherMint,farmPool,"0.002",72)]);
    return new Response(null, {status:503});
  });
  const rows = await collectPublicPools();
  assert.deepEqual(rows.map(r => [r.address, r.source]), [[robotPool, "GeckoTerminal"], [farmPool, "DEX Screener"]]);
});

test("malformed feeds, competing rows and bad reserve data cannot hide the other fresh quote", async t => {
  const {db, sql} = quoteStore(t);
  const now = Date.now();
  const a = {mint:robotMint, address:robotPool, price:1, reserve:8, fetchedAt:now, source:"GeckoTerminal"};
  const b = {...a, mint:farmMint, address:farmPool, price:2};
  assert.equal(await refreshProjectQuotes(db,now,async()=>[null, {...a,price:0}, a, {...b,fetchedAt:now-10}, b]),2);
  assert.equal(await refreshProjectQuotes(db,now+10,async()=>[null,{...b,address:otherPool,fetchedAt:now+10}],async()=>null),0);
  assert.equal(sql.prepare("SELECT fetched_at FROM project_quotes WHERE mint=?").get(farmMint).fetched_at,now);
  assert.equal(await refreshProjectQuotes(db,now+100,async()=>({}),async()=>({})),0);
  assert.equal(await refreshProjectQuotes(db,now+200,async()=>[{...a,price:2,fetchedAt:now+200}, {...a,price:3,fetchedAt:now+200},
    {...b,source:"untrusted",fetchedAt:now+200}]),0);
});

test("admin freshness agrees with the hub for invalid pools, providers and stored timestamps", async t => {
  const {projectQuoteStatus,hubQuotes} = await import("../src/market.js");
  const {db, sql} = quoteStore(t);
  const now = Date.now();
  const b = {mint:farmMint, address:farmPool, price:0.005, reserve:50, fetchedAt:now, source:"GeckoTerminal"};
  for (const change of [{address:otherPool}, {source:"untrusted"}, {price:"0.005"}, {fetchedAt:now-1}]) {
    sql.prepare("INSERT OR REPLACE INTO project_quotes VALUES(?,?,?)").run(farmMint,now,JSON.stringify({...b,...change}));
    assert.equal((await projectQuoteStatus(db,now))[1].state,"invalid");
    assert.doesNotMatch(await hubQuotes(db,now,"ru"),/0\.005/);
    assert.equal(await storedQuote(db,b,now),null);
  }
});

test("only intact identical or newer snapshots suppress an unchanged-pair warning", async t => {
  const {db,sql} = quoteStore(t);
  const now = Date.now(), warnings = [];
  t.mock.method(console, "warn", name => warnings.push(name));
  const a = {mint:robotMint,address:robotPool,price:0.01,reserve:87,fetchedAt:now,source:"GeckoTerminal"};
  const b = {...a,mint:farmMint,address:farmPool};
  const poll = (second=b) => refreshProjectQuotes(db,now,async()=>[a,second]);
  assert.equal(await poll(),2);
  assert.equal(await poll(),0);
  assert.equal(await poll({...b,fetchedAt:now-10}),0);
  assert.deepEqual(warnings,[]);
  assert.equal(await poll({...b,price:0.02}),0);
  assert.deepEqual(warnings,["incomplete_project_quotes"]);
  const health = mint => sql.prepare("SELECT outcome FROM project_quote_health WHERE mint=?").get(mint).outcome;
  assert.equal(health(robotMint),"unchanged");
  assert.equal(health(farmMint),"no_verified_usd");
  assert.equal(JSON.parse(sql.prepare("SELECT payload FROM project_quotes WHERE mint=?").get(farmMint).payload).price,b.price);
  sql.prepare("UPDATE project_quotes SET payload='{}' WHERE mint=?").run(farmMint);
  assert.equal(await poll(),0);
  assert.equal(warnings.length,2);
  assert.equal(health(farmMint),"no_verified_usd");
});

test("staging warmup proves two hub rows, retains the source timestamp and never trusts an unlisted pool", async t => {
  const {warmProjectQuotes,hubQuotes} = await import("../src/market.js");
  const {db,sql} = quoteStore(t);
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const a={mint:robotMint,address:robotPool,price:0.01,reserve:87,fetchedAt:now-1000,source:"GeckoTerminal"};
  const b={...a,mint:farmMint,address:farmPool,price:0.02};
  const bootstrap=[{...a,price:0.03},b];
  const start=await warmProjectQuotes(db,async()=>[a],bootstrap);
  assert.deepEqual(start,{direct:1,backup:1,updated:2,fresh:2,displayed:2});
  assert.match(await hubQuotes(db,now,"ru"),/0\.01.*0\.02/s);
  assert.equal(sql.prepare("SELECT max(fetched_at) t FROM project_quotes").get().t,now-1000);
  assert.deepEqual(await warmProjectQuotes(db,async()=>[a],bootstrap),{...start,updated:0});
  now+=300000;
  const fake=[{...a,fetchedAt:now+1},{...b,fetchedAt:now,address:otherPool},b];
  assert.deepEqual(await warmProjectQuotes(db,async()=>[],fake),{direct:0,backup:0,updated:0,fresh:0,displayed:0});
  assert.doesNotMatch(await hubQuotes(db,now,"ru"),/\$[0-9]/);
});

test("a slow feed is aged at completion and can't pin the hub to a future snapshot",async t=>{
  const {db,sql}=quoteStore(t);
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const a={mint:robotMint,address:robotPool,price:0.01,reserve:87,fetchedAt:now-295000,source:"GeckoTerminal"};
  const b={...a,mint:farmMint,address:farmPool};
  assert.equal(await refreshProjectQuotes(db,undefined,async()=>{
    now+=31000;
    return [a,{...b,fetchedAt:now}];
  }),1);
  assert.equal(sql.prepare("SELECT mint FROM project_quotes").get().mint,farmMint);
  assert.equal(await refreshProjectQuotes(db,now,async()=>[{...b,fetchedAt:now+1}]),0);
});

test("project cards can use verified fresh D1 prices without waiting for provider timeouts", async t=>{
  const {marketReply}=await import("../src/market.js?cards-d1");
  const {db}=quoteStore(t);
  const now=Date.now();
  const a={mint:robotMint,address:robotPool,price:0.01,reserve:87,fetchedAt:now,source:"GeckoTerminal"};
  const b={...a,mint:farmMint,address:farmPool,price:0.02};
  await refreshProjectQuotes(db,now,async()=>[a,b]);
  let requests=0;
  t.mock.method(globalThis,"fetch",async()=>{requests++;return new Response(null,{status:503})});
  const text=await marketReply("Наши токены",{MARKET_DB:db});
  assert.equal(requests,0);
  assert.match(text,/RobotCYB.*0,01.*CicadaFarm.*0,02/s);
  assert.doesNotMatch(text,/архивный/);
});

test("a backwards clock change cannot keep future memory or edge prices alive, even as stale fallback",async t=>{
  const {collectPublicPools}=await import("../src/market.js?backwards-clock");
  let now=Date.now(),calls=0,offline=false;
  t.mock.method(Date,"now",()=>now);
  const robot=providerPool(robotMint,robotPool,"0.02",100);
  const farm=providerPool(farmMint,farmPool,"0.03",100);
  const previous=Object.getOwnPropertyDescriptor(globalThis,"caches");
  Object.defineProperty(globalThis,"caches",{configurable:true,value:{default:{
    match:async req=>Response.json({snapshot:{fetchedAt:now+3600000,payload:{data:req.url.includes(robotPool)?robot:[farm]}}}),
    put:async()=>{}
  }}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,"caches",previous);else delete globalThis.caches});
  t.mock.method(globalThis,"fetch",async raw=>{
    const u=new URL(raw);
    if(offline||u.hostname!=="api.geckoterminal.com")return new Response(null,{status:503});
    calls++;
    return Response.json({data:u.pathname.includes(robotPool)?robot:[farm]});
  });
  assert.deepEqual((await collectPublicPools()).map(r=>r.fetchedAt),[now,now]);
  now-=15000;
  assert.deepEqual((await collectPublicPools()).map(r=>r.fetchedAt),[now,now]);
  assert.equal(calls,4);
  offline=true;
  now-=15000;
  assert.deepEqual(await collectPublicPools(),[]);
});

test("a pending reserve lookup cannot delay persistence of the healthy token", async t => {
  const {db,sql}=quoteStore(t);
  const now=Date.now();
  const farm={mint:farmMint,address:farmPool,source:"GeckoTerminal",price:0.02,reserve:100,fetchedAt:now};
  let release, started;
  const waiting=new Promise(resolve=>{release=resolve});
  const chainStarted=new Promise(resolve=>{started=resolve});
  const task=refreshProjectQuotes(db,now,async()=>[farm],async()=>{started(); return waiting});
  try {
    await chainStarted;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sql.prepare("SELECT mint FROM project_quotes").get()?.mint,farmMint);
    assert.equal(sql.prepare("SELECT outcome FROM project_quote_health WHERE mint=?").get(farmMint)?.outcome,"updated");
  } finally {
    release([]);
    await task;
  }
  assert.equal(await task,1);
});

test("a wedged shared reserve lookup times out once and records both missing USD results", async t => {
  const {db,sql}=quoteStore(t);
  t.mock.timers.enable({apis:["setTimeout"]});
  let started,calls=0;
  const chainStarted=new Promise(resolve=>{started=resolve});
  const now=Date.now();
  const task=refreshProjectQuotes(db,now,async()=>[],async()=>{
    calls++;
    started();
    return new Promise(()=>{});
  });
  await chainStarted;
  t.mock.timers.tick(8000);
  assert.equal(await task,0);
  assert.equal(calls,1);
  assert.deepEqual(sql.prepare("SELECT outcome FROM project_quote_health ORDER BY mint").all().map(row=>row.outcome),
    ["no_verified_usd","no_verified_usd"]);
});
