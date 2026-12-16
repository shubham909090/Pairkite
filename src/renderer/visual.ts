import type { HarborApi } from '../preload/preload';

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
export function initVisual(api:HarborApi) {
  const menu=el<HTMLSelectElement>('pick-source');
  const point=el<HTMLInputElement>('pick-point');
  const video=document.createElement('video');
  video.muted=true;
  let stream: MediaStream|undefined;
  let epoch=0;
  let last:HTMLCanvasElement|undefined;
  let recorder: MediaRecorder|undefined;
  function message(text=''){
    el('pick-status').hidden=!text;
    el('pick-status').textContent=text;
  }
  function reset(){
    epoch++;
    last=undefined;
    if(recorder?.state==='recording')recorder.stop();
    recorder=undefined;
    stream?.getTracks().forEach(t=>t.stop());
    stream=undefined;
    video.srcObject=null;
    menu.replaceChildren();
    point.checked=false;
    el('pick-options').hidden=el('pick-stop').hidden=true;
    el('pick-window').hidden=false;
    message();
  }
  const stop=()=>{reset(); void api.visual.stop();};
  api.visual.onEnded(reset);
  api.visual.onRunning(text=>{
    el('run-now').hidden=!text;
    el('run-now').textContent=text?'Running · '+text:'';
  });
  el('pick-window').onclick=async event=>{
    if(!event.isTrusted)return;
    reset();
    const current=epoch;
    el('pick-window').hidden=true;
    message('Finding windows…');
    try{
      const list=await api.visual.list();
      if(current!==epoch)return;
      message();
      if(!list.length)throw Error();
      for(const row of list)menu.add(new Option(row.label,row.token));
      point.disabled=!el<HTMLInputElement>('a-interact').checked;
      el('pick-options').hidden=false;
      menu.focus();
    }catch{
      if(current!==epoch)return;
      reset();
      message(!el<HTMLInputElement>('a-view').checked?'Turn on See your windows first.':'No windows available. Open an app and check screen recording permission.');
    }
  };
  el('pick-stop').onclick=el('pick-cancel').onclick=stop;
  el('pick-start').onclick=async event=>{
    if(!event.isTrusted||!menu.value)return;
    const current=epoch;
    el('pick-options').hidden=true;
    el('pick-stop').hidden=false;
    const label=menu.selectedOptions[0].text;
    let stage='selection';
    try {
      await api.visual.arm(menu.value,point.checked);
      if(current!==epoch)return;
      stage='permission';
      const media=await navigator.mediaDevices.getDisplayMedia({audio:false,video:{frameRate:{ideal:12,max:15},width:{max:1920},height:{max:1080}}});
      if(current!==epoch){media.getTracks().forEach(t=>t.stop());return;}
      stream=media;
      stage='window';
      const track=media.getVideoTracks()[0];
      if(!track||track.getSettings().displaySurface==='monitor')throw Error();
      track.onended=()=>{if(current===epoch)stop();};
      stage='playback';
      video.srcObject=media;
      await video.play();
      if(current!==epoch)return;
      await api.visual.started();
      if(current===epoch)message('Sharing · '+label);
    } catch(error) {
      if(current!==epoch)return;
      console.warn('Window capture stopped during '+stage+' ('+(error instanceof Error ? error.name : 'unknown')+').');
      reset();
      await api.visual.stop();
      if(epoch===current+1||epoch===current+2)message('Capture unavailable. Check screen recording permission and try again.');
    }
  };
  function frame(){
    if(!stream||video.readyState<2||!video.videoWidth||stream.getVideoTracks()[0].muted)throw Error();
    const c=document.createElement('canvas');
    const scale=Math.min(1,1440/video.videoWidth,1080/video.videoHeight);
    c.width=Math.round(video.videoWidth*scale);
    c.height=Math.round(video.videoHeight*scale);
    c.getContext('2d')!.drawImage(video,0,0,c.width,c.height);
    return c;
  }
  function same(before:HTMLCanvasElement,after:HTMLCanvasElement,x:number,y:number){
    if(before.width!==after.width||before.height!==after.height||x>=before.width||y>=before.height)return false;
    const region=(c:HTMLCanvasElement)=>c.getContext('2d')!.getImageData(x-20,y-20,41,41).data;
    const a=region(before),b=region(after);
    let changed=0;
    for(let i=0;i<a.length;i+=4)
      if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>36)changed++;
    return changed<34;
  }
  async function clip(seconds:number){
    if(!stream)throw Error();
    const r=recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8',videoBitsPerSecond:1_200_000});
    const blobs:Blob[]=[];
    await new Promise<void>((resolve,reject)=>{
      let bytes=0;
      const finish=()=>{if(r.state==='recording')r.stop();};
      const timer=setTimeout(finish,seconds*1000);
      r.ondataavailable=e=>{
        bytes+=e.data.size;
        if(bytes>4194304){finish();reject(Error());return;}
        blobs.push(e.data);
      };
      r.onerror=()=>{clearTimeout(timer);reject(Error());};
      r.onstop=()=>{clearTimeout(timer);resolve();};
      r.start(250);
    });
    return new Uint8Array(await new Blob(blobs).arrayBuffer());
  }
  api.visual.onTake(async req=>{
    const current=epoch;
    const previous=last;
    last=undefined;
    let result:unknown=null;
    try {
      if(req.action==='photo'){
        const c=frame();
        const blob=await new Promise<Blob|null>(resolve=>c.toBlob(resolve,'image/jpeg',0.8));
        if(!blob)throw Error();
        result={bytes:new Uint8Array(await blob.arrayBuffer()),width:c.width,height:c.height};
        if(current===epoch)last=c;
      }else if(req.action==='point'&&previous){
        result={match:same(previous,frame(),req.x,req.y)};
      }else if(req.action==='clip'){
        result={bytes:await clip(req.seconds)};
      }
    }catch{result=null;}
    if(current===epoch)await api.visual.deliver(req.id,result);
  });
}
