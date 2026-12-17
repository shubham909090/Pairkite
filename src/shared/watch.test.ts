import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from '../../qa/watch-v1.json';
import {WatchHost, watchRequest, watchJPEG, widths, MAX_JPEG} from './watch';
import {frameMessage,FrameReader} from './protocol';

test('Watch v1 conformance and bounded framing',()=>{
  assert.deepEqual(widths,fixture.widths);
  assert.equal(fixture.maxEncodedBytes,MAX_JPEG);
  for(const m of fixture.valid)assert.ok(watchRequest(m));
  for(const m of fixture.invalid)assert.equal(watchRequest(m),false);
  const packet={t:'watched' as const,id:4,jpeg:'A'.repeat(MAX_JPEG)};
  const reader=new FrameReader();
  const parts=frameMessage(packet,10);
  assert.ok(parts.length>1);
  assert.deepEqual(parts.map(p=>reader.push(p)).at(-1),packet);
  for(const data of ['','not a jpeg','/9j/'+'A'.repeat(MAX_JPEG),'/9j/2Q==',null])
    assert.equal(watchJPEG(data),false);
});

test('Watch drops concurrent pulls, replay and revoked in-flight captures',async()=>{
  let finish!:(data:string)=>void;
  let calls=0;
  const host=new WatchHost(async()=>{calls++;return new Promise<string>(resolve=>finish=resolve);});
  const pending=host.answer(fixture.valid[0]);
  assert.deepEqual(await host.answer(fixture.valid[1]),{t:'watched',id:2,error:'busy'});
  host.cancel();
  finish('old image');
  assert.deepEqual(await pending,{t:'watched',id:1,error:'off'});
  assert.equal(await host.answer(fixture.valid[0]),undefined);
  assert.equal(calls,1);
});

test('Watch yields to command traffic before capture and again before sending',async()=>{
  let blocked=true, calls=0;
  const host=new WatchHost(async()=>{calls++;blocked=true;return 'frame';},()=>blocked);
  assert.deepEqual(await host.answer(fixture.valid[0]),{t:'watched',id:1,error:'busy'});
  assert.equal(calls,0);
  blocked=false;
  assert.deepEqual(await host.answer(fixture.valid[1]),{t:'watched',id:2,error:'busy'});
  assert.equal(calls,1);
});

test('Watch never leaks internal errors or oversized frames',async()=>{
  for(const capture of [async()=>undefined,async()=>{throw Error('private');},async()=>'x'.repeat(MAX_JPEG+1)]){
    const reply=await new WatchHost(capture).answer(fixture.valid[0]);
    assert.ok(reply && 'error' in reply && fixture.errors.includes(reply.error));
  }
});

test('live sound is bounded, optional, and never delivered after cancellation',async()=>{
  const request={t:'watch',id:1,width:640,listen:true};
  for(const listen of [1,'true',false,null])assert.equal(watchRequest({...request,listen}),false);
  const host=(pcm:string)=>new WatchHost(async()=>'frame',()=>false,async()=>({sound:true,pcm}));
  const silent={t:'watched',id:1,jpeg:'frame',sound:true};
  assert.deepEqual(await host('AAAAAA==').answer(fixture.valid[0]),silent);
  assert.deepEqual(await host('AAAAAA==').answer(request),{...silent,pcm:'AAAAAA=='});
  for(const bad of ['AAAA','A'.repeat(25604),'////!!!!'])assert.deepEqual(await host(bad).answer(request),silent);
  const cancelled=new WatchHost(async()=>'frame',()=>false,async()=>{cancelled.cancel();return {sound:true,pcm:'AAAAAA=='};});
  assert.deepEqual(await cancelled.answer(request),{t:'watched',id:1,error:'off'});
});
