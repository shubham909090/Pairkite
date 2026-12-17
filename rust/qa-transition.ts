// Run only against a throwaway clone of the unsigned distribution layout.
// Exercise Electron's real bundle replacement code without starting either app.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveMacFallback, replaceMacBundle } from '../src/main/installUpdate';

async function test() {
  const tmp=mkdtempSync(join(tmpdir(),'zoop-transition-'));
  try {
    const stage=join(tmp,'stage','Pairkite.app');
    const current=join(tmp,'test','Pairkite.app');
    const archive=join(tmp,'fixture.zip');
    const bin=join(stage,'Contents/MacOS');
    cpSync(join(process.env.ZOOP_UNSIGNED_DIR || 'release/unsigned','darwin-arm64/Pairkite.app'),stage,{recursive:true});
    mkdirSync(current,{recursive:true});
    const sentinel=join(current,'original');
    writeFileSync(sentinel,'prior');
    for(const name of [...readdirSync(bin).map(file=>join(bin,file)),stage]){
      execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',name],{stdio:'pipe'});
    }
    execFileSync('/usr/bin/ditto',['-c','-k','--keepParent',stage,archive]);
    const unexpected=()=>assert.fail('unexpected relaunch or quit');
    await assert.rejects(replaceMacBundle(archive,'9.9.9',current,unexpected,unexpected),/metadata/);
    assert.equal(readFileSync(sentinel,'utf8'),'prior');
    // Ad-hoc signatures are fine for Electron previews but never for the native channel.
    await assert.rejects(replaceMacBundle(archive,'0.7.0',current,unexpected,unexpected,tmp),/codesign/);
    assert.equal(readFileSync(sentinel,'utf8'),'prior');
    await assert.rejects(replaceMacBundle(archive,'0.7.0',current,()=>{throw Error('fixture relaunch failure')},unexpected),/fixture relaunch failure/);
    assert.equal(readFileSync(sentinel,'utf8'),'prior');
    const backup=await archiveMacFallback(current,tmp);
    const restored=join(tmp,'restored');
    execFileSync('/usr/bin/ditto',['-x','-k',backup,restored]);
    assert.equal(readFileSync(join(restored,'Pairkite.app','original'),'utf8'),'prior');
    let started=false;
    await replaceMacBundle(archive,'0.7.0',current,()=>{started=true},clean=>clean());
    assert.ok(started);
    assert.deepEqual(readdirSync(join(tmp,'test')),['Pairkite.app']);
    assert.deepEqual(readFileSync(join(current,'Contents/MacOS/Pairkite')),readFileSync(join(bin,'Pairkite')));
    console.log('Disposable macOS transition passed metadata denial, rollback on relaunch error, executable continuity and stage cleanup');
  } finally {rmSync(tmp,{recursive:true,force:true})}
}
test().catch(e=>{console.error(e);process.exitCode=1});
