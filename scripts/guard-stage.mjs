import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

const worker="robotcyb-guard-staging";
const fingerprint="bc90ae4210f9e608547d9794b84f31ffba05a584f4b03303129807cb4e18aadb";
const vars={GUARD_MODE:"observe",GUARD_TRANSPORT:"poll",GUARD_USERNAME:"robotcyb_guard_bot"};
const secrets=["GUARD_TOKEN","GUARD_CHATS","GUARD_TRUSTED_IDS"];

export function guardConfig(database){
  if(typeof database!=="string"||!/^[a-f0-9-]{36}$/.test(database)||
    createHash("sha256").update(database).digest("hex")!==fingerprint)throw Error("Unverified GUARD database");
  return {
    main_module:"observe.js",compatibility_date:"2026-01-10",
    keep_bindings:["secret_text"],
    bindings:[{type:"d1",name:"GUARD_DB",id:database},
      ...Object.entries(vars).map(([name,text])=>({type:"plain_text",name,text}))]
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

// A fixed list of local ES modules. Never include runtime configuration files.
export function observerForm(metadata){
  const form=new FormData();
  form.set("metadata",JSON.stringify(metadata));
  for(const file of ["observe.js","worker.js","room-role.js","policy.js","rich-message.js","cases.js","notices.js"]){
    const bytes=readFileSync(new URL("../guard/"+file,import.meta.url));
    form.set(file,new Blob([bytes],{type:"application/javascript+module"}),file);
  }
  return form;
}

export async function stage(env,request=fetch){
  const {GUARD_D1_ID:db,CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account}=env;
  const cfg=guardConfig(db);
  if(!token||!/^[a-f0-9]{32}$/.test(account))throw Error("configuration");
  const url="https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/"+worker+"/versions";
  async function version(op,path,body){
    const res=await request(url+path,{method:body?"POST":"GET",body,
      headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(30000)});
    const data=await res.json().catch(()=>null);
    if(!res.ok||data?.success!==true||!data?.result){
      const code=data?.errors?.[0]?.code;
      console.error(op,"HTTP",res.status,"code",Number.isSafeInteger(code)?code:"unknown");
      throw Error("version request");
    }
    return data.result;
  }
  const {id}=await version("Upload","",observerForm(cfg));
  if(typeof id!=="string"||!/^[a-f0-9-]{36}$/.test(id))throw Error("version");
  console.log("Inactive GUARD version:",id);
  const result=await version("Verify","/"+id);
  const bindings=result.resources?.bindings;
  if(result.id!==id||!verifiedBindings(bindings,db)){
    if(Array.isArray(bindings)){
      console.error("Binding counts",bindings.length,
        ...["d1","plain_text","secret_text"].map(type=>bindings.filter(b=>b.type===type).length));
    }
    throw Error("verification");
  }
  console.log("Verified inactive observer version:",id);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  stage(process.env).catch(()=>{console.error("GUARD staging verification failed. Do not activate.");process.exitCode=1});
