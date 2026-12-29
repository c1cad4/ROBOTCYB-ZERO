import {createHash} from "node:crypto";
import {writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

const worker="robotcyb-guard-staging";
const fingerprint="bc90ae4210f9e608547d9794b84f31ffba05a584f4b03303129807cb4e18aadb";
const vars={GUARD_MODE:"observe",GUARD_TRANSPORT:"poll",GUARD_USERNAME:"robotcyb_guard_bot"};
const secrets=["GUARD_TOKEN","GUARD_CHATS","GUARD_TRUSTED_IDS"];

export function guardConfig(database){
  if(typeof database!=="string"||!/^[a-f0-9-]{36}$/.test(database)||
    createHash("sha256").update(database).digest("hex")!==fingerprint)throw Error("Unverified GUARD database");
  return {
    name:worker,main:"guard/observe.js",compatibility_date:"2026-01-10",keep_vars:true,
    vars,d1_databases:[{binding:"GUARD_DB",database_name:worker,database_id:database}]
  };
}

// The API returns binding metadata. Never log the response or put it in an artifact.
export function verifiedBindings(bindings,database){
  if(!Array.isArray(bindings)||bindings.length!==1+secrets.length+Object.keys(vars).length)return false;
  const byName=name=>bindings.find(b=>b?.name===name);
  const db=byName("GUARD_DB");
  return !!database&&db?.type==="d1"&&(db.id??db.database_id)===database&&
    secrets.every(name=>byName(name)?.type==="secret_text")&&
    Object.entries(vars).every(([name,value])=>byName(name)?.type==="plain_text"&&byName(name).text===value);
}

async function stage(){
  const {GUARD_D1_ID:db,CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account}=process.env;
  const cfg=guardConfig(db);
  if(process.argv[2]==="config"){
    writeFileSync("wrangler.guard-stage.json",JSON.stringify(cfg),{flag:"wx",mode:0o600});
    return;
  }
  const version=process.argv[3];
  if(process.argv[2]!=="verify"||!token||!/^[a-f0-9]{32}$/.test(account)||!/^[a-f0-9-]{36}$/.test(version))
    throw Error("Invalid version input");
  const url="https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/"+worker+"/versions/"+version;
  const res=await fetch(url,{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(15000)});
  const {result,success}=res.ok?await res.json():{};
  if(!success||result?.id!==version||!verifiedBindings(result.resources?.bindings,db))
    throw Error("GUARD binding verification failed");
  console.log("Verified inactive observer version:",version);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  stage().catch(()=>{console.error("GUARD staging verification failed. Do not activate.");process.exitCode=1});
