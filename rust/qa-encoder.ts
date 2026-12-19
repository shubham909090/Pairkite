// A nonpersistent WKWebView runs the real renderer against a synthetic source.
// No display is enumerated. The mock supplies only blue, red and green frames.
import {watchViewer} from '../src/renderer/watch';
import {watchJPEG} from '../src/shared/watch';
import { initVisual } from '../src/renderer/visual';
import type { HarborApi } from '../src/preload/preload';
import { Media } from './media';

const report = (s:string)=>(window as any).webkit.messageHandlers.result.postMessage(s);
const canvas=document.querySelector('canvas')!;
const ctx=canvas.getContext('2d')!;
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function viewerTest(){
  const root=document.createElement('div');
  root.innerHTML='<button id="watch-live" hidden></button><span id="watch-error"></span><dialog id="watch-viewer"><canvas id="watch-frame" hidden></canvas><span id="watch-note"></span><button id="watch-close"></button></dialog>';
  document.body.append(root);
  const view=watchViewer(), requests:any[]=[];
  const open=root.querySelector('button')!;
  const frame=root.querySelector('canvas')!;
  const jpeg=canvas.toDataURL('image/jpeg').split(',')[1];
  view.connect(m=>requests.push(m));
  if(!open.disabled)throw Error('Enabled without share');
  for(let i=0;i<4;i++){
    view.enable(true);
    // Direct handler invocation simulates user activation in the offscreen fixture.
    open.onclick!.call(open,{isTrusted:true} as PointerEvent);
    const request=requests.at(-1);
    if(request?.t!=='watch'||request.width!==960)throw Error('Missing initial request');
    if(i===0){
      view.receive({t:'watched',id:request.id,error:'unavailable'});
      await delay(360);
      if(requests.at(-1).width!==640)throw Error('No fallback');
    }
    const id=requests.at(-1).id;
    view.receive({t:'watched',id,jpeg});
    if(i!==2){
      for(let j=0;j<50&&frame.hidden;j++)await delay(10);
      if(frame.hidden||frame.width!==960)throw Error('No decoded frame');
    }
    if(i===0)document.getElementById('watch-close')!.click();
    else if(i===3)view.disconnect();
    else view.enable(false);
    const count=requests.length;
    view.receive({t:'watched',id,jpeg});
    await delay(220);
    if(requests.length!==count||frame.width||!frame.hidden)throw Error('Late frame or request');
  }
  if(!open.hidden)throw Error('Viewer still available');
}
async function test(){
  await viewerTest();
  for(const id of ['a-share','a-audio','a-audio-row','a-mic','a-mic-row','a-video','a-view','video-label','video-control','video-result','pick-status','owner-note','a-screen-permission']){
    const el=document.createElement('input');
    el.id=id;
    el.hidden=true;
    document.body.append(el);
  }
  let sourceMs=0, pulls=0;
  let phase=0, draws=0, started=0;
  let video:(event:any)=>void, take:(event:any)=>void, hold:(value:boolean)=>void, end:()=>void;
  const bridge=new Media((channel,event:any)=>{
    if(channel==='visual:video'){
      if(event.action==='start')started=performance.now();
      video(event);
    }else if(channel==='visual:take')take(event);
    else throw Error(channel);
  },()=>{});
  const audio=!!(window as any).testSound;
  let reads=0;
  let permitted=false;
  const begin=initVisual({
    config:async()=>({platform:'darwin'}),
    accessibility:{screen:async()=>permitted?'granted':'unknown'},
    visual:{
    onVideo:(fn:typeof video)=>video=fn,
    onTake:(fn:typeof take)=>take=fn,
    onHold:(fn:typeof hold)=>hold=fn,
    onEnded:(fn:typeof end)=>end=fn,
    onStatus:()=>{},onRunning:()=>{},started:async()=>{},
    arm:async()=>{
      if(!permitted)throw Error('Screen Recording permission is required');
      return {width:960,height:540,tiles:[{},{}]};
    },
    micPermission:async()=>{if(!audio)throw Error('Unexpected microphone request');},
    sources:async(computer:boolean,mic:boolean)=>{
      if(computer||!mic)throw Error('Unexpected sources');
      bridge.sources(mic);
    },
    nativeAudio:async(live:boolean)=>{
      if(!audio||phase===1)throw Error('Private audio');
      if(live)reads++;
      const tone=Int16Array.from({length:live?2400:9600},(_,i)=>Math.sin(i*0.12)*12000);
      return {rate:live?24000:48000,pcm:btoa(String.fromCharCode(...new Uint8Array(tone.buffer)))};
    },
    nativeWatch:async()=>{
      pulls++;
      const jpeg=canvas.toDataURL('image/jpeg').split(',')[1];
      await delay(12);
      return jpeg;
    },
    nativeFrame:async()=>{
      const t=performance.now();
      ctx.fillStyle=['#0000ff','#ff0000','#00ff00'][phase];
      ctx.fillRect(0,0,960,540);
      ctx.fillStyle='white';
      ctx.fillText(String(++draws),40,40);
      const frame=canvas.toDataURL('image/jpeg',0.85).split(',')[1];
      sourceMs+=performance.now()-t;
      return frame;
    },
    videoData:async(id:string,data:unknown)=>bridge.push(id,data),
    deliver:async(id:string,data:unknown)=>bridge.deliver(id,data),
    allowVideo:async(on:boolean,enabled:boolean)=>bridge.allow(on,enabled),
    stop:async()=>bridge.stop()
  }} as unknown as HarborApi);
  const handoff=(state:boolean)=>{bridge.hold(state);hold(state);};
  const start=()=>bridge.run({action:'beginVideo',format:'mp4',avcSamples:true});
  if(await begin.watch(960)||pulls)throw Error('Watch before sharing');
  const permission=document.getElementById('a-screen-permission')!;
  for(const record of [false,true]){
    await begin(record);
    end!(); // late acknowledgement from visual:stop
    if(!!draws || permission.hidden ||
       ['a-share','a-video'].some(id=>(document.getElementById(id) as HTMLInputElement).checked))
      throw Error('Missing permission must leave both switches off with visible guidance');
  }
  permitted=true;
  await begin(true,false,audio);
  if(!permission.hidden || !draws)throw Error('Screen permission retry failed');
  if(audio){
    if((await begin.watchSound(false)).pcm || reads)throw Error('Muted audio leak');
    if(!(await begin.watchSound(true)).pcm)throw Error('No authorized audio');
    const clip=await bridge.run({action:'clip',format:'mp4',avcSamples:true,seconds:2}) as any;
    if(clip.format!=='mp4'||clip.parts!==1)throw Error('Missing MP4');
    report('clip:'+clip.data);
  }
  if(!watchJPEG(await begin.watch(960)))throw Error('No live frame');
  const first=await start() as {frame:string};
  await delay(7000);
  if(audio && !(await begin.watchSound(true)).pcm)throw Error('No audio while recording');
  const pending=begin.watch(960);
  handoff(true);
  if(await pending || await begin.watch(960) || pulls!==2)throw Error('Watch during private interval');
  const paused=performance.now(), count=draws;
  phase=1;
  if((await begin.watchSound(true)).sound)throw Error('Audio while held');
  await delay(1150);
  if(draws!==count)throw Error('Draw during private interval');
  phase=2;
  handoff(false);
  const resumed=performance.now();
  await delay(7000);
  if(!watchJPEG(await begin.watch(960)))throw Error('Watch failed after handback');
  const duration=performance.now()-resumed+paused-started;
  const wall=performance.now()-started;
  await bridge.run({action:'endVideo',frame:first.frame});
  for(let index=0;;index++){
    const packet=await bridge.run({action:'readVideo',frame:first.frame,index}) as {data:string;done:boolean;clean?:boolean};
    if(packet.data)report(packet.data);
    if(packet.done){
      if(!packet.clean)throw Error('Clean drain not acknowledged');
      break;
    }
  }
  const firstDraws=draws,sourceTimeMs=sourceMs;
  const second=await start() as {frame:string};
  if(first.frame===second.frame)throw Error('Frame reused');
  handoff(true);
  bridge.allow(false);
  handoff(false);
  await start().then(()=>{throw Error('Revocation lost')},()=>{});
  await delay(200);
  if(!audio){
  const short=await bridge.run({action:'clip',format:'mp4',avcSamples:true,seconds:2}) as {data:string;parts:number;format:string};
  if(short.format!=='avc1'||short.parts!==1)throw Error('Unexpected short clip');
  report('clip:'+short.data);
  }
  end!();
  if(await begin.watch(960)||Number(pulls)!==3)throw Error('Watch after revoke');
  bridge.stop();
  report('done:'+JSON.stringify({viewerCycles:4,watchPulls:pulls,draws:firstDraws,sourceTimeMs,duration,wall,secondStart:true,revokedDuringHold:true}));
}
void test().catch(e=>report(String(e)));
