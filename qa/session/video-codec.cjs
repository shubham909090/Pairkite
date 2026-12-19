// node --require tsx/cjs qa/session/video-codec.cjs
// A synthetic canvas is the only source. The desktop capture handler denies
// all real requests. Nothing touches the installed app or its profile.
const {mkdtempSync,writeFileSync,rmSync,readFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {buildSync}=require('esbuild');
const {videoExtension}=require('../../src/main/videoFormat');

async function exercise(){
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const source=document.createElement('canvas');
  source.width=641;source.height=359;
  const context=source.getContext('2d');
  let colour='red';
  const draw=setInterval(()=>{context.fillStyle=colour;context.fillRect(0,0,641,359);},50);
  const audio=new AudioContext();
  await audio.resume();
  const tone=frequency=>{
    const osc=audio.createOscillator(),dest=audio.createMediaStreamDestination();
    osc.frequency.value=frequency;
    osc.connect(dest);osc.start();
    return dest.stream;
  };
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async options=>{
    const image=source.captureStream(12);
    if(options.audio)image.addTrack(tone(440).getAudioTracks()[0]);
    return image;
  }});
  Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>tone(660)});
  let hold,signal,ended,clip;
  let chunks=[],done;
  const begin=Zoop.initVisual({visual:{
    watchEpoch:async()=>1,
    armSound:async()=>{},armMic:async()=>{},watchEpoch:async()=>1,onStatus(){},onRunning(){},onHold(fn){hold=fn;},onVideo(fn){signal=fn;},
    onEnded(fn){ended=fn;},onTake(fn){clip=fn;},
    arm:async()=>({width:641,height:359,tiles:[{x:0,width:641,height:359}]}),
    started:async()=>{},stop:async()=>{},allowVideo:async()=>{},
    videoData:async(_,data)=>{
      if(data==='failed')throw Error('Video failed');
      if(data==='done')done();
      if(data instanceof Uint8Array)chunks.push(data);
      return true;
    },
    deliver:async(_,data)=>{chunks.push(data.bytes);}
  }});
  await begin(true,true,true);
  await begin.watchSound(true);
  await delay(260);
  if(!(await begin.watchSound(true)).pcm)throw Error('No live mix');
  if((await begin.watchSound(false)).pcm)throw Error('Muted live mix');
  const results=[];
  function save(id){
    const size=chunks.reduce((n,b)=>n+b.length,0);
    const bytes=new Uint8Array(size);
    let offset=0;
    for(const b of chunks){bytes.set(b,offset);offset+=b.length;}
    results.push({id,data:bytes.toBase64()});
    chunks=[];
  }
  for(const [id,action] of [['native','start-mp4'],['legacy','start']]){
    if(!document.getElementById('a-video').checked)throw Error('Lost recording consent');
    const completion=new Promise(resolve=>{done=resolve;});
    signal({id,action});
    await delay(1400);
    if(id==='native'){
      const jpeg=await begin.watch(640);
      if(!jpeg || !Zoop.watchJPEG(jpeg))throw Error('Invalid live frame');
      hold(true);colour='lime';
      if((await begin.watchSound(true)).pcm||await begin.watch(640))throw Error('Live frame during takeover');
      await delay(1200);
      colour='blue';await delay(100);hold(false);await delay(1500);
    }
    signal({id,action:'stop'});
    await completion;
    signal({id,action:'finished'});
    if(id==='native'){
      // Exercise Chromium playback and the same time seek used by History.
      const video=document.createElement('video');
      const url=URL.createObjectURL(new Blob(chunks));
      video.muted=true;
      try{
        await new Promise((resolve,reject)=>{
          video.onloadedmetadata=resolve;
          video.onerror=()=>reject(Error('Cannot play recording'));
          video.src=url;
        });
        await new Promise(resolve=>{video.onseeked=resolve;video.currentTime=2.1;});
        const check=document.createElement('canvas').getContext('2d');
        check.drawImage(video,0,0,1,1);
        if(check.getImageData(0,0,1,1).data[2]<175)throw Error('Seek missed the resumed footage');
      }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
    }
    save(id);
  }
  await clip({id:'clip',action:'clip',format:'mp4',seconds:1});
  save('clip');
  ended();
  if(await begin.watch(640))throw Error('Live frame after revocation');
  clearInterval(draw);
  return results;
}

async function main(){
  const {app,BrowserWindow}=require('electron');
  app.dock?.hide();
  await app.whenReady();
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,partition:'memory',backgroundThrottling:false}});
  w.webContents.session.setDisplayMediaRequestHandler((_,done)=>done(null));
  await w.loadFile(join(__dirname,'fixture.html'));
  const files=await w.webContents.executeJavaScript('('+exercise.toString()+')()');
  for(const {id,data} of files)writeFileSync(join(__dirname,id),Buffer.from(data,'base64'));
  app.exit(0);
}

{
  const dir=mkdtempSync(join(tmpdir(),'zoop-codec-'));
  try{
    const ids=['a-share','a-audio','a-audio-row','a-mic','a-mic-row','a-video','a-view','a-screen-settings','video-label','video-control','video-result','owner-note','a-screen-permission','pick-status'];
    writeFileSync(join(dir,'fixture.html'),ids.map(id=>'<input hidden type="checkbox" id="'+id+'">').join('')+'<script src="visual.js"></script>');
    buildSync({stdin:{contents:"export {initVisual} from './src/renderer/visual'; export {watchJPEG} from './src/shared/watch';",resolveDir:process.cwd()},bundle:true,globalName:'Zoop',outfile:join(dir,'visual.js')});
    const script=join(dir,'probe.cjs');
    writeFileSync(script,[
      "const {writeFileSync}=require('node:fs'),{join}=require('node:path');",
      exercise.toString(),main.toString(),
      "main().catch(e=>{console.error(e);require('electron').app.exit(1);});"
    ].join('\n'));
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const run=spawnSync(require('electron'),['--user-data-dir='+join(dir,'profile'),'--use-mock-keychain',script],{env,timeout:22000,stdio:'inherit'});
    assert.equal(run.status,0);
    for(const id of ['native','legacy','clip']){
      const path=join(dir,id);
      const probe=spawnSync('ffprobe',['-v','error','-select_streams','a','-show_entries','stream=codec_name',path]);
      assert.match(probe.stdout.toString(),/aac|opus/);
      const format=videoExtension(readFileSync(path));
      if(id==='legacy')assert.equal(format,'.webm');
      // FFmpeg is an optional QA dependency only. Downsample each frame to one RGB pixel.
      const frames=spawnSync('ffmpeg',['-v','error','-i',path,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
      assert.equal(frames.status,0,frames.stderr?.toString()||'Install ffmpeg for this test.');
      const pixels=frames.stdout;
      assert.ok(pixels.length>=18);
      if(id==='native'){
        assert.ok(pixels[0]>180 && pixels.at(-1)>180);
        for(let i=1;i<pixels.length;i+=3)assert.ok(pixels[i]<60,'Paused green frame leaked');
      }
      console.log(id,format,pixels.length/3,'frames');
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
}
