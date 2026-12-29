import {writeFileSync} from "node:fs";
import {collectPublicPools} from "../src/market.js";
const rows=await collectPublicPools();
console.log("validated_public_pools",rows.length);
writeFileSync("src/market-sample.js","export default "+JSON.stringify(rows)+";\n");
