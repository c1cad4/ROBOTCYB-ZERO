import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const workflow=readFileSync(new URL('../.github/workflows/test.yml',import.meta.url),'utf8');
// Execute exactly the inline workflow step, not a script from the moving
// checkout: no repository code should run before the commit is verified.
function pinningStep(){
  const match=workflow.match(/      - name: Verify checked-out commit\n[\s\S]*?        run: \|\n((?:          [^\n]*\n)+)/);
  assert.ok(match,'expected an inline commit pinning step');
  return match[1].replace(/^ {10}/gm,'');
}
function git(cwd,...args){
  const r=spawnSync('git',args,{cwd,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  return r.stdout.trim();
}
function fixture(t,format){
  const root=mkdtempSync(join(tmpdir(),'robotcyb-ci-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'source'),clone=join(root,'runner');
  git(root,'init','--initial-branch=main','--object-format='+format,source);
  git(source,'config','user.name','CI fixture');
  git(source,'config','user.email','ci@example.invalid');
  writeFileSync(join(source,'payload.txt'),'event commit\n');
  git(source,'add','payload.txt');git(source,'commit','-m','event');
  const expected=git(source,'rev-parse','HEAD');
  writeFileSync(join(source,'payload.txt'),'newer branch commit\n');
  git(source,'commit','-am','newer');
  const latest=git(source,'rev-parse','HEAD');
  git(root,'clone','--depth=1',pathToFileURL(source).href,clone);
  assert.equal(git(clone,'rev-parse','HEAD'),latest);
  const run=sha=>spawnSync('bash',['-e','-c',pinningStep()],{cwd:clone,encoding:'utf8',env:{...process.env,EXPECTED_SHA:sha}});
  return {clone,expected,latest,run};
}

test('CI uses inline pinning code and preserves event SHA expression',()=>{
  assert.match(workflow,/EXPECTED_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(pinningStep(),/git rev-parse HEAD/);
});
for(const format of ['sha256','sha1']){
  test('CI pins a moved shallow branch to the exact event commit ('+format+')',t=>{
    const f=fixture(t,format);
    const result=f.run(f.expected);
    assert.equal(result.status,0,result.stderr);
    assert.equal(git(f.clone,'rev-parse','HEAD'),f.expected);
    assert.equal(readFileSync(join(f.clone,'payload.txt'),'utf8'),'event commit\n');
    assert.equal(f.run(f.expected).status,0);
  });
  test('CI rejects malformed or unavailable SHA without running a different commit ('+format+')',t=>{
    const f=fixture(t,format);
    for(const sha of ['--help','',f.expected.slice(0,12),'f'.repeat(f.expected.length)]){
      assert.notEqual(f.run(sha).status,0,sha);
      assert.equal(git(f.clone,'rev-parse','HEAD'),f.latest);
    }
  });
}
