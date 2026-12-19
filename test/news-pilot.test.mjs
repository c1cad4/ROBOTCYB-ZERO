import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publishPinnedPilotNews} from '../src/news-pilot.mjs';
const schema=readFileSync(new URL('../migrations/0008_social_news_attempts.sql',import.meta.url),'utf8').split('-- Preserve')[0];
const now=Date.parse('2026-12-19T07:40:00Z');
const plan={chatId:-123,adminId:12,botId:34,title:'robotcyb agent',botUsername:'robotcyb_test_bot',releaseId:56,repo:'openai/openai-agents-python',tag:'v0.28.0',approvedAt:now-600,expiresAt:now+600};
const release={id:56,tag_name:plan.tag,published_at:'2026-12-18T16:00:00Z',html_url:'https://github.com/'+plan.repo+'/releases/tag/'+plan.tag,draft:false,prerelease:false};
function fixture(t, options={}){
  const dir=mkdtempSync(join(tmpdir(),'cyb-pilot-')); let raw; let sends=0; const calls=[];
  function open(){raw=new DatabaseSync(join(dir,'db.sqlite'));raw.exec(schema);}
  open(); t.after(()=>{raw.close();rmSync(dir,{recursive:true,force:true});});
  const db={prepare:sql=>({bind:(...args)=>({
    first:async()=>raw.prepare(sql).get(...args),
    run:async()=>{if(options.dbFailure && sql.includes("state='confirmed'"))throw Error('recording failed');return {meta:raw.prepare(sql).run(...args)};}
  })})};
  const api=async(method, input)=>{
    calls.push(method);
    if(method==='getMe')return {id:34,is_bot:true,username:options.username??plan.botUsername};
    if(method==='getChat')return {id:input.chat_id,type:'supergroup',title:plan.title,username:options.publicName};
    if(method==='getChatAdministrators')return options.denied ? [] : [{user:{id:12},status:"creator"}];
    if(method==='getChatMember')return {user:{id:input.user_id},status:input.user_id===12?(options.denied?'member':'creator'):'member'};
    assert.equal(method,'sendMessage'); assert.equal(input.chat_id,-123); sends++;
    if(options.loss)throw Error('transport response lost');
    return {message_id:options.noReceipt?undefined:7,chat:{id:input.chat_id}};
  };
  return {
    run:args=>publishPinnedPilotNews({db,api,plan,now,clock:()=>now,runtime:'robotcyb-zero-staging',fetchRelease:async(url)=>{assert.equal(url,'https://api.github.com/repos/'+plan.repo+'/releases/56');return {ok:true,json:async()=>({...release,...options.release})};},...args}),
    sends:()=>sends, calls, reopen:()=>{raw.close();open();},
  };
}
test('one send, durable receipt, repeat after restart',async t=>{
  const f=fixture(t);
  assert.deepEqual(await f.run(),{state:'confirmed',messageId:7});
  f.reopen();
  assert.deepEqual(await f.run(),{state:'not_repeated',prior:'confirmed',messageId:7});
  assert.equal(f.sends(),1);
});
test('concurrent calls reserve once',async t=>{
  const f=fixture(t); const r=await Promise.all([f.run(),f.run()]);
  assert.deepEqual(r.map(x=>x.state).sort(),['confirmed','not_repeated']); assert.equal(f.sends(),1);
});
for(const [name,opts] of [['lost reply',{loss:true}],['missing receipt',{noReceipt:true}],['receipt write failure',{dbFailure:true}]]){
  test(name+' never retries after restart',async t=>{
    const f=fixture(t,opts); assert.equal((await f.run()).state,'unknown'); f.reopen();
    const r=await f.run(); assert.equal(r.state,'not_repeated'); assert.equal(r.prior,'unknown'); assert.equal(f.sends(),1);
  });
}
for(const [name,opts,inputs,expected] of [
  ['wrong runtime',{}, {runtime:'production'},'blocked'],
  ['expired approval',{}, {plan:{...plan,expiresAt:now}},'blocked'],
  ['public group',{publicName:'robotcyb'}, {},'destination_rejected'],
  ['permission revoked',{denied:true}, {},'destination_rejected'],
  ['wrong bot',{username:'production_bot'}, {},'destination_rejected'],
  ['different release',{release:{id:57}}, {},'release_rejected'],
  ['stale release',{release:{published_at:'2026-12-10T00:00:00Z'}}, {},'release_rejected'],
]){
  test(name+' does not send',async t=>{
    const f=fixture(t,opts); assert.equal((await f.run(inputs)).state,expected); assert.equal(f.sends(),0);
  });
}

test('approval expiring during checks blocks the send',async t=>{
  const f=fixture(t);assert.equal((await f.run({clock:()=>plan.expiresAt})).state,'blocked');assert.equal(f.sends(),0);
});

