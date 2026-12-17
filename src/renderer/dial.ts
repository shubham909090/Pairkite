import type { DataConnection } from 'peerjs';
import type { HarborApi } from '../preload/preload';

// Race only while dialing. Never migrate an active session or replay a frame.
// The helper chooses the first working channel. The host follows its first
// application frame, so asymmetric ICE events can't split the two peers.
export function dial(conn:DataConnection, role:'host'|'helper', id:string, bridge:HarborApi['internet'],onFallback?:()=>void){
  const events=new EventTarget();
  const emit=(name:string,detail?:unknown)=>events.dispatchEvent(new CustomEvent(name,{detail}));
  let selected:'direct'|'internet'|undefined;
  let closed=false,started=false,failed=false,lost=false;
  let proof='',route='';
  let queued=0;
  const timer=setTimeout(start,role==='host'?2100:3700);
  const off=bridge.listen(e=>{
    if(e.id!==id||closed||selected==='direct')return;
    if(e.closed){
      failed=true;
      if(selected||lost)finish();
    }else if(e.transcript){
      proof=e.transcript;
      route=e.route??'iroh';
      if(role==='helper')choose('internet');
    }else if(e.data&&proof){
      choose('internet');
      if(selected==='internet')emit('data',e.data);
    }
  });
  function start(){
    if(started||selected||closed)return;
    started=true;
    onFallback?.();
    void bridge.start(role,id).catch(()=>false).then(ok=>{
      if(!ok){failed=true;if(lost&&!selected)finish()}
    });
  }
  function finish(flush=false){
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    off();
    if(started){
      const stop=()=>void bridge.close(id).catch(()=>{});
      if(flush)setTimeout(stop,250);else stop();
    }
    try{conn.close({flush})}finally{emit('close')}
  }
  function choose(path:'direct'|'internet'){
    if(closed||selected)return;
    selected=path;
    clearTimeout(timer);
    if(path==='direct'){
      off();
      if(started)void bridge.close(id).catch(()=>{});
    }else conn.close();
    if(typeof document!=='undefined')document.documentElement.dataset.transport=path==='direct'?'webrtc':route;
    emit('open');
  }
  function directGone(){
    if(closed||selected==='internet')return;
    lost=true;
    if(selected||failed)finish();
    else if(role==='host')start();
  }
  conn.on('close',directGone);
  conn.on('error',directGone);
  conn.on('iceStateChanged',state=>{
    if(selected==='direct')emit('iceStateChanged',state);
    else if(state==='failed'||state==='closed')directGone();
  });
  conn.on('open',()=>{if(role==='helper')choose('direct')});
  conn.on('data',data=>{
    if(!closed&&role==='host'&&!lost)choose('direct');
    if(!closed&&selected==='direct')emit('data',data);
  });
  return {
    get bufferedAmount(){return selected==='direct'?conn.dataChannel?.bufferedAmount??0:queued;},
    get open(){return !!selected&&!closed},
    get peerConnection(){return conn.peerConnection},
    get internetTranscript(){return selected==='internet'?proof:undefined},
    on(name:string,fn:(v:any)=>void){events.addEventListener(name,e=>fn((e as CustomEvent).detail))},
    close(options?:{flush:boolean}){finish(options?.flush)},
    send(frame:string){
      if(closed)return;
      if(selected==='internet'){
        const bytes=new TextEncoder().encode(frame).length;
        queued+=bytes;
        void bridge.write(id,frame).catch(()=>finish()).finally(()=>{queued-=bytes;});
      }
      else if(selected==='direct')conn.send(frame);
    }
  };
}
