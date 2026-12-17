import {audioMux,type SoundPull} from './audioMux';
// The host sends bounded Annex B access units. Only the helper writes the MP4.
// Clock units on the wire are ms. No wall clock or encoder timebase enters history.
export class ActiveClock {
  private paused?:number;
  private held=0;
  constructor(private origin:number) {}
  hold(held:boolean, now:number) {
    if(held) this.paused ??= now;
    else if(this.paused!==undefined) {
      this.held+=now-this.paused;
      this.paused=undefined;
    }
  }
  elapsed(now:number) { return Math.max(0,Math.round((this.paused??now)-this.origin-this.held)); }
}

export function encodeMovie(source:HTMLCanvasElement, draw:()=>void,
  deliver:(data:string|Uint8Array)=>Promise<boolean>, limitMs=Infinity, readAudio?:SoundPull) {
  const canvas=document.createElement('canvas');
  const width=canvas.width=source.width+(source.width%2);
  const height=canvas.height=source.height+(source.height%2);
  const ctx=canvas.getContext('2d',{alpha:false})!;
  const clock=new ActiveClock(performance.now());
  let disposed=false,held=false,stopping=false,started=false;
  let last=-1, key=-2000;
  let timer:ReturnType<typeof setInterval>|undefined;
  let pending=Promise.resolve();
  let queued=0;
  function dispose(){
    disposed=true;
    clearInterval(timer);
    window.removeEventListener('zoop-frame',tick);
    mux?.close();
    if(encoder.state!=='closed')encoder.close();
    canvas.width=canvas.height=0;
  }
  function fail(){
    if(disposed)return;
    dispose();
    void deliver('failed').catch(()=>{});
  }
  function push(data:Uint8Array|string){
    const n=typeof data==='string'?0:data.length;
    queued+=n;
    if(queued>3*1024*1024){fail();return;}
    pending=pending.then(async()=>{
      if(!disposed && !await deliver(data))dispose();
      queued-=n;
    }).catch(fail);
  }
  function packet(kind:number,ms:number,chunk?:EncodedVideoChunk){
    const bytes=new Uint8Array(13+(chunk?.byteLength??0));
    const h=new DataView(bytes.buffer);
    h.setUint32(0,bytes.length-13);
    h.setUint32(4,ms);
    h.setUint8(8,kind);
    h.setUint16(9,width);
    h.setUint16(11,height);
    chunk?.copyTo(bytes.subarray(13));
    push(bytes);
  }
  const header:Uint8Array[]=[];
  const mux=readAudio?audioMux(width,height,readAudio,data=>{
    if(started)push(data);else header.push(data);
  },fail):undefined;
  const encoder=new VideoEncoder({
    error:fail,
    output(chunk,meta){
      if(disposed)return;
      if(!started){started=true;push('started');header.splice(0).forEach(push);}
      if(mux){try{mux.video(chunk,meta);}catch{fail();}return;}
      packet(chunk.type==='key'?1:0,chunk.timestamp/1000,chunk);
    }
  });
  function tick(){
    if(disposed||held||stopping||encoder.encodeQueueSize>=2)return;
    try{
      const t=last<0?0:Math.max(last+1,clock.elapsed(performance.now()));
      if(last>=0 && t-last<70 && t<limitMs)return;
      // An inactive WebView can deliver the clip timer late. Do not read
      // another source frame or stretch the final sample past the deadline.
      if(t>=limitMs){stop();return;}
      mux?.tick(t);
      draw();
      ctx.drawImage(source,0,0);
      const frame=new VideoFrame(canvas,{timestamp:t*1000,duration:83333});
      const keyFrame=t-key>=(mux?1000:2000);
      try{encoder.encode(frame,{keyFrame});}finally{frame.close();}
      if(keyFrame)key=t;
      last=t;
    }catch{fail();}
  }
  try {
    encoder.configure({codec:'avc1.42E028',width,height,bitrate:1_200_000,
      framerate:12, latencyMode:'realtime',avc:{format:mux?'avc':'annexb'}});
    // A native pulse keeps hidden WebViews moving despite clamped timers.
    window.addEventListener('zoop-frame',tick);
    timer=setInterval(tick,1000/12);
    tick();
  }catch(e){dispose();throw e;}
  function stop(){
    if(disposed||stopping)return;
    stopping=true;
    clearInterval(timer);
    window.removeEventListener('zoop-frame',tick);
    const end=Math.min(limitMs,Math.max(last+1,clock.elapsed(performance.now())));
    void encoder.flush().then(async()=>{
      if(disposed)return;
      if(mux)await mux.finish(end);else packet(2,end);
      push('done');
    }).catch(fail);
  }
  return {
    dispose,
    hold(pause:boolean){
      if(disposed||pause===held)return;
      held=pause;
      mux?.hold();
      clock.hold(pause,performance.now());
      if(!held){key=-2000;tick();}
    },
    stop
  };
}
