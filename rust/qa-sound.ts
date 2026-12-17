// Offscreen synthetic tone. No desktop capture, microphone or OS loopback.
import {encodeMovie} from '../src/renderer/avc';
const post=(s:string)=>(window as any).webkit.messageHandlers.result.postMessage(s);
const canvas=document.querySelector('canvas')!;
const ctx=canvas.getContext('2d')!;
let sample=0,held=false,reads=0;
const data=(bytes:Uint8Array)=>{
  let s='';
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
};
const movie=encodeMovie(canvas,()=>{
  ctx.fillStyle=held?'red':'green';
  ctx.fillRect(0,0,960,540);
},async d=>{
  if(d==='done')post('done:'+reads);
  else if(d==='failed')post('encoder failed');
  else if(typeof d!=='string')post(data(d));
  return true;
},3500,async()=>{
  if(held)throw Error('read while held');
  ++reads;
  const samples=Int16Array.from({length:9600},()=>Math.sin(2*Math.PI*440*sample++/48000)*15000);
  return {rate:48000,pcm:data(new Uint8Array(samples.buffer))};
});
setTimeout(()=>{held=true;movie.hold(true);},1150);
setTimeout(()=>{held=false;movie.hold(false);},1800);
