import test from 'node:test';
import assert from 'node:assert/strict';
import {runNewsPilot} from '../scripts/news-pilot-once.mjs';
const plan={botId:12,botUsername:'isolated_test_bot'};
const env={PILOT_CF_ACCOUNT:'1'.repeat(32),PILOT_STAGING_D1_ID:'11111111-2222-4333-8444-555555555555',
  PILOT_D1_API_TOKEN:'dummy-token',PILOT_TELEGRAM_BOT_TOKEN:'12:test_token',PILOT_APPROVED_PLAN:JSON.stringify(plan)};
function fake(opts={}){
  const paths=[];
  return {paths,fetch:async u=>{
    const url=new URL(u), name=url.pathname.split('/').at(-1);paths.push(name);
    if(url.hostname==='api.cloudflare.com'&&name===env.PILOT_STAGING_D1_ID){
      return Response.json({success:true,result:{uuid:env.PILOT_STAGING_D1_ID,name:opts.db??'robotcyb-zero-staging'}});
    }
    if(url.hostname==='api.telegram.org'&&name==='getMe')return Response.json({ok:true,result:{id:opts.botId??12,username:plan.botUsername,is_bot:true}});
    if(url.hostname==='api.telegram.org'&&name==='getWebhookInfo')return Response.json({ok:true,result:{url:opts.webhook??''}});
    throw Error('Unexpected mocked route');
  }};
}
test('preflight performs no message or database write call',async()=>{
  const f=fake(); assert.deepEqual(await runNewsPilot({env,mode:'--preflight',net:f.fetch}),{state:'staging_and_bot_verified'});
  assert.deepEqual(f.paths,[env.PILOT_STAGING_D1_ID,'getMe','getWebhookInfo']);
});
for(const [name,opts] of [['production database',{db:'robotcyb-zero'}],['live webhook',{webhook:'https://example.invalid'}],['wrong token',{botId:17}]]){
  test(name+' refused before any query or Telegram send',async()=>{
    const f=fake(opts); await assert.rejects(runNewsPilot({env,mode:'--send-once',net:f.fetch}));
    assert.ok(!f.paths.includes('query')); assert.ok(!f.paths.includes('sendMessage'));
  });
}
test('the working RobotCYB identity is rejected before network',async()=>{
  const f=fake();const options={...env,PILOT_APPROVED_PLAN:JSON.stringify({...plan,botUsername:'RobotCyb_Bot'})};
  await assert.rejects(runNewsPilot({env:options,mode:'--send-once',net:f.fetch}));
  assert.deepEqual(f.paths,[]);
});
