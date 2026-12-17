import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostSession} from './hostSession';
import {parseEngineRequest} from '../shared/protocol';
import {receiveCapture} from './receive';
import {Interactive} from './interactive';
import type {IPty} from 'node-pty';

const rights={terminal:true,terminalSession:true,view:true,interact:true};
const frame='d'.repeat(32);
test('owner takeover cancels queued and in-flight input even when returned immediately',async()=>{
  const logs:string[]=[];
  const session=new HostSession({
    onActivity:()=>{},
    createEngine:()=>({run:async()=>{logs.push('start');return new Promise(()=>{});},close:()=>logs.push('end')}),
    extra:async()=>logs.push('point'),
  });
  session.start('Kim',rights);
  const a=session.handle({op:'click',ref:'e1'});
  const b=session.handle({op:'visual',action:'point',frame,x:4,y:6});
  await Promise.resolve();
  session.takeControl(true);
  session.pause();
  session.resume();
  session.setGrants(rights);
  assert.equal(session.ownerControl,true);
  for(const req of [{op:'status'},{op:'shell',action:'open'},{op:'terminal',command:'echo test'},{op:'visual',action:'photo'}])
    assert.equal((await session.handle(req)).ok,false);
  session.takeControl(false);
  assert.equal((await a).ok,false);
  assert.equal((await b).ok,false);
  assert.deepEqual(logs,['start','end']);
  assert.equal((await session.handle({op:'visual',action:'point',frame,x:4,y:6})).ok,true);
  session.end();
});
test('shell requires an explicit session grant and point requires interaction',async()=>{
  const session=new HostSession({createEngine:()=>{throw Error();},onActivity:()=>{},extra:async()=>true});
  session.start('Kim',{view:true,terminal:true});
  assert.equal((await session.handle({op:'shell',action:'open'})).ok,false);
  assert.equal((await session.handle({op:'visual',action:'point',frame,x:1,y:2})).ok,false);
  session.end();
});
test('visual commands reject unsafe text and out-of-range coordinates or durations',()=>{
  for(const text of ['\n','\u202e','abc\t','\x00','a'.repeat(257)])
    assert.throws(()=>parseEngineRequest({op:'visual',action:'point',text,x:2,y:3,frame}));
  for(const extra of [{action:'clip',seconds:16},{action:'point',frame,x:5,y:-1},{action:'point',x:3,y:3,frame:'expired'}])
    assert.throws(()=>parseEngineRequest({op:'visual',...extra}));
});
test('clip transfer checks format, assembles parts and ignores remote names',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pk-media-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const req={op:'visual',action:'clip'} as const;
  const part={parts:2,frame,path:'../unsafe',data:Buffer.from('1a45dfa3','hex').toString('base64')};
  await assert.rejects(receiveCapture(req,part,dir,async()=>{throw Error('cancelled');}));
  await assert.rejects(receiveCapture(req,{...part,parts:99},dir,async()=>null));
  await assert.rejects(receiveCapture(req,{...part,parts:1,data:'AAAA'},dir,async()=>null));
  assert.deepEqual(readdirSync(dir),[]);
  await receiveCapture(req,part,dir,async r=>{
    assert.deepEqual(r,{op:'visual',action:'part',frame,index:1});
    return {data:'YWJj'};
  });
  const [name]=readdirSync(dir);
  assert.match(name,/^Pairkite-[a-z0-9-]+\.webm$/);
  assert.equal(readFileSync(join(dir,name)).toString('hex'),'1a45dfa3616263');
});
test('closing terminal cancels a read, invalidates handle and kills the shell',async()=>{
  let killed=0;
  const terminal=new Interactive(()=>({onData(){},onExit(){},kill(){killed++;}} as unknown as IPty));
  const result=await terminal.run({op:'shell',action:'open'}); assert.ok('id' in result); const {id}=result;
  const pending=terminal.run({op:'shell',action:'read',id,waitMs:5000});
  terminal.close();
  await assert.rejects(pending,/closed/);
  assert.equal(killed,1);
  await assert.rejects(terminal.run({op:'shell',action:'read',id}),/expired/);
});

test('MCP photos stay in memory and CLI downloads use local filenames',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pk-photo-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const req={op:'visual',action:'photo'} as const;
  const data={frame,width:7,height:8,filename:'../../other',data:Buffer.from('ffd8ff00001122ffd9','hex').toString('base64')};
  const inline=await receiveCapture(req,data,()=>{throw Error('No Downloads directory');},async()=>null) as {jpeg:string};
  assert.equal(inline.jpeg,data.data);
  assert.deepEqual(readdirSync(dir),[]);
  await receiveCapture(req,data,dir,async()=>null,true);
  const [name]=readdirSync(dir);
  assert.match(name,/^Pairkite-[a-z0-9-]+\.jpg$/);
  assert.equal(readFileSync(join(dir,name)).toString('base64'),data.data);
});

test('four isolated PTYs, no cross-read, concurrent waits, immediate revocation',async()=>{
  const {Terminals}=await import('./interactive');
  let killed=0;
  const terminals=new Terminals(()=>new Interactive(()=>({
    onData(){},onExit(){},kill(){killed++;}
  }) as unknown as IPty));
  const host=new HostSession({onActivity(){},createEngine(){throw Error('Unexpected desktop');},
    extra:async r=>r.op==='shell'?terminals.run(r):null,resetExtra:()=>terminals.close()});
  host.start('agent',rights);
  const shell=(lane:string,action:string,id?:string,waitMs=0)=>host.handle({op:'shell',lane,action,id,waitMs});
  const ids=await Promise.all(['a','b','c','d'].map(async lane=>{
    const reply=await shell(lane,'open');assert.ok(reply.ok);
    return (reply.result as {id:string}).id;
  }));
  assert.equal(new Set(ids).size,4);
  assert.equal((await shell('e','open')).ok,false);
  assert.equal((await shell('b','read',ids[0])).ok,false);
  const pending=shell('a','read',ids[0],5000);
  assert.equal((await shell('a','read',ids[0])).ok,false);
  assert.equal((await shell('b','read',ids[1])).ok,true);
  host.takeControl(true);
  assert.equal((await pending).ok,false);
  assert.equal(killed,4);
  host.takeControl(false);
  assert.equal((await shell('a','read',ids[0])).ok,false);
});
