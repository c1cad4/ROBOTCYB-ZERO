import {pathToFileURL} from 'node:url';
import {publishPinnedPilotNews} from '../src/news-pilot.mjs';

const stage = 'robotcyb-zero-staging';
const excluded = new Set(['robotcyb_bot','robotcybbot','robotcyb_scout_bot']);

export async function runNewsPilot({env, mode, net = fetch}) {
  if(!['--preflight','--send-once'].includes(mode)) throw Error('Specify --preflight or --send-once');
  const account = env.PILOT_CF_ACCOUNT, id = env.PILOT_STAGING_D1_ID;
  if(!/^[a-f0-9]{32}$/i.test(account ?? '') ||
     !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? '') ||
     !env.PILOT_D1_API_TOKEN || !/^[0-9]+:[a-z0-9_-]+$/i.test(env.PILOT_TELEGRAM_BOT_TOKEN ?? '')) {
    throw Error('Missing isolated staging configuration');
  }
  let plan;
  try { plan = JSON.parse(env.PILOT_APPROVED_PLAN ?? ''); } catch { throw Error('Missing approved immutable test plan'); }
  if(typeof plan?.botUsername !== 'string' || excluded.has(plan.botUsername.toLowerCase())) {
    throw Error('Require an independent test bot');
  }
  const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + id;
  const tg = 'https://api.telegram.org/bot' + env.PILOT_TELEGRAM_BOT_TOKEN + '/';
  async function req(url,init,error,ok){
    try {
      const r=await net(url,{...init,redirect:'error',signal:AbortSignal.timeout(8000)});
      const j=await r.json();
      if(r.ok && j[ok] === true) return j.result;
    } catch { /* Do not expose request URLs, headers or returned errors (can contain secrets). */ }
    throw Error(error);
  }
  const cf = {Authorization:'Bearer '+env.PILOT_D1_API_TOKEN, 'Content-Type':'application/json'};
  const descriptor = await req(endpoint,{headers:cf},'Cannot verify staging database','success');
  if(descriptor?.uuid !== id || descriptor.name !== stage) throw Error('Staging database identity mismatch');
  const api=(method,payload)=>req(tg+method,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)},'Telegram call failed','ok');
  const [me, webhook] = await Promise.all([api('getMe',{}),api('getWebhookInfo',{})]);
  if(me?.username?.toLowerCase() !== plan.botUsername.toLowerCase() || me.id !== plan.botId ||
     me.is_bot !== true || webhook?.url !== '') throw Error('Test bot identity or webhook mismatch');
  if(mode === '--preflight') return {state:'staging_and_bot_verified'};
  const db={prepare:sql=>({bind:(...params)=>{
    const call=async()=>{
      const rows=await req(endpoint+'/query',{method:'POST',headers:cf,body:JSON.stringify({sql,params})},'Staging D1 query failed','success');
      const result=rows?.[0];
      if(!result?.success || !Array.isArray(result.results) || !Number.isInteger(result.meta?.changes)) throw Error('Invalid staging D1 reply');
      return result;
    };
    return {first:async()=>(await call()).results[0]??null,run:call};
  }})};
  return publishPinnedPilotNews({db,api,runtime:stage,plan,fetchRelease:net});
}
if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href){
  try{
    const outcome=await runNewsPilot({env:process.env,mode:process.argv[2]});
    console.log(JSON.stringify(outcome));
    if(!['confirmed','not_repeated','staging_and_bot_verified'].includes(outcome.state))process.exitCode=2;
  }catch{console.error('Pilot stopped: check staging configuration and reconcile any prior attempt before retrying.');process.exitCode=2;}
}
