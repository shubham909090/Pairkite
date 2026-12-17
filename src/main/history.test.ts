import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {History} from './history';
import {receiveCapture} from './receive';

test('local history survives restart, grants only one selected session and clears its media',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pairkite-history-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const h=new History(root);
  h.begin('Laptop','device-a');
  const first=h.current!;
  h.record(first,{op:'terminal',command:'private contents'},true,{exitCode:0,stdout:'private output'},12,'build');
  h.record(first,{op:'setValue',ref:'ref',text:'private field'},true);
  assert.throws(()=>h.allow(first,true));
  const frame='a'.repeat(32);
  for(const action of ['photo','clip'] as const){
    const data=Buffer.from(action==='photo'?'ffd8ff00':'1a45dfa3','hex').toString('base64');
    await receiveCapture({op:'visual',action},{frame,width:10,height:10,parts:1,data},()=>h.mediaDir(first),async()=>null,true);
  }
  h.end();
  assert.throws(()=>h.mediaDir(first));
  h.begin('Laptop','device-a');
  const second=h.current!;
  h.record(second,{op:'windows'},true);
  const abandoned=join(h.mediaDir(second),'Pairkite-'+first+'.webm.part');
  writeFileSync(abandoned,'incomplete');
  const archive=new History(root);
  assert.equal(existsSync(abandoned),false);
  assert.equal(archive.list().length,2);
  assert.equal(archive.read(second).session.interrupted,true);
  assert.throws(()=>archive.forAgent());
  archive.allow(first,true);
  const page=archive.forAgent();
  assert.equal(page.entries.length,2);
  assert.match(page.entries[0].text,/^build · Command/);
  assert.doesNotMatch(JSON.stringify(page),/private (contents|output|field)/);
  assert.equal(page.media.length,2);
  for(const file of page.media) assert.equal(readFileSync(archive.openFile(first,file.name)).length,4);
  assert.throws(()=>archive.openFile(first,'../session.json'));
  assert.throws(()=>archive.clear('..'));
  archive.allow(second,true);
  assert.equal(archive.forAgent().session.id,second);
  archive.revoke();
  assert.throws(()=>archive.forAgent());
  archive.allow(first,true);
  archive.clear(first);
  assert.throws(()=>archive.forAgent());
  assert.throws(()=>archive.read(first));
  assert.deepEqual(readdirSync(root),[second]);
  assert.ok(page.media.every(f=>!existsSync(f.path)));
  assert.equal(archive.read(second).entries[0].text,'Listed windows');
});

test('an interrupted clip cannot spill into a new session',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pairkite-transfer-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const h=new History(root);
  h.begin('First');
  const id=h.current!;
  const part={frame:'b'.repeat(32),data:Buffer.from('1a45dfa3','hex').toString('base64'),parts:2};
  await assert.rejects(receiveCapture({op:'visual',action:'clip'},part,()=>h.mediaDir(id),async()=>{
    h.begin('Second');
    return part;
  }),/Session closed/);
  assert.equal(h.read(id).media.length,0);
  assert.deepEqual(readdirSync(h.mediaDir(h.current)),['session.json']);
});
