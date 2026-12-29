// The pilot deployment has no interactive ingress, even if a setting drifts.
// Delegate to the same single polling consumer and the existing retention job.
import guard from "./worker.js";
export default {
  fetch(){return new Response(null,{status:404})},
  scheduled(event,env,ctx){
    if(env.GUARD_MODE!=="observe"||env.GUARD_TRANSPORT!=="poll"||
       env.GUARD_USERNAME!=="robotcyb_guard_bot"||env.DB||env.MARKET_DB||env.AGENT_ROOM_DB||
       !env.GUARD_DB||!env.GUARD_TOKEN||!/^-[1-9]\d*$/.test(env.GUARD_CHATS))
      throw Error("Invalid observer configuration");
    return guard.scheduled(event,env,ctx);
  }
};
