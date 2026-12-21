// Fixed mainnet addresses only. No signing, wallet connection or user-supplied RPC.
const PROGRAM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const WSOL = "So11111111111111111111111111111111111111112";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const candidates = [
  ["5WqZLHfDKBnUAkiLfGjJ9sZADqGBLhZwCBABK8gwatoQ","8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump"],
  ["7UsLyR6wyTB1Fid2xbwdc9PcUcYRqjuFpQwR62wTgi1r","8WZiguAp8NyFnwm8Z97k6sCbSRCWaW1YYXKeCTpupump"],
  ["4155gZUL9omQeB8zyaTrEtxAGqzj1Bmn7szxX2n7tMii","9QLCEL7Xo9VTwgBeAYU1PWX7JJ8joKxQCYw3msjUpump"]
];
export function knownReservePool(mint,address){
  return candidates.some(([pool,token])=>token===mint&&pool===address);
}
function key(bytes, start) {
  let n=0n, zeros=0, out="";
  for(const b of bytes.slice(start,start+32)){
    if(!n && !b) zeros++;
    n=n*256n+BigInt(b);
  }
  while(n){out=alphabet[Number(n%58n)]+out;n/=58n;}
  return "1".repeat(zeros)+out;
}
function pool(account,mint){
  if(account?.owner!==PROGRAM || account.executable!==false || account.data?.[1]!=="base64") return;
  const bytes=Uint8Array.from(atob(account.data[0]),c=>c.charCodeAt(0));
  if(bytes.length<211 || bytes.slice(0,8).join()!=="241,154,109,4,17,177,109,188" ||
      key(bytes,43)!==mint || key(bytes,75)!==WSOL) return;
  return [key(bytes,139),key(bytes,171)];
}
function balance(account,owner,mint){
  const parsed=account?.data?.parsed, info=parsed?.info, amount=info?.tokenAmount;
  if(account?.executable!==false || !(mint===WSOL ? account.owner===SPL : [SPL,TOKEN22].includes(account.owner)) ||
    parsed?.type!=="account" || info?.owner!==owner || info.mint!==mint || info.state!=="initialized" ||
    !Number.isInteger(amount?.decimals) || amount.decimals<0 || amount.decimals>18 ||
    (mint===WSOL && amount.decimals!==9) || !/^[0-9]{1,20}$/.test(amount.amount)) return;
  return Number(amount.amount)/10**amount.decimals;
}
let nextRead=0, last;
async function accounts(keys,encoding,signal,minContextSlot){
  const response=await fetch("https://api.mainnet-beta.solana.com",{
    method:"POST",headers:{"Content-Type":"application/json"},redirect:"manual",signal,
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"getMultipleAccounts",
      params:[keys,{encoding,commitment:"finalized",minContextSlot}]})
  });
  if(!response.ok){
    if(response.status===429){
      const after=response.headers.get("retry-after");
      const delay=/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-Date.now();
      nextRead=Date.now()+Math.max(60000,delay||0);
    }
    console.warn("solana_rpc_http",{status:response.status});
    throw Error("RPC unavailable");
  }
  const {result,id,error}=await response.json();
  if(error || id!==1 || !Number.isSafeInteger(result?.context?.slot) || result.context.slot<(minContextSlot??1) ||
    !Array.isArray(result.value) || result.value.length!==keys.length) throw Error("Invalid RPC result");
  return result;
}
async function read(){
  const signal=AbortSignal.timeout(5500);
  const keys=candidates.map(([address])=>address);
  const first=await accounts(keys,"base64",signal);
  const vaults=candidates.map(([,mint],i)=>pool(first.value[i],mint));
  if(!vaults.some(Boolean)) return [];
  const all=keys.concat(vaults.filter(Boolean).flat());
  const {context,value}=await accounts(all,"jsonParsed",signal,first.context.slot);
  const rows=[];
  for(const [i,[address,mint]] of candidates.entries()){
    const pair=vaults[i];
    if(!pair || pool(value[i],mint)?.join()!==pair.join()) continue;
    const base=balance(value[all.indexOf(pair[0])],address,mint);
    const sol=balance(value[all.indexOf(pair[1])],address,WSOL);
    if(base>0 && sol>0) rows.push({address,mint,base,sol,slot:context.slot});
  }
  return rows;
}
export async function reserveCards(){
  const now=Date.now();
  if(now>=nextRead){
    nextRead=now+60000;
    try {
      const rows=await read();
      if(rows.length) last={rows,at:Date.now()};
    } catch { console.warn("solana_reserves_unavailable"); }
  }
  if(!last || Date.now()-last.at>1800000) return [];
  return last.rows.map(row=>({...row,at:last.at}));
}
export function reserveText(row,token){
  const fmt=n=>n.toLocaleString("ru-RU",{maximumSignificantDigits:9});
  return [token.name+" · PumpSwap / SOL",
    ...(token.pool && token.pool!==row.address?["Другой пул этого выпуска. Исходный пул не подтверждён."]:[]),
    "Резервы: "+fmt(row.base)+" "+token.name+" и "+fmt(row.sol)+" SOL",
    "Соотношение резервов: ≈ "+fmt(row.sol/row.base)+" SOL за токен",
    "Объём за сутки и цена в долларах недоступны.",
    "Solana · слот "+row.slot+" · снимок "+new Date(row.at).toISOString().slice(0,16).replace("T"," ")+" UTC",
    "https://explorer.solana.com/address/"+row.address].join("\n");
}
