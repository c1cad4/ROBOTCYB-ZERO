import {preview} from "./worker.js";
export default {fetch:(req,env)=>preview(req,env,false,true)};
