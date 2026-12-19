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
