import {watchJPEG,widths,type WatchMessage} from '../shared/watch';

import {listenControl,validPCM} from '../shared/listen';

export function watchViewer(){
  const get=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
  const open=get<HTMLButtonElement>('watch-live');
  const dialog=get<HTMLDialogElement>('watch-viewer');
  const canvas=get<HTMLCanvasElement>('watch-frame');
  const note=get('watch-note');
  const error=get('watch-error');
  const listen=listenControl(get<HTMLButtonElement>('watch-sound')||document.createElement('button'));
  let audio=false;
  let send:((m:WatchMessage)=>void)|undefined;
  let timer:number|undefined;
  let sequence=0, waiting=0, epoch=0, level=1, busy=0, started=0;
  function close(reason=''){
    epoch++;listen.reset();
    waiting=0;
    window.clearTimeout(timer);
    canvas.width=canvas.height=0;
    canvas.hidden=true;
    if(dialog.open)dialog.close();
    error.textContent=reason;
    error.hidden=!reason;
  }
  function pull(){
    if(!dialog.open || !send || open.disabled || waiting)return;
    waiting=++sequence;
    started=performance.now();
    timer=window.setTimeout(()=>close('Live view timed out. Try again.'),5000);
    try{send({t:'watch',id:waiting,width:widths[level],...(audio&&listen.active?{listen:true}:{})});}
    catch{close('Live view unavailable.');}
  }
  function receive(message:Record<string,unknown>){
    if(!waiting || message.t!=='watched' || message.id!==waiting || !dialog.open)return;
    waiting=0;
    // Busy is a live reply. Back off while a command needs the link, without
    // retaining a misleading frozen desktop or closing the owner's share.
    if(message.error==='busy'){
      window.clearTimeout(timer);
      level=0;
      busy=Math.min(5,busy+1);
      if(busy===3){
        canvas.width=canvas.height=0;
        canvas.hidden=true;
        note.textContent='Waiting for the next frame…';
        note.hidden=false;
      }
      timer=window.setTimeout(pull,busy<3?250:busy<5?500:1000);
      return;
    }
    if(message.error==='unavailable' && level>0){
      level=0;
      window.clearTimeout(timer);
      timer=window.setTimeout(pull,250);
      return;
    }
    if(!watchJPEG(message.jpeg)){
      close(message.error==='off'?'Screen sharing stopped.':'Live view unavailable. Try again.');
      return;
    }
    busy=0;
    listen.receive(audio && message.sound===true,validPCM(message.pcm)?message.pcm:undefined);
    const token=epoch;
    const img=new Image();
    img.onerror=()=>{if(token===epoch)close('Could not display the screen.');};
    img.onload=()=>{
      if(token!==epoch || !dialog.open)return;
      if(img.naturalWidth>1280 || img.naturalHeight>1080){close('Unsupported image.');return;}
      if(canvas.width!==img.naturalWidth)canvas.width=img.naturalWidth;
      if(canvas.height!==img.naturalHeight)canvas.height=img.naturalHeight;
      canvas.getContext('2d')!.drawImage(img,0,0);
      note.hidden=true;
      canvas.hidden=false;
      const elapsed=performance.now()-started;
      if(elapsed>260 || img.src.length>108000)level=Math.max(0,level-1);
      else if(elapsed<125 && img.src.length<65000)level=Math.min(widths.length-1,level+1);
      window.clearTimeout(timer);
      timer=window.setTimeout(pull,Math.max(20,125-elapsed));
    };
    img.src='data:image/jpeg;base64,'+message.jpeg;
  }
  open.onclick=e=>{
    if(!e.isTrusted || open.disabled || !send || dialog.open)return;
    error.hidden=true;
    level=1;
    busy=0;
    note.textContent='Connecting…';
    note.hidden=false;
    dialog.showModal();
    pull();
  };
  get('watch-close').onclick=()=>close();
  dialog.oncancel=e=>{e.preventDefault();close();};
  dialog.onclose=()=>{if(!dialog.open && (waiting||canvas.width))close();};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)close();});
  return {
    connect(write:(m:WatchMessage)=>void,sound=false){close();audio=sound;send=write;open.hidden=false;open.disabled=true;},
    enable(shared:boolean){open.disabled=!send || !shared;if(!shared)close();},
    receive,
    disconnect(){close();open.hidden=true;send=undefined;}
  };
}
