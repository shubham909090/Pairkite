import {createHash} from 'node:crypto';
import {ParcelSink} from '../main/parcel';
import {mkdtempSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FileExchange,type Parcel} from './fileExchange';

test('attended handoff uses one bounded part per pull, waits for Save and checks bytes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zoop-file-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sink=new ParcelSink();
  const data=Buffer.alloc(5_000_001,91);
  const outgoing:Parcel[]=[],incoming:Parcel[]=[];
  const sent:string[]=[];
  const a=new FileExchange(m=>outgoing.push(m),async()=>assert.fail(),note=>sent.push(note));
  const received:string[]=[];
  let saved:Buffer|undefined;
  const b=new FileExchange(m=>incoming.push(m),async x=>{const name=sink.write(x,'turn',dir);if(name)saved=readFileSync(join(dir,name));return name},note=>received.push(note));
  a.enable(true);b.enable(true);
  await a.offer(new File([data],'test.txt'));
  await b.receive(outgoing.shift()!);
  assert.equal(incoming.length,0);
  b.accept();
  for(let i=0;i<Math.ceil(data.length/196608);i++){
    assert.ok(incoming.length>=1&&incoming.length<=4);
    await a.receive(incoming.shift()!);
    const packet=outgoing.shift()!;
    assert.ok(packet.data!.length<=262144);
    await b.receive(packet);
  }
  await a.receive(incoming.shift()!);
  assert.deepEqual(saved,data);
  const digest=createHash('sha256').update(data).digest('hex');
  assert.ok(sent.some(note=>note.includes(digest)));
  assert.ok(received.at(-1)?.includes(digest));
  assert.match(sent.at(-1)!,/saved/);
});
test('handoff drops late picks, modified data, and files from an earlier turn',async()=>{
  const q:Parcel[]=[];
  const p=new FileExchange(m=>q.push(m),async()=>{throw Error('invalid')},()=>{});
  p.enable(true);
  const file=new File(['hello'],'small');
  const pick=p.offer(file);
  p.enable(false);
  await pick;
  assert.equal(q.length,0);
  p.enable(true);
  await p.offer(file);
  const offer=q.shift()!;
  p.enable(true);
  await p.receive(offer);
  p.accept();
  const bad={...q.shift()!,kind:'data',data:btoa('h3llo')};
  await p.receive(bad);
  assert.equal(q.shift()?.kind,'cancel');
  await p.receive(offer);
  p.accept();
  p.enable(false);
  await p.receive({...bad,data:btoa('hello')});
  assert.equal(q.length,1);
});


test('a changed digest leaves neither a published file nor a partial download', t=>{
  const dir=mkdtempSync(join(tmpdir(),'zoop-invalid-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sink=new ParcelSink();
  const packet={id:crypto.randomUUID(),size:4,offset:0,digest:Buffer.alloc(32).toString('base64'),data:btoa('test')};
  assert.throws(()=>sink.write(packet,'turn',dir),/File changed/);
  assert.deepEqual(readdirSync(dir),[]);
});
