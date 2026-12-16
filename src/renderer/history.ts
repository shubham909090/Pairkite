import type {HarborApi} from '../preload/preload';
import type {HistoryPage} from '../main/history';

function make<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls=''){
  const el=document.createElement(tag);
  el.textContent=text;
  el.className=cls;
  return el;
}
const time=(at:number)=>new Date(at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});
const date=(at:number)=>new Date(at).toLocaleDateString([], {weekday:'short',day:'numeric',month:'short',year:'numeric'});

export function historyView(api:HarborApi){
  const list=document.getElementById('history-list')!;
  const error=document.getElementById('history-error')!;
  let current='';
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
    version++;current='';clearTimeout(timer);list.replaceChildren();error.textContent='';
  }
  async function home(){
    close();
    const token=version;
    anchor();
    try{
      const rows=await api.history.list();
      if(token!==version)return;
      if(!rows.length)list.append(make('p','Sessions you help with will appear here.','history-empty'));
      const groups=new Map<string,HTMLElement>();
      for(const r of rows){
        let device=groups.get(r.device);
        if(!device){
          device=make('div','','history-group');
          device.append(make('h2',r.name+' · '+r.device.slice(0,4).toUpperCase()));
          list.append(device);
          groups.set(r.device,device);
        }
        const b=button('',async()=>{const page=await api.history.read(r.id);if(version===token)render(page);},'history-row');
        b.append(make('span',date(r.started)),make('span',time(r.started)+(r.ended?' – '+time(r.ended):' · Interrupted')+'  ›','muted'));
        device.append(b);
      }
    }catch{error.textContent='Couldn’t load local history.';}
  }
  function render(page:HistoryPage){
    const token=++version;
    const {session:s,sharedUntil}=page;
    current=s.id;
    clearTimeout(timer);
    list.replaceChildren();
    anchor();
    const top=make('div','','history-group');
    top.append(make('h2',s.name+' · '+s.device.slice(0,4).toUpperCase()),make('p',date(s.started)+' · '+time(s.started),'muted'));
    const shared=sharedUntil>Date.now();
    const update=async(on:boolean)=>{
      const next=await api.history.allow(s.id,on);
      if(version===token)render(next);
    };
    const access=button(shared?'Stop sharing':'Share with agent',()=>update(!shared),shared?'secondary':'primary');
    const clear=button('Clear history',async()=>{
      actions.hidden=true;confirm.hidden=false;cancel.focus();
    },'link remove');
    const actions=make('div','','history-actions');
    actions.append(access,clear);
    const confirm=make('div','','history-actions');
    const cancel=button('Cancel',async()=>{confirm.hidden=true;actions.hidden=false;clear.focus();},'secondary');
    confirm.hidden=true;
    confirm.append(make('span','Delete this session and its files?'),cancel,button('Delete',async()=>{
      await api.history.clear(s.id);
      if(token===version)await home();
    },'danger'));
    top.append(actions,confirm,make('p',shared?'Shared until '+time(sharedUntil)+' · Ask your agent to use local_history.':'Give local agents access to this session and its files for 30 minutes.','small muted'));
    list.append(top);
    if(shared)timer=window.setTimeout(()=>{if(token===version)render({...page,sharedUntil:0});},Math.max(0,sharedUntil-Date.now()));
    const files=make('div','','history-group'),events=make('div','','history-group');
    const more=make('div');
    list.append(files,events,more);
    files.hidden=true;
    events.append(make('h2','Activity'));
    function append(p:HistoryPage){
      if(p.media.length && files.hidden){files.hidden=false;files.append(make('h2','Captures'));}
      for(const file of p.media){
        const open=button('',async()=>{if(await api.history.open(s.id,file.name))throw Error();},'history-row');
        open.append(make('span',file.name.endsWith('.jpg')?'Screenshot':'Video'),make('span',time(file.at)+'  ↗','muted'));
        files.append(open);
      }
      for(const entry of p.entries){
        const row=make('div','','history-row');
        row.append(make('span',entry.text),make('span',time(entry.at),'muted'));events.append(row);
      }
      if(!events.querySelector('div') && !p.next)events.append(make('p','No actions recorded.','muted'));
      more.replaceChildren();
      if(p.next!==null)more.append(button('Show more',async()=>{
        const next=await api.history.read(s.id,p.next!);if(version===token)append(next);
      }));
    }
    append(page);
  }
  return {home,close,back:()=>{if(!current)return false;void home();return true;}};
}
