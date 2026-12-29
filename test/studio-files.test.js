import test from "node:test";
import assert from "node:assert/strict";
import {csvRows,sendTable,tableRequest} from "../src/table.js";
import {searchWikipedia} from "../src/research.js";

test("CSV to Excel retains literals and IDs without formulas",async()=>{
  assert.ok(tableRequest.test("Таблица в Excel"));
  const rows=csvRows('Код;Цена\r\n001;"=SUM(A1)"\r\n002;"35,5"');
  assert.deepEqual(rows[2],["002","35,5"]);
  const file=await sendTable(JSON.stringify(rows),13,(_,body)=>body.document,assert.fail,"Таблица в Excel");
  assert.match(file.type,/spreadsheetml.sheet$/);
  const bytes=await file.text();
  assert.match(bytes,/^PK/);
  assert.match(bytes,/>001</);
  assert.match(bytes,/>=SUM\(A1\)</);
  assert.doesNotMatch(bytes,/<f>/);
  assert.deepEqual(csvRows('A;B\n"не закрыта;1'),[]);
  assert.deepEqual(csvRows('A,B\n"a,b","c""d"')[1],["a,b",'c"d']);
});
test("public Wikipedia search falls back on the same host",async t=>{
  t.mock.method(globalThis,"fetch",async url=>{
    assert.equal(url.origin,"https://ru.wikipedia.org");
    return url.pathname==="/w/api.php"?new Response(null,{status:503}):
      Response.json({pages:[{id:7,title:"Корм",excerpt:"<b>Овёс</b>"}]});
  });
  assert.deepEqual(await searchWikipedia("Корм","ru"),[{title:"Корм",summary:"Овёс",url:"https://ru.wikipedia.org/?curid=7"}]);
});
test("exact public topic can use article introduction when both APIs fail",async t=>{
  t.mock.method(globalThis,"fetch",async url=>String(url).includes("/wiki/")?new Response('<div class="mw-parser-output"><p><b>Пчеловодство</b> — отрасль сельского хозяйства, разведение пчёл.</p></div>',{headers:{"content-type":"text/html"}}):new Response(null,{status:503}));
  assert.match((await searchWikipedia("пчеловодство","ru"))[0].summary,/разведение пчёл/);
});

test("DEX rate limits pause alternate endpoints and both projects",async t=>{
  const {marketReply}=await import("../src/market.js?rate-test");
  let dex=0;
  t.mock.method(globalThis,"fetch",async url=>{
    if(new URL(url).hostname==="api.dexscreener.com")dex++;
    return new Response(null,{status:429,headers:{"retry-after":"600"}});
  });
  const result=await marketReply("Наши токены",{});
  assert.match(result,/ограничил запросы/);
  assert.doesNotMatch(result,/HTTP 429/);
  const first=dex;
  assert.ok(first>0&&first<=2);
  await marketReply("Наши токены",{});
  assert.equal(dex,first);
});
test("50 simultaneous requests share one successful market read per mint",async t=>{
  const {marketReply}=await import("../src/market.js?burst");
  let reads=0;
  t.mock.method(globalThis,"fetch",async raw=>{
    reads++;
    await new Promise(resolve=>setTimeout(resolve,10));
    const pool={attributes:{address:"5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ",reserve_in_usd:"55"},
      relationships:{base_token:{data:{id:"solana_"+(String(raw).includes("/tokens/")?"9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump":"8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump")}}}};
    return Response.json({data:String(raw).includes("/tokens/")?[pool]:pool});
  });
  const cards=await Promise.all(Array.from({length:50},()=>marketReply("Наши токены",{})));
  assert.equal(reads,2);
  assert.equal(new Set(cards).size,1);
  assert.equal(cards[0].split("Ликвидность пула: 55").length,3);
});
test("backup book catalogue permits only volume IDs",async t=>{
  const {alternateCatalogue}=await import("../src/research.js");
  t.mock.method(globalThis,"fetch",async()=>Response.json({items:[
    {id:"test123",volumeInfo:{title:"Test"}},
    {id:"https://bad.example",volumeInfo:{title:"bad"}}]}));
  const result=await alternateCatalogue("solar",true);
  assert.match(result,/books.google.com\/books\?id=test123/);
  assert.doesNotMatch(result,/bad/);
});
test("catalogue redirects stay on origin and logs omit queries",async t=>{
  const {papers}=await import("../src/research.js?redirect");
  const log=t.mock.method(console,"warn",()=>{});
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    requests.push(url.hostname);
    assert.equal(options.redirect,"manual");
    return Response.redirect(requests.length===1?"https://api.crossref.org/new":"https://other.invalid/private");
  });
  await assert.rejects(papers("private"));
  assert.deepEqual(requests,["api.crossref.org","api.crossref.org"]);
  assert.deepEqual(log.mock.calls[0].arguments,["catalogue_http",{provider:"api.crossref.org",status:302}]);
});
test("catalogue pauses after 429 and keeps other hosts independent",async t=>{
  const {papers,alternateCatalogue}=await import("../src/research.js?retry");
  const calls=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:429}));
  await assert.rejects(papers("x"));
  await assert.rejects(papers("y"));
  await alternateCatalogue("solar",false);
  assert.equal(calls.mock.callCount(),2);
});

test("Solana verifies pool, mint, vault ownership and shared slot before showing reserves",async t=>{
  const {reserveCards,reserveText}=await import("../src/solana-reserves.js?valid");
  const mint="9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump";
  const sol="So11111111111111111111111111111111111111112";
  const address="4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii";
  const bytes=Buffer.alloc(253);
  bytes.set([241,154,109,4,17,177,109,188]);
  function put(offset,s){
    let n=0n;
    for(const c of s)n=58n*n+BigInt("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(c));
    bytes.set(Buffer.from(n.toString(16).padStart(64,"0"),"hex"),offset);
  }
  put(43,mint);put(75,sol);put(139,mint);put(171,sol);
  const a={owner:"pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",executable:false,data:[bytes.toString("base64"),"base64"]};
  function vault(mint,amount,decimals){
    return {executable:false,owner:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",data:{parsed:{type:"account",info:{mint,owner:address,state:"initialized",tokenAmount:{amount,decimals}}}}};
  }
  const v=vault(mint,"4000000",6);
  let count=0;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    count++;
    const req=JSON.parse(opts.body);
    assert.equal(url,"https://api.mainnet-beta.solana.com");
    assert.equal(req.method,"getMultipleAccounts");
    const value=[a,null,a];
    if(req.params[1].encoding==="jsonParsed"){
      assert.equal(req.params[1].minContextSlot,100);
      assert.deepEqual(req.params[0].slice(3),[mint,sol]);
      value.push(v,vault(sol,"2000000000",9));
    }
    return Response.json({id:1,result:{context:{slot:100},value}});
  });
  const rows=await reserveCards();
  assert.equal(rows.length,1);
  assert.equal(rows[0].address,address);
  assert.match(reserveText(rows[0],{name:"CicadaFarm"}),/0,5 SOL за токен/);
  await reserveCards();
  assert.equal(count,2);
  v.data.parsed.info.owner=mint;
  assert.deepEqual(await (await import("../src/solana-reserves.js?wrong")).reserveCards(),[]);
  assert.equal(count,4);
});
test("Solana RPC 429 pauses reads and never creates empty prices",async t=>{
  const {reserveCards}=await import("../src/solana-reserves.js?limit");
  const mock=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:429}));
  assert.deepEqual(await reserveCards(),[]);
  assert.deepEqual(await reserveCards(),[]);
  assert.equal(mock.mock.callCount(),1);
});

test("project batch validates network, pool and mint before using a fallback",async t=>{
  const {marketReply}=await import("../src/market.js?batch13");
  const a="5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
  const b="4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii";
  const mint="8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump";
  let hits=0;
  t.mock.method(globalThis,"fetch",async raw=>{
    if(!String(raw).includes("/pools/multi/"))return new Response(null,{status:503});
    hits++;
    const row=(address,n,network="solana")=>({id:network+"_"+address,attributes:{address,reserve_in_usd:n},
      relationships:{base_token:{data:{id:"solana_"+mint}}}});
    return Response.json({data:[row(a,999,"eth"),row(a,123),row(b,888)]});
  });
  const result=await marketReply("Наши токены",{});
  assert.equal(hits,1);
  assert.match(result,/Ликвидность пула: 123/);
  assert.doesNotMatch(result,/Ликвидность пула: (?:999|888)/);
  assert.match(result,/CicadaFarm · Solana\nДанные пула сейчас недоступны/);
});
test("archived pool expires, rejects future time, foreign mint and wrong pool",async()=>{
  const {sampleCard}=await import("../src/market.js");
  const pool="5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ";
  const token={mint:"A",name:"Test",pool};
  const row={mint:"A",address:pool,fetchedAt:123,price:1,reserve:2,volume:null,source:"Test"};
  assert.match(sampleCard([row],token,124),/архивный снимок.*\n.*\n.*UTC/);
  for(const time of [122,86400123])assert.equal(sampleCard([row],token,time),null);
  for(const patch of [{mint:"B"},{address:"1".repeat(32)},{price:0}])
    assert.equal(sampleCard([{...row,...patch}],token,124),null);
});
