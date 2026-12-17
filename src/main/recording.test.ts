import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { VideoStream } from './videoStream';
import { Recording } from './recording';
import { History } from './history';
import { parseCliArgs } from '../agent/cli';
import { parseEngineRequest } from '../shared/protocol';

const video=Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.alloc(300000,42)]);
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'zoop-record-'));
  const h=new History(root);
  const receiver=new Recording(()=>{});
  let id='';
  const host=new VideoStream((action,key)=>{
    if(action==='start'){id=key;host.push(id,'started');}
    if(action==='stop'){host.push(id,Buffer.from('tail'));host.push(id,'done');}
  },()=>{});
  t.after(()=>{host.reset(); receiver.clear();rmSync(root,{recursive:true,force:true});});
  const start=(local=false)=>receiver.start(h,local,req=>host.run(req));
  return {root,host,h,receiver,start,push:()=>host.push(id,video)};
}

test('records in background across chunks, finalizes after stop, preserves timings and clears selectively',async t=>{
  const {h,host,start,push,receiver}=setup(t);
  h.begin('other');const other=h.current!;h.end();
  h.begin('Windows');const id=h.current!;
  await assert.rejects(start(),/Allow recording/);
  host.allow(true);
  assert.equal((await start()).recording,true);
  await assert.rejects(start(),/Already/);
  assert.ok(push());
  h.record(id,{op:'windows'},true,{},43);
  await turn();
  assert.equal(receiver.status().bytes,video.length);
  const result=await receiver.stop();
  assert.equal(result.interrupted,false);
  assert.equal(host.recording,false);
  assert.deepEqual(readFileSync(result.path!),Buffer.concat([video,Buffer.from('tail')]));
  await assert.rejects(start(),/Allow recording/);
  h.end();
  const page=h.allow(id,true);
  assert.equal(page.media.length,1);
  assert.ok(page.entries.some(r=>r.elapsedMs===43));
  assert.ok(page.entries.some(r=>r.video===page.media[0].name));
  h.clear(id);
  assert.ok(!existsSync(result.path!));
  assert.equal(h.list()[0].id,other);
});
test('local owner revocation stops capture, rejects late data and keeps only already received video',async t=>{
  const {h,host,start,push,receiver,root}=setup(t);
  await assert.rejects(start(true),/Allow recording/);
  assert.deepEqual(readdirSync(root),[]);
  host.allow(true);await start(true);push();await turn();
  host.reset();assert.equal(push(),false);
  await turn();
  const result=receiver.status();
  assert.ok(result.interrupted && result.path);
  assert.deepEqual(readFileSync(result.path),video);
  assert.equal(h.list()[0].device,'local');
  assert.equal(h.current,undefined);
});
test('missing or hostile video never becomes a saved file',async t=>{
  const {h,receiver}=setup(t);
  h.begin('Untrusted');
  await receiver.start(h,false,async r=>r.action==='beginVideo'?{frame:'a'.repeat(32)}:
    {index:0,data:Buffer.from('not a webm file').toString('base64'),done:true});
  await turn();
  assert.equal(receiver.status().interrupted,true);
  assert.deepEqual(readdirSync(h.mediaDir(h.current)),['session.json']);
});
test('host refuses out of order and overlapping pulls and aborts a slow consumer',async t=>{
  const {host}=setup(t);
  host.allow(true);
  const start=await host.run({op:'visual',action:'beginVideo'});
  assert.ok(start.frame);
  const req={op:'visual',action:'readVideo',frame:start.frame,index:0} as const;
  await assert.rejects(host.run({...req,index:1}),/order/);
  const pending=host.run(req);
  await assert.rejects(host.run(req),/order/);
  assert.equal(host.push(start.frame,Buffer.alloc(4*1024*1024)),false);
  await assert.rejects(pending,/interrupted/);
  assert.ok(!host.recording);
});
test('explicit local and remote recording commands never become untrusted wire actions',()=>{
  for(const action of ['start','status','stop']){
    const req=parseCliArgs(['record',action]);
    assert.deepEqual(parseCliArgs(['local','record',action]),{kind:'device',action:'run',command:req});
    assert.ok(req.kind==='engine');
    assert.throws(()=>parseEngineRequest(req.request));
  }
  assert.throws(()=>parseCliArgs(['record','start','secret']));
  assert.throws(()=>parseEngineRequest({op:'visual',action:'readVideo',index:0,frame:'x'}));
});
