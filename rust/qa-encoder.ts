// A nonpersistent WKWebView runs the real renderer against a synthetic source.
// No display is enumerated. The mock supplies only blue, red and green frames.
import { initVisual } from '../src/renderer/visual';
import type { HarborApi } from '../src/preload/preload';
import { Media } from './media';

const report = (s:string)=>(window as any).webkit.messageHandlers.result.postMessage(s);
const canvas=document.querySelector('canvas')!;
const ctx=canvas.getContext('2d')!;
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function test(){
  for(const id of ['a-share','a-video','a-view','video-label','video-control','video-result','pick-status','owner-note']){
    const el=document.createElement('input');
    el.id=id;
    el.hidden=true;
    document.body.append(el);
  }
  let sourceMs=0;
  let phase=0, draws=0, started=0;
  let video:(event:any)=>void, take:(event:any)=>void, hold:(value:boolean)=>void, end:()=>void;
  const bridge=new Media((channel,event:any)=>{
    if(channel==='visual:video'){
      if(event.action==='start')started=performance.now();
      video(event);
    }else if(channel==='visual:take')take(event);
    else throw Error(channel);
  },()=>{});
  const begin=initVisual({visual:{
    onVideo:(fn:typeof video)=>video=fn,
    onTake:(fn:typeof take)=>take=fn,
    onHold:(fn:typeof hold)=>hold=fn,
    onEnded:(fn:typeof end)=>end=fn,
    onStatus:()=>{},onRunning:()=>{},started:async()=>{},
    arm:async()=>({width:960,height:540,tiles:[{},{}]}),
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
    allowVideo:async(on:boolean)=>bridge.allow(on),
    stop:async()=>bridge.stop()
  }} as unknown as HarborApi);
  const handoff=(state:boolean)=>{bridge.hold(state);hold(state);};
  const start=()=>bridge.run({action:'beginVideo',format:'mp4',avcSamples:true});
  await begin(true);
  const first=await start() as {frame:string};
  await delay(7000);
  handoff(true);
  const paused=performance.now(), count=draws;
  phase=1;
  await delay(1150);
  if(draws!==count)throw Error('Draw during private interval');
  phase=2;
  handoff(false);
  const resumed=performance.now();
  await delay(7000);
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
  const short=await bridge.run({action:'clip',format:'mp4',avcSamples:true,seconds:2}) as {data:string;parts:number;format:string};
  if(short.format!=='avc1'||short.parts!==1)throw Error('Unexpected short clip');
  report('clip:'+short.data);
  end!();
  bridge.stop();
  report('done:'+JSON.stringify({draws:firstDraws,sourceTimeMs,duration,wall,secondStart:true,revokedDuringHold:true}));
}
void test().catch(e=>report(String(e)));
