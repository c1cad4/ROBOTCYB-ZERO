import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../scripts/bob-pilot-workerd.mjs';
function req(path,method,key){return new Request('http://127.0.0.1:8799'+path,{method,headers:key?{'X-BOB-Pilot-Key':key}:{}});}
test('local BOB entry rejects unauthorized and unexpected methods without touching D1',async()=>{
  const env={LOCAL_PILOT_KEY:'test-key',get DB(){throw Error('must not inspect DB');}};
  for(const [path,method,key] of [['/run','POST'],['/run','GET','test-key'],['/other','POST','test-key']])
    assert.equal((await worker.fetch(req(path,method,key),env)).status,404);
});
test('staging schema probe does not need Telegram token and missing schema stops before send',async()=>{
  const env={LOCAL_PILOT_KEY:'test-key',DB:{prepare:()=>({first:async()=>({name:'social_news_attempts'})})}};
  assert.equal(await (await worker.fetch(req('/health','GET','test-key'),env)).text(),'staging schema verified');
  env.DB.prepare=()=>({first:async()=>null});
  assert.equal(await (await worker.fetch(req('/run','POST','test-key'),env)).text(),'stopped before send: staging table missing');
});
