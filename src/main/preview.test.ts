import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {manifest,previewUpdater} from './preview';
import {RELEASES_API,RELEASES_URL,CancelledError} from './updates';

const {publicKey,privateKey} = generateKeyPairSync('ed25519');
const pem = publicKey.export({format:'pem',type:'spki'}).toString();
const version='0.4.0';
const file='Pairkite-Setup-0.4.0-x64.exe';
const bytes=Buffer.alloc(10000000, 17);
const sha256=createHash('sha256').update(bytes).digest('hex');
const payload=JSON.stringify({product:'app.windowharbor.desktop',version,files:{[file]:{size:bytes.length,sha256}}});
const signed=JSON.stringify({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')});
test('manifest binds update to signer, version, platform and package',()=>{
  assert.equal(manifest(signed,version,'win32-x64',pem).file,file);
  assert.throws(()=>manifest(signed,version,'win32-x64'),/signature/);
  assert.throws(()=>manifest(signed.replace(sha256,'0'.repeat(64)),version,'win32-x64',pem),/signature/);
  assert.throws(()=>manifest(signed,version,'darwin-arm64',pem),/package/);
  assert.throws(()=>manifest(signed,'0.5.0','win32-x64',pem),/version/);
});

for (const outcome of ['verified','modified','truncated','cancelled','changed on disk','busy']) {
  test('preview download and restart: '+outcome, async t=>{
    const root=mkdtempSync(join(tmpdir(),'pairkite-updates-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    let installed=0, busy=false;
    const u=previewUpdater({current:'0.3.1',target:'win32-x64',root,busy:()=>busy,
      async get(url) {
        if(url===RELEASES_API) return Response.json([{tag_name:'v0.4.0'},{tag_name:'v0.5.0',draft:true}]);
        if(url===RELEASES_URL+'/download/v0.4.0/pairkite-update.json') return new Response(signed);
        assert.equal(url,RELEASES_URL+'/download/v0.4.0/'+file);
        return new Response(outcome==='modified'?Buffer.alloc(bytes.length):outcome==='truncated'?bytes.subarray(0,5):bytes);
      },
      async install(path,v){assert.equal(v,version);assert.ok(readFileSync(path).equals(bytes));installed++;}
    },pem);
    assert.equal(await u.check(),version);
    const job=u.download(()=>{});
    if(outcome==='cancelled')job.cancel();
    if(['modified','truncated','cancelled'].includes(outcome)){
      await assert.rejects(job.done);
      assert.deepEqual(readdirSync(root),[]);
    } else {
      await job.done;
      if(outcome==='changed on disk'){
        writeFileSync(join(root,readdirSync(root)[0],file),'changed');
        await assert.rejects(async()=>u.install(),/checksum/);
      } else if(outcome==='busy'){
        busy=true;
        await assert.rejects(async()=>u.install(),CancelledError);
      } else await u.install();
    }
    assert.equal(installed,Number(outcome==='verified'));
  });
}


test('Mac removes its preview ZIP on normal quit and after installation',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pairkite-mac-staging-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const app='Pairkite-0.4.0-arm64-mac.zip';
  const data=payload.replace(file,app);
  const metadata=JSON.stringify({payload:data,signature:sign(null,Buffer.from(data),privateKey).toString('base64')});
  const u=previewUpdater({current:'0.3.1',target:'darwin-arm64',root,busy:()=>false,
    async get(url){
      if(url===RELEASES_API) return Response.json([{tag_name:'v0.4.0'}]);
      return new Response(url.endsWith('.json')?metadata:bytes);
    },
    async install(path){assert.equal(readFileSync(path).length,bytes.length);}
  },pem);
  for(const quit of [true,false]) {
    await u.check();
    await u.download(()=>{}).done;
    assert.equal(readdirSync(root).length,1);
    if(quit) u.discard?.();
    else await u.install();
    assert.deepEqual(readdirSync(root),[]);
  }
});

test('compact Windows packages require explicit signed format and exact target',()=>{
  function signedEntry(format?:string,size=6467236){
    const payload=JSON.stringify({product:'app.windowharbor.desktop',version,files:{[file]:{format,size,sha256}}});
    return JSON.stringify({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')});
  }
  assert.throws(()=>manifest(signedEntry(),version,'win32-x64',pem));
  assert.throws(()=>manifest(signedEntry('other'),version,'win32-x64',pem));
  assert.throws(()=>manifest(signedEntry('zoop-nsis-x64-v1',4999999),version,'win32-x64',pem));
  const good=signedEntry('zoop-nsis-x64-v1');
  assert.equal(manifest(good,version,'win32-x64',pem).size,6467236);
  assert.throws(()=>manifest(good.replace('6467236','6467237'),version,'win32-x64',pem));
  assert.throws(()=>manifest(good,version,'darwin-arm64',pem));
});

test('only a bridge can switch channels, with owner confirmation and a fresh digest after the dialog', async t => {
  const root=mkdtempSync(join(tmpdir(),'zoop-transition-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const data=JSON.stringify({...JSON.parse(payload),transition:'zoop-v1'});
  const envelope=JSON.stringify({payload:data,signature:sign(null,Buffer.from(data),privateKey).toString('base64')});
  let approved=false, tamper=false,installed=0;
  let tag='zoop-transition-'+version;
  const options = {
    current:'0.3.1',target:'win32-x64',root,busy:()=>false,
    async get(url:string) {
      if(url===RELEASES_API) return Response.json([{tag_name:tag},{tag_name:'zoop-transition-9.0.0',draft:true}]);
      assert.ok(url.startsWith(RELEASES_URL+'/download/'+tag+'/'));
      return new Response(url.endsWith('pairkite-update.json')?envelope:bytes);
    },
    async install(_path:string,_v:string,transition?:true) {assert.equal(transition,true); installed++;}
  };
  assert.equal(await previewUpdater(options,pem).check(),undefined);
  const bridge=previewUpdater({...options,async confirmTransition(){
    if (tamper) writeFileSync(join(root,readdirSync(root)[0],file),'changed');
    return approved;
  }},pem);
  tag='v'+version;
  await assert.rejects(bridge.check(),/channel mismatch/);
  tag='zoop-transition-'+version;
  assert.equal(await bridge.check(),version);
  await bridge.download(()=>{}).done;
  await assert.rejects(async()=>bridge.install(),CancelledError);
  assert.equal(installed,0);
  approved=true;
  tamper=true;
  await assert.rejects(async()=>bridge.install(),/checksum/);
  assert.equal(installed,0);
  tamper=false;
  await bridge.check();
  await bridge.download(()=>{}).done;
  await bridge.install();
  assert.equal(installed,1);
});
