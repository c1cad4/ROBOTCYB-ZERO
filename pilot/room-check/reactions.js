// An independent entrypoint with no route to the original send operation.
import {preview} from "./worker.js";
export default {fetch:(req,env)=>preview(req,env,true)};
