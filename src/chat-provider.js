import { bounded } from "./deadline.js";

// Only transient provider faults open a short, isolate-local circuit.
const failures=new WeakMap();
const primary="@cf/meta/llama-3.1-8b-instruct-fast";
export const modelText=result=>[result?.response,result?.choices?.[0]?.message?.content,result?.answer].find(x=>typeof x==="string"&&x.trim())??"";
// Closed probes count each provider attempt individually. They must not
// silently retry the backup twice through the normal conversation adapter.
export async function chatProbe(ai,input,retry=false){
  return retry?chatFallback(ai,input):bounded(ai.run(primary,input),8000);
}
export async function chatCompletion(ai,input){
  const state=failures.get(ai)??{errors:0,resume:0};
  failures.set(ai,state);
  if(Date.now()>=state.resume){
    try{
      const result=await bounded(ai.run(primary,input),8000);
      if(modelText(result)){
        state.errors=0;state.resume=0;return {...result,response:modelText(result)};
      }
    }catch(error){
      const status=Number(error?.status??error?.statusCode);
      if(status>=400&&status<500&&status!==408)throw error;
      if(status>=500&&status<600&&++state.errors>=3){
        state.resume=Date.now()+30000;state.errors=0;
        console.warn("chat_primary_pause_30s");
      }
    }
  }
  return chatFallback(ai,input);
}

// The same already-configured backup is also available for one independent
// quality retry; no new model, credential or inference provider.
export async function chatFallback(ai,input){
  console.info("chat_fallback");
  const result=await bounded(ai.run("@cf/meta/llama-3.2-3b-instruct",input),8000);
  return {...result,response:modelText(result)};
}

