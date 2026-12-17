// Real 0.6.3 queue and format parser. All media is generated test content.
import {build} from 'esbuild';
import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,resolve} from 'node:path';
const original='3d3e76cb95b8e17ef6a9677dbb15405a9e6af3e3';
async function load(release){
  const out=await build({platform:'node',format:'esm',bundle:true,write:false,
    stdin:{contents:"export * from './src/main/videoStream';export * from './src/main/videoFormat'",resolveDir:process.cwd()},
    plugins:release?[{name:'baseline',setup(b){
      b.onLoad({filter:/\.ts$/},({path})=>({contents:execFileSync('git',['show',original+':'+relative(process.cwd(),path)]).toString(),loader:'ts',resolveDir:resolve(path,'..')}));
    }}]:[]});
  return import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
}
const electron=await load(true), lab=await load(false);
const root=mkdtempSync(join(tmpdir(),'zoop-transfer-'));
try{
  for(const ext of ['mp4','webm']){
    const file=join(root,'movie.'+ext);
    execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=960x540:rate=12','-t','4','-c:v',ext==='mp4'?'libx264':'libvpx','-b:v','1500k','-an',file]);
    const bytes=readFileSync(file);
    assert.ok(bytes.length>192*1024);
    for(const host of [electron,lab]){
      const begin={op:'visual',action:'beginVideo',...(ext==='mp4'?{format:'mp4'}:{})};
      const stream=new host.VideoStream((event,id)=>{
        if(event==='start'||event==='start-mp4'){
          assert.equal(event,ext==='mp4'?'start-mp4':'start');
          assert.ok(stream.push(id,'started'));
        }else if(event==='stop') assert.ok(stream.push(id,'done'));
      },()=>{});
      await assert.rejects(stream.run(begin));
      stream.allow(true);
      const {frame}=await stream.run(begin);
      assert.ok(stream.push(frame,bytes));
      const pull=index=>stream.run({op:'visual',action:'readVideo',frame,index});
      const first=await pull(0);
      stream.handoff(true);
      await assert.rejects(pull(1));
      stream.handoff(false);
      assert.deepEqual(await pull(0),first);
      await assert.rejects(pull(0));
      await stream.run({op:'visual',action:'endVideo',frame});
      const packets=[first];
      while(!packets.at(-1).done)packets.push(await pull(packets.length));
      const received=Buffer.concat(packets.map(p=>Buffer.from(p.data,'base64')));
      assert.deepEqual(received,bytes);
      assert.equal(electron.videoExtension(received),'.'+ext);
      assert.ok(stream.allowed);
      const again=await stream.run(begin);
      assert.notEqual(again.frame,frame);
      stream.handoff(true);
      stream.reset();
      stream.handoff(false);
      await assert.rejects(stream.run(begin));
      if(host===electron)writeFileSync(file+'.json',JSON.stringify(packets));
      console.log(host===electron?'Electron':'Lab',ext,packets.length,'packets, hold, resume, drain, restart and revocation passed');
    }
  }
  execFileSync('cargo',['test','--locked','--release','--manifest-path','rust/Cargo.toml','--bin','zoop','legacy_transfer','--','--ignored'],{env:{...process.env,ZOOP_TRANSFER:root},stdio:'inherit'});
}finally{rmSync(root,{recursive:true,force:true})}
