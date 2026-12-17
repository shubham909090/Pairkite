// 24 kHz mono signed 16-bit PCM. Limit each pull to 400 ms of recent sound.
export function validPCM(data:unknown):data is string{
  if(typeof data!=='string'||!data.length||data.length>25600||data.length%4||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data))return false;
  return atob(data).length%2===0;
}

// This function is also embedded in the nonce-protected CLI viewer. Keep it
// self-contained and stop scheduled audio on hide, handoff, revoke or mute.
export function listenControl(button:HTMLButtonElement){
  let ctx:AudioContext|undefined, next=0, timer:number|undefined;
  function stop(){
    window.clearTimeout(timer);
    if(ctx)void ctx.close().catch(()=>{});
    ctx=undefined;next=0;
    button.textContent='Listen';
  }
  button.hidden=true;
  button.onclick=e=>{
    if(!e.isTrusted||button.hidden)return;
    if(ctx){stop();return;}
    try{
      const audio=ctx=new AudioContext();
      void audio.resume().catch(()=>{if(audio===ctx)stop();});
      button.textContent='Mute';
    }catch{stop();}
  };
  return {
    get active(){return !!ctx;},
    reset(){stop();button.hidden=true;},
    receive(available:boolean,pcm?:string){
      button.hidden=!available;
      if(!available){stop();return;}
      if(!ctx)return;
      window.clearTimeout(timer);
      timer=window.setTimeout(stop,1500);
      if(!pcm||pcm.length>25600)return;
      try{
        const raw=atob(pcm);
        if(!raw.length||raw.length%2)return;
        const audio=ctx,now=audio.currentTime;
        if(next-now>0.42)return;
        const buf=audio.createBuffer(1,raw.length/2,24000);
        const out=buf.getChannelData(0);
        for(let i=0;i<out.length;i++)out[i]=((raw.charCodeAt(2*i)|(raw.charCodeAt(2*i+1)<<8))<<16>>16)/32768;
        const src=audio.createBufferSource();
        src.buffer=buf;src.connect(audio.destination);
        if(next<=now)next=now+0.08;
        src.start(next);next+=buf.duration;
      }catch{stop();}
    }
  };
}
