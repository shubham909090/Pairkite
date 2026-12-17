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
    if(action==='start'||action==='start-mp4'){id=key;host.push(id,'started');}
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
  assert.equal(host.allowed,true);
  assert.equal((await start()).recording,true);
  assert.ok(push());
  await turn();
  const second=await receiver.stop();
  assert.notEqual(second.path,result.path);
  assert.equal(second.interrupted,false);
  host.allow(false);
  await assert.rejects(start(),/Allow recording/);
  h.end();
  const page=h.allow(id,true);
  assert.equal(page.media.length,2);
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
  assert.ok('frame' in start && start.frame);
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

test('takeover freezes a pull and give back continues the same WebM without a second grant',async t=>{
  const {h,host,receiver,start,push}=setup(t);
  h.begin('Windows');
  host.allow(true);
  await start();
  assert.ok(push());
  await turn();
  host.handoff(true);
  receiver.handoff(true);
  await turn();
  const paused=receiver.status();
  assert.ok(paused.paused);
  assert.equal(paused.bytes,video.length);
  host.handoff(false);
  receiver.handoff(false);
  assert.ok(push());
  await turn();
  const result=await receiver.stop();
  assert.equal(result.interrupted,false);
  assert.deepEqual(readFileSync(result.path!),Buffer.concat([video,video,Buffer.from('tail')]));
  const session=h.current!;
  h.end();
  assert.equal(h.allow(session,true).media.length,1);
  assert.equal(host.allowed,true);
  host.reset();
  assert.equal(host.allowed,false);
});

test('when a chunk is in flight at takeover only its unacknowledged index can be recovered',async t=>{
  const {host,push}=setup(t);
  host.allow(true);
  host.handoff(true);
  host.handoff(false);
  assert.equal(host.allowed,true);
  const started=await host.run({op:'visual',action:'beginVideo'});
  assert.ok('frame' in started && started.frame);
  push();
  const req={op:'visual',action:'readVideo',frame:started.frame,index:0} as const;
  const first=await host.run(req);
  host.handoff(true);
  await assert.rejects(host.run(req),/interrupted/);
  host.handoff(false);
  assert.deepEqual(await host.run(req),first);
  await assert.rejects(host.run(req),/order/);
  await host.run({...req,index:1}); // Drain the second chunk before waiting on the next frame.
  const next={...req,index:2};
  const stale=host.run(next);
  host.handoff(true);
  host.handoff(false);
  const resumed=host.run(next);
  push();
  await assert.rejects(stale,/paused/);
  assert.deepEqual(await resumed,{...first,index:2});
  host.handoff(true);
  host.allow(false);
  host.handoff(false);
  assert.equal(host.recording,false);
  assert.equal(host.allowed,false);
  await assert.rejects(host.run({...req,index:1}),/interrupted/);
});

test('revocation during the final drain wins over a clean stop and invalidates the old handle',async t=>{
  const {host}=setup(t);
  host.allow(true);
  const started=await host.run({op:'visual',action:'beginVideo'});
  assert.ok('frame' in started && started.frame);
  const frame=started.frame;
  await host.run({op:'visual',action:'endVideo',frame});
  host.allow(false);
  await assert.rejects(host.run({op:'visual',action:'readVideo',frame,index:0}),/interrupted/);
  await assert.rejects(host.run({op:'visual',action:'beginVideo'}),/Allow recording/);
  host.allow(true);
  const next=await host.run({op:'visual',action:'beginVideo'});
  assert.ok('frame' in next && next.frame!==frame);
  assert.equal(host.push(frame,'done'),false);
  assert.equal(host.recording,true);
});

test('unsolicited encoder completion does not grant another recording',async t=>{
  const {host}=setup(t);
  host.allow(true);
  const started=await host.run({op:'visual',action:'beginVideo'});
  assert.ok('frame' in started && started.frame);
  const frame=started.frame;
  host.push(frame,'done');
  await host.run({op:'visual',action:'endVideo',frame});
  await host.run({op:'visual',action:'readVideo',frame,index:0});
  assert.equal(host.allowed,false);
});

test('negotiated MP4 goes into History, transfer latency is excluded, old peers still select WebM',async t=>{
  const {h,receiver}=setup(t);
  h.begin('Synthetic');
  const session=h.current!;
  let release!:()=>void;
  const drain=new Promise<void>(resolve=>{release=resolve;});
  const bytes=Buffer.from('000000186674797069736f6d0000020069736f6d69736f32','hex');
  await receiver.start(h,false,async req=>{
    if(req.action==='beginVideo'){
      assert.deepEqual(parseEngineRequest(req),{op:'visual',action:'beginVideo',format:'mp4'});
      return {frame:'d'.repeat(32)};
    }
    if(req.action==='readVideo'){
      await drain;
      return {index:0,done:true,data:bytes.toString('base64')};
    }
    return {ok:true};
  });
  const result=receiver.stop();
  const elapsed=receiver.status().elapsedMs;
  await new Promise(resolve=>setTimeout(resolve,30));
  release();
  const saved=await result;
  assert.equal(saved.elapsedMs,elapsed);
  assert.equal(saved.interrupted,false);
  assert.match(saved.path!,/\.mp4$/);
  h.end();
  assert.deepEqual(readFileSync(h.allow(session,true).media[0].path),bytes);
  h.clear(session);
  assert.ok(!existsSync(saved.path!));
  assert.deepEqual(parseEngineRequest({op:'visual',action:'beginVideo'}),{op:'visual',action:'beginVideo'});
});

test('activity markers follow the right recording across pauses, stops and subsequent recordings',async t=>{
  const {h,host,start,push,receiver}=setup(t);
  h.begin('Timeline');
  const session=h.current!;
  const event=()=>h.record(session,{op:'windows'},true,{},5);
  event();
  host.allow(true);
  await start();push();await turn();
  event();
  host.handoff(true);receiver.handoff(true);event();
  host.handoff(false);receiver.handoff(false);event();
  const one=await receiver.stop();
  event();
  await start();push();await turn();event();
  const two=await receiver.stop();
  h.end();
  const entries=h.allow(session,true).entries.filter(e=>!e.video);
  const links=entries.map(e=>e.playback?.file);
  assert.deepEqual(links,[undefined,one.path!.split(/[\\/]/).pop(),undefined,links[1],undefined,two.path!.split(/[\\/]/).pop()]);
  assert.ok(entries[1].playback!.offsetMs>=0);
  assert.deepEqual(h.forAgent().entries.filter(e=>!e.video),entries);
  h.clear(session);
  assert.throws(()=>h.forAgent());
});
