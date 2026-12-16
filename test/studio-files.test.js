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
