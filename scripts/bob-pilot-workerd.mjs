import {discoverPilotTarget} from '../src/bob-pilot-discovery.mjs';
import {publishPinnedPilotNews} from '../src/news-pilot.mjs';

const stage = 'robotcyb-zero-staging';
const safe = (text,status=200)=>new Response(text,{status,headers:{'Cache-Control':'no-store'}});
export default {
  async fetch(req,env){
    const path=new URL(req.url).pathname;
    if(!env.LOCAL_PILOT_KEY || req.headers.get('X-BOB-Pilot-Key')!==env.LOCAL_PILOT_KEY) return safe('not found',404);
    if((path!=='/health'||req.method!=='GET')&&(path!=='/run'||req.method!=='POST'))return safe('not found',404);
    let status='staging schema';
    try{
      const table=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='social_news_attempts'").first();
      if(table?.name!=='social_news_attempts')return safe('stopped before send: staging table missing',502);
      if(path==='/health')return safe('staging schema verified');
      if(!/^[0-9]+:[a-z0-9_-]+$/i.test(env.BOB_PILOT_TOKEN??''))return safe('stopped before send: missing BOB credential',502);
      const api=async(method,body)=>{
        const result=await fetch('https://api.telegram.org/bot'+env.BOB_PILOT_TOKEN+'/'+method,{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
          redirect:'error',signal:AbortSignal.timeout(8000)
        });
        const payload=await result.json();
        if(!result.ok||payload.ok!==true)throw Error('Telegram request failed');
        return payload.result;
      };
      status='confirm owner and private destination';
      const target=await discoverPilotTarget(api);
      const plan={...target,repo:'openai/openai-agents-python',tag:'v0.28.0',releaseId:488212157};
      status='send or reconcile';
      const first=await publishPinnedPilotNews({db:env.DB,api,runtime:stage,plan});
      if(first.state!=='confirmed'){
        if(first.state==='not_repeated')return safe('already attempted: '+(first.prior??'reserved')+'; no repeat',409);
        return safe('stopped: '+first.state+'; reconcile before retry',502);
      }
      status='verify the duplicate guard';
      const again=await publishPinnedPilotNews({db:env.DB,api,runtime:stage,plan});
      if(again.state!=='not_repeated'||again.prior!=='confirmed'||again.messageId!==first.messageId)
        return safe('one send confirmed, repeat verification did not match; do not retry',502);
      return safe('READY: one confirmed Telegram post; identical invocation sent nothing.');
    }catch{
      return safe('stopped at '+status+'; no automatic retry',502);
    }
  }
};
