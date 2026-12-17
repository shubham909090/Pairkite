import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installSkill} from './skill';
test('skill installation is opt in, offline, scoped and never overwrites user changes',()=>{
  const home=mkdtempSync(join(tmpdir(),'zoop-skill-'));
  try{
    for(const target of ['agents','codex','claude']){
      const file=join(home,'.'+target,'skills','pairkite','SKILL.md');
      assert.match(installSkill(target,home,{}),/Installed/);
      assert.match(readFileSync(file,'utf8'),/zoop local start/);
      assert.match(installSkill(target,home,{}),/Already/);
      writeFileSync(file,'mine');
      assert.throws(()=>installSkill(target,home,{}),/Kept/);
      assert.equal(readFileSync(file,'utf8'),'mine');
    }
    assert.throws(()=>installSkill('../bad',home,{}));
  }finally{rmSync(home,{recursive:true,force:true})}
});
