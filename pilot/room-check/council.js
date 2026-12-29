import {preview,councilCheck} from "./worker.js";
export default {fetch:(req,env)=>preview(req,env,councilCheck)};
