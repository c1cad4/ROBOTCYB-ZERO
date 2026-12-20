import {test} from "node:test";
import assert from "node:assert/strict";
import {chooseRoleReport, isolatedCouncilSummary} from "../src/council-roles.js";

const g1={q:"Как проверить спрос на доставку тестовых наборов до расширения? Тест G1."};
const wrong="Эксперимент: продажи через интернет-магазин. Если заказов больше 500 яиц в неделю, можно расширяться.";
test("G1: BOB rejects a second demand opinion and uses a distinct operating metric on one retry",async()=>{
  const results=[wrong,'{"axis":"delivery"}'];
  const inputs=[];
  const report=await chooseRoleReport("robotcyb_bob_bot",g1,async input=>{inputs.push(input);return results.shift();});
  assert.equal(inputs.length,2);
  assert.match(report,/доставк/iu);
  assert.doesNotMatch(report,/500|интернет-магазин/iu);
});

test("G1: two delivered replies do not imply two qualified reports",()=>{
  const text=isolatedCouncilSummary({names:["robotcyb_scout_bot","robotcyb_bob_bot"],answers:[wrong,wrong]});
  assert.match(text,/Доставлено: 2 из 2/);
  assert.match(text,/Роли: 0 из 2/);
  assert.match(text,/Не хватает подтверждённых данных/);
  assert.match(text,/Следующий шаг/);
  assert.doesNotMatch(text,/500|расширяться/);
});

test("BOB accepts only the contract and never surfaces a model-supplied number or arbitrary prose",async()=>{
  for(const payload of ['{"axis":"repeat"}','{"axis":"delivery","threshold":500}','{"axis":"__proto__"}','{"axis":"delivery"} лишний текст',null]){
    let calls=0;
    const report=await chooseRoleReport("robotcyb_bob_bot",g1,async()=>{calls++;return payload;});
    assert.match(report,/Нет пригодной метрики/);
    assert.equal(calls,payload?2:1);
  }
  let calls=0;
  const report=await chooseRoleReport("robotcyb_bob_bot",g1,async()=>{calls++;throw Error("provider unavailable");});
  assert.equal(calls,1);
  assert.match(report,/Нет пригодной метрики/);
});
test("partial role results say what is missing and still give a concrete next step",async()=>{
  const text=await chooseRoleReport("robotcyb_scout_bot",g1,async()=>'{"axis":"repeat"}');
  const decision=isolatedCouncilSummary({names:["robotcyb_scout_bot","robotcyb_bob_bot"],answers:["SCOUT · "+text,null]});
  assert.match(decision,/Доставлено: 1 из 2. Роли: 1 из 2/);
  assert.match(decision,/BOB: ответ не получен/);
  assert.match(decision,/Порог решения/);
  assert.match(decision,/Следующий шаг: получить недостающую метрику/);
});

test("live G2 regression: farm demand and cost checks do not depend on AI JSON or availability",async()=>{
  let modelCalls=0;
  const offline=async()=>{modelCalls++;throw Error("provider unavailable");};
  const task={q:"Как проверить спрос на яйца перед увеличением стада до 200 несушек? Два эксперимента на 14 дней."};
  const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
  const s=await chooseRoleReport(names[0],task,offline);
  const b=await chooseRoleReport(names[1],task,offline);
  assert.match(s,/подтверждённ.*десятк/iu);
  assert.match(b,/рублей на десяток/iu);
  assert.equal(modelCalls,0);
  const text=isolatedCouncilSummary({names,answers:["SCOUT · "+s,"BOB · "+b]});
  assert.match(text,/Роли: 2 из 2/);
  assert.match(text,/Численный порог пока не установлен/);
  assert.doesNotMatch(text,/500|30%/);
});

test("QR1 and unrelated quality checks retain different measurable roles offline", async()=>{
  const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
  const questions=[
    "Как проверить, что QR-наклейки читаются после термопечати? SCOUT: как замерить долю успешных сканирований с разных телефонов. BOB: как замерить брак и расход этикеток на один годный отпечаток.",
    "Как проверить импорт таблиц? Сравнить успешные попытки и частоту сбоев на разных устройствах.",
  ];
  for(const question of questions){
    const fail=async()=>{throw Error("provider unavailable");};
    const s=await chooseRoleReport(names[0],{q:question},fail);
    const b=await chooseRoleReport(names[1],{q:question},fail);
    assert.match(s,/успешн.*попыток|доля успешных/iu);
    assert.match(b,/дефект|брак|потер/iu);
    assert.notEqual(s,b);
    const result=isolatedCouncilSummary({question,names,answers:["SCOUT · "+s,"BOB · "+b]});
    assert.match(result,/Роли: 2 из 2/);
    assert.doesNotMatch(result,/расширени|плановым|несуш/iu);
  }
  const question="Как оценить время ответа приложения и расход памяти на одном устройстве?";
  const s=await chooseRoleReport(names[0],{q:question});
  const b=await chooseRoleReport(names[1],{q:question});
  assert.match(s,/время.*секунд|секунд.*время/iu);
  assert.match(b,/ресурс|памят/iu);
});

test("non-farm timeout summary never makes a recommendation about farm expansion",()=>{
  const result=isolatedCouncilSummary({question:"Как проверить наклейки?",names:["robotcyb_scout_bot","robotcyb_bob_bot"],answers:[null,null]});
  assert.match(result,/Доставлено: 0 из 2. Роли: 0 из 2/);
  assert.match(result,/Следующий шаг/);
  assert.doesNotMatch(result,/расширени|объём с плановым|себестоимость/iu);
});

test("an unsupported question does not become a useful report just because the model responded",async()=>{
  const question="Какой вывод сделать без каких-либо измерений?";
  const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
  const s=await chooseRoleReport(names[0],{q:question},async()=> '{"axis":"none"}');
  const b=await chooseRoleReport(names[1],{q:question},async()=> '{"axis":"waste","result":"9 из 10"}');
  const result=isolatedCouncilSummary({question,names,answers:["SCOUT · "+s,"BOB · "+b]});
  assert.match(result,/Роли: 0 из 2/);
  assert.doesNotMatch(result,/9 из 10|расширени/iu);
});

test("live R1 regression: CPU and memory are distinct measurements; requested milliseconds are preserved",async()=>{
  const question="Как сравнить скорость загрузки двух версий сайта? SCOUT: как замерить задержку загрузки в миллисекундах. BOB: как замерить расход CPU и памяти при одинаковой нагрузке. Не выдумывай результаты или порог решения. Тест R1.";
  const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
  const s=await chooseRoleReport(names[0],{q:question});
  const b=await chooseRoleReport(names[1],{q:question});
  assert.match(s,/медианное время в миллисекундах/iu);
  assert.match(b,/CPU.*%.*пиковое.*RAM.*МиБ/iu);
  const summary=isolatedCouncilSummary({names,question,answers:["SCOUT · "+s,"BOB · "+b]});
  assert.match(summary,/Доставлено: 2 из 2\. Роли: 2 из 2/);
  assert.match(summary,/Не хватает подтверждённых данных/);
  assert.doesNotMatch(summary,/ферм|расширени|плановым/iu);
});

test("resource measures recognize Russian and English without turning device mentions into evidence",async()=>{
  const name="robotcyb_bob_bot";
  const cases=[
    ["Сравни нагрузку на процессор при одинаковом объёме работы.", /CPU.*%/iu, /RAM/iu],
    ["Как замерить пиковую RAM?", /пиковое.*RAM.*МиБ/iu, /CPU/iu],
    ["Compare CPU load and peak memory usage.", /CPU.*%.*RAM.*МиБ/iu, /рубл/iu],
    ["Как измерить CPU / RAM в одинаковых условиях?", /CPU.*%.*RAM.*МиБ/iu, /рубл/iu],
    ["Как измерить потребление энергии за цикл?", /расход выбранного ресурса/iu, /CPU|RAM/iu],
    ["CPU и память уже известны. Что думаешь?", /Нет пригодной метрики/iu, /Метрики?:/iu],
  ];
  for(const [q,yes,no] of cases){
    const text=await chooseRoleReport(name,{q});
    assert.match(text,yes,q);
    assert.doesNotMatch(text,no,q);
  }
  assert.match(await chooseRoleReport("robotcyb_scout_bot",{q:"Measure response time in ms."}),/миллисекундах/u);
  assert.match(await chooseRoleReport("robotcyb_scout_bot",{q:"Измерить время ответа в секундах."}),/в секундах/u);
});
for(const question of ["Как проверить антиспам GUARD?","Как проверить распознавание чеков?","Как проверить доставку новостей?"]){
 test("Offline council requires two matching protocols: "+question,async()=>{
  const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
  const answers=await Promise.all(names.map(async(name,i)=>(i?"BOB":"SCOUT")+" · "+await chooseRoleReport(name,{q:question})));
  assert.match(isolatedCouncilSummary({names,answers,question}),/Роли: 2 из 2/);
  assert.match(isolatedCouncilSummary({names,answers,question:"Другое"}),/Роли: 0 из 2/);
 });
}

test("weekly egg totals distinguish zero from missing without using AI",async()=>{
 const names=["robotcyb_scout_bot","robotcyb_bob_bot"];
 const question="Учёт яиц за 7 дней: 15, 14, 0, пропуск, 16, 15, 17.";
 let modelCalls=0;
 const model=()=>{modelCalls++;return null;};
 const answers=await Promise.all(names.map(async (n,i)=>["SCOUT","BOB"][i]+" · "+await chooseRoleReport(n,{q:question},model)));
 assert.equal(modelCalls,0);
 assert.match(answers[0],/Дни с нулём: 3. Дни без данных: 4./u);
 assert.match(isolatedCouncilSummary({question,names,answers}),/Итог: 77 яиц за 6 из 7 дней/u);
 answers[1]=answers[1].replace("77","78");
 assert.match(isolatedCouncilSummary({question,names,answers}),/Роли: 1 из 2.*Итог не подтверждён/su);
 const empty="Учет яиц за 7 дней: —, пропуск, —, пропуск, —, —, —.";
 assert.match(await chooseRoleReport(names[1],{q:empty}),/Итог неизвестен/u);
 const zero="Учёт яиц за 7 дней: 0, 0, 0, 0, 0, 0, 0.";
 assert.match(await chooseRoleReport(names[1],{q:zero}),/0 яиц за 7 из 7 дней/u);
 assert.match(await chooseRoleReport(names[1],{q:"Учёт яиц за 7 дней: 15, -1, 0, пропуск, 16, 15, 17."},model),/Нет пригодной метрики/u);
 assert.equal(modelCalls,0);
});
