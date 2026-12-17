import type {HarborApi} from '../preload/preload';
import type {HistoryPage,Summary} from '../main/history';

function make<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls=''){
  const el=document.createElement(tag);
  el.textContent=text;
  el.className=cls;
  return el;
}
const time=(at:number)=>new Date(at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});
const date=(at:number)=>new Date(at).toLocaleDateString([], {weekday:'short',day:'numeric',month:'short',year:'numeric'});

function size(bytes:number){
  const units=['B','KB','MB','GB','TB'];
  let index=0;
  while(bytes>=1000 && index<units.length-1){bytes/=1000;index++;}
  return Number(bytes.toFixed(bytes<10?1:0))+' '+units[index];
}

export function historyView(api:HarborApi){
  const list=document.getElementById('history-list')!;
  const error=document.getElementById('history-error')!;
  const tools=document.getElementById('history-tools')!;
  let recordings=false;
  let current='';
  let player:HTMLVideoElement|undefined;
  function unload(){
    if(!player)return;
    player.pause();
    if(player.src.startsWith('blob:'))URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    player.load();
    player=undefined;
  }
  let timer:number|undefined;
  let version=0;
  const anchor=()=>{document.querySelector('main')!.scrollTop=0;};
  function button(label:string,fn:()=>Promise<void>,cls='link'){
    const b=make('button',label,cls);
    b.onclick=async event=>{
      if(!event.isTrusted)return;
      error.textContent='';
      b.disabled=true;
      try{await fn();}catch{error.textContent='Couldn’t open or change this session. Please try again.';}
      finally{b.disabled=false;}
    };
    return b;
  }
  function close(){
    unload();version++;current='';clearTimeout(timer);
    tools.replaceChildren();list.replaceChildren();error.textContent='';
  }
  function folder(id?:string){
    return button(id==='cli'?'CLI folder':'Open folder',()=>api.history.folder(id),'secondary');
  }
  function deletion(s:Summary,token:number,actions:HTMLElement,detail=false){
    const clear=button(detail?'Clear history':'Clear',async()=>{
      actions.hidden=true;confirm.hidden=false;cancel.focus();
    },'link remove');
    if(!detail)clear.setAttribute('aria-label','Clear visit on '+date(s.started)+' at '+time(s.started));
    const confirm=make('div','','history-actions history-confirm');
    const cancel=button('Cancel',async()=>{confirm.hidden=true;actions.hidden=false;clear.focus();},'secondary');
    confirm.hidden=true;
    const question=make('span');
    question.append(make('strong',date(s.started)+' · '+time(s.started)),make('br'),
      'Delete this visit, its recordings, screenshots and activity?');
    confirm.append(question,cancel,button('Delete',async()=>{
      unload();
      await api.history.clear(s.id);
      if(token===version)await home(recordings);
    },'danger'));
    return {clear,confirm};
  }
  function mediaRow(id:string,file:{name:string;at:number},open:HTMLButtonElement,token:number){
    const row=make('div','','history-row media-row');
    const reveal=button('Show file',async()=>{await api.history.reveal(id,file.name);});
    row.append(open,reveal);
    if(!/\.(mp4|webm)$/.test(file.name))return row;
    const remove=button('Delete recording',async()=>{
      const cancel=button('Cancel',async()=>{row.replaceChildren(open,reveal,remove);remove.focus();},'secondary');
      const confirm=button('Delete',async()=>{
        if(token!==version || !row.isConnected)return;
        cancel.disabled=true;
        unload();
        try{
          await api.history.deleteRecording(id,file.name);
          if(token!==version)return;
          if(!current)return await home(recordings);
          const page=await api.history.read(id);
          if(token===version)render(page);
        }finally{cancel.disabled=false;}
      },'danger');
      const prompt=make('span');
      prompt.append(make('strong','Delete the '+time(file.at)+' video?'),make('br'),'Everything else in this visit stays.');
      row.replaceChildren(prompt,cancel,confirm);
      cancel.focus();
    },'link remove');
    row.append(remove);
    return row;
  }
  async function home(onlyVideos=false){
    close();
    recordings=onlyVideos;
    const token=version;
    anchor();
    try{
      const {visits,cli}=await api.history.library();
      if(token!==version)return;
      const filters=make('div','','history-filters');
      const all=button('All visits',async()=>display(false),'');
      const movies=button('Recordings',async()=>display(true),'');
      filters.setAttribute('role','group');
      filters.setAttribute('aria-label','Show in history');
      filters.append(all,movies);
      tools.append(filters);
      if(cli)tools.append(folder('cli'));
      tools.append(folder());
      const showVisit=async(id:string,video?:string)=>{
        const page=await api.history.read(id);
        if(version!==token)return;
        const play=render(page);
        if(video)await play(video);
      };
      function display(only:boolean){
        recordings=only;
        all.setAttribute('aria-pressed',String(!only));
        movies.setAttribute('aria-pressed',String(only));
        list.replaceChildren();
        const groups=new Map<string,HTMLElement>();
        for(const r of visits){
          const count=r.videos.length;
          if(only && !count)continue;
          let device=groups.get(r.device);
          if(!device){
            device=make('div','','history-group');
            device.append(make('h2',r.device==='local'?'This computer':r.name+' · '+r.device.slice(0,4).toUpperCase()));
            list.append(device);
            groups.set(r.device,device);
          }
          const visit=make('div','','history-visit');
          const actions=make('div','','visit-actions');
          const b=button('',()=>showVisit(r.id),'history-row');
          const range=time(r.started)+(r.ended?' – '+time(r.ended):' · Interrupted');
          const stats=[date(r.started),count?count+(count===1?' video':' videos'):'',r.bytes?size(r.bytes):''].filter(Boolean);
          b.append(make('span',stats.join(' · ')),make('span',range+'  ›','muted'));
          actions.append(b);
          visit.append(actions);
          if(!only){
            const {clear,confirm}=deletion(r,token,actions);
            actions.append(clear);
            visit.append(confirm);
          }
          if(only)for(const video of r.videos){
            const play=button('Play video',()=>showVisit(r.id,video.name));
            play.append(make('span',time(video.at)+' · '+size(video.bytes),'muted'));
            visit.append(mediaRow(r.id,video,play,token));
          }
          device.append(visit);
        }
        if(!groups.size)list.append(make('p',only?'No recordings saved yet.':'Your past visits will appear here.','history-empty'));
      }
      display(onlyVideos);
    }catch{if(token===version)error.textContent='Couldn’t load local history.';}
  }
  function render(page:HistoryPage){
    unload();
    const token=++version;
    const {session:s,sharedUntil}=page;
    current=s.id;
    tools.replaceChildren();
    clearTimeout(timer);
    list.replaceChildren();
    anchor();
    const top=make('div','','history-group');
    top.append(make('h2',s.device==='local'?'This computer':s.name+' · '+s.device.slice(0,4).toUpperCase()),make('p',date(s.started)+' · '+time(s.started),'muted'));
    const shared=sharedUntil>Date.now();
    const update=async(on:boolean)=>{
      const next=await api.history.allow(s.id,on);
      if(version===token)render(next);
    };
    const access=button(shared?'Stop sharing':'Share with agent',()=>update(!shared),shared?'secondary':'primary');
    const actions=make('div','','history-actions');
    const {clear,confirm}=deletion(s,token,actions,true);
    actions.append(access,folder(s.id),clear);
    top.append(actions,confirm,make('p',shared?'Shared until '+time(sharedUntil)+' · Ask your agent to use local_history.':'Give local agents access to this session and its files for 30 minutes.','small muted'));
    list.append(top);
    if(shared)timer=window.setTimeout(()=>{if(token===version)render({...page,sharedUntil:0});},Math.max(0,sharedUntil-Date.now()));
    const files=make('div','','history-group'),events=make('div','','history-group');
    const more=make('div');
    const preview=make('div','','history-video');
    preview.hidden=true;
    list.append(preview,files,events,more);
    const play=async(name:string,offsetMs=0)=>{
      const url=await api.history.play(s.id,name);
      if(token!==version){if(url.startsWith('blob:'))URL.revokeObjectURL(url);return;}
      unload();
      const video=player=make('video');
      video.controls=true;
      video.muted=false;
      if(offsetMs>0)video.onloadedmetadata=()=>{
        if(player!==video)return;
        const limit=Number.isFinite(video.duration)?Math.max(0,video.duration-0.1):Infinity;
        video.currentTime=Math.min(limit,offsetMs/1000);
      };
      video.src=url;
      video.onerror=()=>{if(video===player)error.textContent='Unable to play this video. Choose Show file to open it elsewhere.'};
      const speeds=make('div','','history-actions');
      const speed=make('select');
      speed.setAttribute('aria-label','Playback speed');
      for(const rate of [0.5,1,1.5,2,4])speed.add(new Option(rate+'×',String(rate),rate===1,rate===1));
      speed.onchange=()=>{video.playbackRate=Number(speed.value);};
      speeds.append(speed,button('Close video',async()=>{unload();preview.hidden=true;preview.replaceChildren();}));
      preview.replaceChildren(video,speeds);
      preview.hidden=false;
      preview.scrollIntoView({block:'nearest'});
      await video.play();
    };
    files.hidden=true;
    events.append(make('h2','Activity'));
    function append(p:HistoryPage){
      if(p.media.length && files.hidden){files.hidden=false;files.append(make('h2','Captures'));}
      for(const file of p.media){
        const open=button('',async()=>{
          if(/\.(webm|mp4)$/.test(file.name))return play(file.name);
          if(await api.history.open(s.id,file.name))throw Error();
        },'history-row');
        open.append(make('span',file.name.endsWith('.jpg')?'Screenshot':'Play video'),make('span',time(file.at)+'  ↗','muted'));
        open.className='link';
        files.append(mediaRow(s.id,file,open,token));
      }
      for(const entry of p.entries){
        const row=make('div','','history-row');
        row.append(make('span',entry.text));
        if(entry.playback){
          const {file,offsetMs}=entry.playback;
          const seconds=Math.floor(offsetMs/1000);
          const stamp=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
          const jump=button('▶ '+stamp,()=>play(file,Math.max(0,offsetMs-(entry.elapsedMs??0)-250)));
          jump.setAttribute('aria-label','Play '+entry.text+' at '+stamp);
          jump.classList.add('history-jump');
          row.append(jump);
        }
        row.append(make('span',time(entry.at)+(typeof entry.elapsedMs==='number'?' · '+(entry.elapsedMs<1000?entry.elapsedMs+' ms':(entry.elapsedMs/1000).toFixed(1)+' s'):''),'muted'));
        events.append(row);
      }
      if(!events.querySelector('div') && !p.next)events.append(make('p','No actions recorded.','muted'));
      more.replaceChildren();
      if(p.next!==null)more.append(button('Show more',async()=>{
        const next=await api.history.read(s.id,p.next!);if(version===token)append(next);
      }));
    }
    append(page);
    return play;
  }
  return {home,close,back:()=>{if(!current)return false;void home(recordings);return true;}};
}
