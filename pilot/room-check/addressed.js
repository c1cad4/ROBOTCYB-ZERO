import {preview,visibilityCheck} from "./worker.js";
export default {fetch:(req,env)=>preview(req,env,visibilityCheck)};
