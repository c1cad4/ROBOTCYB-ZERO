import {discoverPilotTarget} from '../src/bob-pilot-discovery.mjs';
import {runNewsPilot} from './news-pilot-once.mjs';

async function main(){
  const env = process.env;
  const account = env.PILOT_CF_ACCOUNT, id = env.PILOT_STAGING_D1_ID;
  if(!/^[a-f0-9]{32}$/i.test(account ?? '') ||
     !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? '') ||
     !env.PILOT_D1_API_TOKEN || !/^[0-9]+:[a-z0-9_-]+$/i.test(env.PILOT_TELEGRAM_BOT_TOKEN ?? '')) {
    return 'stopped: missing isolated secrets';
  }
  async function req(url,init,key){
    try{
      const response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(8000)});
      const j=await response.json();
      return response.ok && j[key]===true ? j.result : null;
    } catch { return null; }
  }
  const database = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + id;
  const cf = {Authorization:'Bearer '+env.PILOT_D1_API_TOKEN, 'Content-Type':'application/json'};
  const descriptor = await req(database,{headers:cf},'success');
  if(descriptor?.uuid !== id || descriptor.name !== 'robotcyb-zero-staging') return 'stopped: staging database identity not verified';
  const schema=await req(database+'/query',{method:'POST',headers:cf,body:JSON.stringify({
    sql:"SELECT name FROM sqlite_master WHERE type='table' AND name='social_news_attempts'"
  })},'success');
  if(!schema?.[0]?.results?.some(x=>x.name==='social_news_attempts'))return 'stopped: staging receipt table not verified';
  const api=(method,payload)=>req('https://api.telegram.org/bot'+env.PILOT_TELEGRAM_BOT_TOKEN+'/'+method,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)},'ok');
  const plan=await discoverPilotTarget(api);
  if(!plan) return 'stopped: no verified BOB owner marker in the designated private group';
  const pinned={...plan,repo:'openai/openai-agents-python',tag:'v0.28.0',releaseId:488212157};
  const isolated={...env,PILOT_APPROVED_PLAN:JSON.stringify(pinned)};
  const first=await runNewsPilot({env:isolated,mode:'--send-once'});
  if(first.state!=='confirmed') return first.state==='not_repeated'
    ? 'stopped: already attempted; no repeat' : 'stopped: send outcome '+first.state+'; reconcile before retry';
  const repeat=await runNewsPilot({env:isolated,mode:'--send-once'});
  if(repeat.state!=='not_repeated'||repeat.prior!=='confirmed'||repeat.messageId!==first.messageId)
    return 'stopped: one send confirmed, but repeat verification did not match; do not retry';
  return 'READY: one confirmed Telegram post; identical invocation sent nothing.';
}
try{
  const result=await main(); console.log(result); if(!result.startsWith('READY:'))process.exitCode=2;
}catch{console.error('stopped: discovery safely failed');process.exitCode=2;}
