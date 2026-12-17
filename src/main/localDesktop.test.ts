import assert from 'node:assert/strict';
import {test} from 'node:test';
import {HostSession} from './hostSession';
import {LocalDesktop} from './localDesktop';
import {parseCliArgs} from '../agent/cli';

function setup(){
  let current=0,peak=0;
  const calls:string[]=[];
  const host=new HostSession({onActivity:()=>{},createEngine:()=>({
    async run(raw){
      const req=raw as {op:string;windowId:string};
      calls.push(req.op);
      peak=Math.max(peak,++current);
      await new Promise(r=>setTimeout(r,15));
      current--;
      return {ok:true,windowId:req.windowId,controls:[]};
    },close(){}
  })});
  host.start('Local agent',{view:true,interact:true,terminal:false});
  const local=new LocalDesktop(host,'');
  const run=(...args:string[])=>{
    const req=parseCliArgs(['local',...args]);
    if(req.kind!=='device'||req.action!=='run')throw Error('Expected local command');
    return local.run(req.command);
  };
  return {host,local,run,calls,peak:()=>peak};
}
test('local inputs share one queue, separate reads run together and duplicate windows are read once',async()=>{
  const s=setup();
  await Promise.all(['w-1','w-2','w-3'].map(id=>s.run('press',id,'return')));
  assert.equal(s.peak(),1);
  await s.run('snapshot','w-1','w-2','w-2','w-3');
  assert.equal(s.peak(),3);
  assert.equal(s.calls.length,6);
  await assert.rejects(s.run('terminal','echo test'),/not allowed/);
  assert.equal(s.calls.length,6);
});
test('taking control stops a queued local action and cancels waits without replay',async()=>{
  const {host,local,run,calls}=setup();
  const work=Promise.allSettled([run('press','w-1','return'),run('press','w-2','return')]);
  await new Promise(r=>setImmediate(r));
  host.takeControl(true);local.reset();
  assert.deepEqual((await work).map(x=>x.status),['rejected','rejected']);
  assert.deepEqual(calls,['press']);
  const waiting=run('wait');
  host.takeControl(false);local.reset();
  assert.equal((await waiting as {stage:string}).stage,'ready');
  assert.deepEqual(calls,['press']);
  host.end();local.reset();
  await assert.rejects(run('status'),/ended/);
  assert.deepEqual(await run('session'),{target:'local',connected:false});
});
test('local overload fails before dispatch',async()=>{
  const s=setup();
  const tasks=Array.from({length:16},()=>s.run('status'));
  await assert.rejects(s.run('status'),/queue full/);
  await Promise.all(tasks);
  assert.equal(s.calls.length,16);
  for(const args of [['local'],['local','local','status'],['local','history'],['local','start','status']])
    assert.throws(()=>parseCliArgs(args));
});

test('three named workers read in parallel, share one input queue and stop together',async()=>{
  const {run,calls,peak,host,local}=setup();
  const names=['web','mail','editor'];
  await Promise.all(names.map((n,i)=>run('--agent',n,'snapshot','w-'+i)));
  assert.equal(peak(),3);
  await assert.rejects(run('--agent','web','press','w-2','return'),/RESOURCE_BUSY/);
  const queued=run('--agent','web','team','claim','w-2','--wait','2000');
  host.takeControl(true);local.reset();
  await assert.rejects(queued,/cancelled/);
  await assert.rejects(run('--agent','editor','team','claim','w-2'),/owner has control.*Nothing was sent.*local wait/i);
  assert.deepEqual(calls,['snapshot','snapshot','snapshot']);
  const input=setup();
  await Promise.all(names.map((n,i)=>input.run('--agent',n,'press','w-'+i,'return')));
  assert.equal(input.peak(),1);
});
