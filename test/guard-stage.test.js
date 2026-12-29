import test from "node:test";
import assert from "node:assert/strict";
import observer from "../guard/observe.js";
import {guardConfig,verifiedBindings} from "../scripts/guard-stage.mjs";

test("guard stage refuses unpinned IDs and interpolation",()=>{
  for(const db of [null,undefined,"","c".repeat(36),"aaaaaaa0-aaaa-aaaa-aaaa-aaaaaaaaaaaa",'x"\nname="other"'])
    assert.throws(()=>guardConfig(db),/Unverified/);
});
test("inactive observer requires exactly the isolated D1, existing secrets and fixed settings",()=>{
  const meta=[
    {name:"GUARD_DB",type:"d1",id:"test"},
    ...["GUARD_TOKEN","GUARD_CHATS","GUARD_TRUSTED_IDS"].map(name=>({type:"secret_text",name})),
    ...Object.entries({GUARD_MODE:"observe",GUARD_TRANSPORT:"poll",GUARD_USERNAME:"robotcyb_guard_bot"})
      .map(([name,text])=>({name,text,type:"plain_text"}))
  ];
  assert.equal(verifiedBindings(meta,"test"),true);
  assert.equal(verifiedBindings(meta,"other"),false);
  assert.equal(verifiedBindings([...meta,{type:"d1",name:"DB"}],"test"),false);
  for(const b of meta){
    assert.equal(verifiedBindings(meta.filter(x=>x!==b),"test"),false);
    assert.equal(verifiedBindings(meta.map(x=>x===b?{...x,type:"unexpected"}:x),"test"),false);
  }
  assert.equal(verifiedBindings(meta.map(b=>b.name==="GUARD_MODE"?{...b,text:"challenge"}:b),"test"),false);
});
test("GUARD observer rejects inbound updates and configuration drift before starting a job",async()=>{
  const env={GUARD_DB:{},GUARD_MODE:"observe",GUARD_TRANSPORT:"poll",GUARD_USERNAME:"robotcyb_guard_bot",
    GUARD_TOKEN:"50:test",GUARD_CHATS:"-1"};
  const event={cron:"* * * * *",scheduledTime:1000};
  const ctx={waitUntil(){assert.fail("unexpected job")}};
  for(const diff of [{DB:{}},{AGENT_ROOM_DB:{}},{MARKET_DB:{}},{GUARD_CHATS:"-1,-2"},
    {GUARD_MODE:"challenge"},{GUARD_TRANSPORT:"webhook"},{GUARD_USERNAME:"other_bot"},{GUARD_TOKEN:""}]){
    const cfg={...env,...diff};
    assert.throws(()=>observer.scheduled(event,cfg,ctx),/Invalid observer/);
    assert.equal((await observer.fetch(new Request("https://test.invalid/guard",{method:"POST"}),cfg)).status,404);
  }
});
