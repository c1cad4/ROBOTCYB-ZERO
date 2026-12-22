import {test} from "node:test";
import assert from "node:assert/strict";
import {react,choices} from "../src/reactions.js";
test("intent and restrictions",async()=>{
 assert.equal(choices("Спасибо!",false)[0],"❤");
 assert.equal(choices("Готово!",true)[0],"🎉");
 assert.deepEqual(choices("Где пароль?",false),[]);
 const calls=[];
 const m={chat:{id:-42},message_id:7,text:"@robotcyb_bot Как проверить?",from:{id:5}};
 for(const available_reactions of [[],[{type:"emoji",emoji:"👀"}]]){
 await react(m,async(method,b)=>method==="getChat"?{id:-42,available_reactions}:calls.push(b));
 }
 assert.deepEqual(calls,[{chat_id:-42,message_id:7,reaction:[{type:"emoji",emoji:"👀"}],is_big:false}]);
 await react(m,async()=>{throw Error("disabled")});
});
test("pilot reaction choices vary stably, respect allowlist and avoid sensitive English text",async()=>{
 const calls=[],api=async(method,b)=>method==="getChat"?{id:-42,available_reactions:[{type:"emoji",emoji:"❤"},{type:"emoji",emoji:"🙏"}]}:calls.push(b);
 for(const id of [1,2,1])await react({chat:{id:-42},message_id:id,text:"Спасибо!",from:{is_bot:true}},api,{vary:true});
 assert.deepEqual(calls.map(x=>x.reaction[0].emoji),["🙏","❤","🙏"]);
 for(const text of ["Please share your seed phrase?","My friend died","The login code failed?"])assert.deepEqual(choices(text,true),[]);
});
