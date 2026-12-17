import {randomUUID} from 'node:crypto';
import {appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {EngineRequest} from '../shared/protocol';

const idPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const mediaPattern=/^Pairkite-[0-9a-f-]{36}\.(jpg|webm|mp4)$/;

export type Summary={id:string; device:string; name:string; started:number; ended?:number; interrupted?:boolean};
type Entry={at:number; text:string; elapsedMs?:number; video?:string; playback?:{file:string;offsetMs:number}};
type Marker={base:string;offsetMs:number};
type Media={name:string; at:number; path:string};
export type HistoryPage={session:Summary; entries:Entry[]; media:Media[]; next:number|null; sharedUntil:number};

function describe(request:EngineRequest, result:any):string {
  // Never persist form values, screen text, command lines, output or terminal input.
  switch(request.op){
    case 'batch':return 'Sequence · '+request.steps.map(s=>s.op).join(' → ');
    case 'terminal':return 'Command'+(Number.isInteger(result?.exitCode)?' · exit '+result.exitCode:'');
    case 'shell':return 'Terminal · '+request.action;
    case 'visual':return request.action==='point'?'Clicked on screen':request.action==='photo'?'Screenshot':'Recorded '+request.seconds+'s';
    case 'snapshot':return 'Read '+String(result?.app||request.windowId).slice(0,100)+(Array.isArray(result?.controls)?' · '+result.controls.length+' controls':'');
    case 'windows':return 'Listed windows';
    case 'window':return 'Window · '+request.action+' '+request.windowId;
    case 'launch':return 'Open '+String(request.app).slice(0,100);
    case 'surface':return 'Open '+request.surface;
    case 'setValue':return 'Filled a field';
    case 'click':return 'Clicked a control';
    case 'rightClick':return 'Opened context menu';
    case 'scroll':return 'Scrolled';
    case 'press':return 'Keyboard shortcut';
    case 'status':return 'Checked desktop status';
  }
}

export class History {
  private active?: Summary;
  private marker?:()=>Marker|undefined;
  timeline(id:string,marker?:()=>Marker|undefined){
    if(id===this.current)this.marker=marker;
  }
  private shared?:{id:string;until:number};
  constructor(private root:string){
    mkdirSync(root,{recursive:true,mode:0o700});
    for(const entry of readdirSync(root,{withFileTypes:true})){
      if(!entry.isDirectory())continue;
      if(/^deleting-/.test(entry.name)&&idPattern.test(entry.name.slice(9))){
        rmSync(join(root,entry.name),{recursive:true,force:true});continue;
      }
      if(!idPattern.test(entry.name))continue;
      const dir=this.dir(entry.name);
      for(const file of readdirSync(dir)){
        if(file==='session.tmp'||(file.endsWith('.part')&&mediaPattern.test(file.slice(0,-5))))
          rmSync(join(dir,file),{force:true});
      }
    }
  }
  private dir(id:string){
    if(typeof id!=='string'||!idPattern.test(id))throw Error('Invalid session.');
    const dir=join(this.root,id);
    if(!lstatSync(dir).isDirectory())throw Error('Session unavailable.');
    return dir;
  }
  private header(id:string):Summary{
    const data=JSON.parse(readFileSync(join(this.dir(id),'session.json'),'utf8'));
    if(data.id!==id||typeof data.name!=='string'||!Number.isFinite(data.started))throw Error('Invalid session.');
    return {...data,interrupted:!data.ended && this.active?.id!==id};
  }
  private save(s:Summary){
    const dir=this.dir(s.id);
    writeFileSync(join(dir,'session.tmp'),JSON.stringify(s),{mode:0o600,flag:'wx'});
    renameSync(join(dir,'session.tmp'),join(dir,'session.json'));
  }
  begin(name:string,deviceId?:string){
    this.end();
    const id=randomUUID();
    const s={id,name,device:deviceId||id,started:Date.now()};
    mkdirSync(join(this.root,id),{mode:0o700});
    this.save(s);
    this.active=s;
  }
  get current(){return this.active?.id;}
  mediaDir(id:string|undefined){
    if(!id||id!==this.current)throw Error('Session closed. No capture saved.');
    return this.dir(id);
  }
  video(id:string,video:string,started:number,elapsedMs:number,interrupted:boolean){
    const row:Entry={at:started,text:interrupted?'Recording interrupted':'Recording',elapsedMs,video};
    appendFileSync(join(this.mediaDir(id),'activity.jsonl'),JSON.stringify(row)+'\n',{mode:0o600});
  }
  record(id:string|undefined,request:EngineRequest,ok:boolean,result?:unknown,elapsedMs?:number,agent?:string){
    if(!id||id!==this.current||(request.op==='visual'&&!['point','clip','photo'].includes(request.action)))return;
    const row={at:Date.now(),elapsedMs,text:(agent?agent+' · ':'')+(ok?'':'Failed · ')+describe(request,result),marker:this.marker?.()};
    appendFileSync(join(this.dir(id),'activity.jsonl'),JSON.stringify(row)+'\n',{mode:0o600});
  }
  end(){
    const s=this.active;
    this.active=undefined;
    this.marker=undefined;
    if(s)this.save({...s,ended:Date.now()});
  }
  list(){
    const result:Summary[]=[];
    for(const name of readdirSync(this.root)){
      if(!idPattern.test(name)||name===this.current)continue;
      try{result.push(this.header(name));}catch{/* A damaged entry must not hide the rest. */}
    }
    return result.sort((a,b)=>b.started-a.started);
  }
  private file(id:string,name:string){
    if(typeof name!=='string'||!mediaPattern.test(name))throw Error('Invalid recording.');
    const path=join(this.dir(id),name);
    const stat=lstatSync(path);
    if(!stat.isFile())throw Error('Recording unavailable.');
    return {name,path,at:stat.mtimeMs};
  }
  openFile(id:string,name:string){this.header(id);return this.file(id,name).path;}
  read(id:string,offset=0):HistoryPage {
    if(!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid page.');
    const session=this.header(id),dir=this.dir(id);
    const activity=join(dir,'activity.jsonl');
    const entries:(Entry & {marker?:Marker})[]=[],media:Media[]=[];
    if(lstatSync(activity,{throwIfNoEntry:false})?.isFile()){
      for(const line of readFileSync(activity,'utf8').split('\n')){
        if(line)try{entries.push(JSON.parse(line));}catch{/* incomplete final event after a crash */}
      }
    }
    for(const file of readdirSync(dir)){
      if(mediaPattern.test(file))media.push(this.file(id,file));
    }
    // Resolve against this session only, after successful finalization. An
    // interrupted transfer or missing file must never link to a later video.
    const videos=new Map(media.filter(m=>/\.(mp4|webm)$/.test(m.name)).map(m=>[m.name.split('.')[0],m.name]));
    for(const entry of entries){
      const marker=entry.marker;
      delete entry.marker;
      delete entry.playback;
      const file=marker && videos.get(marker.base);
      if(file && marker && Number.isSafeInteger(marker.offsetMs) && marker.offsetMs>=0)
        entry.playback={file,offsetMs:marker.offsetMs};
    }
    entries.sort((a,b)=>a.at-b.at);
    media.sort((a,b)=>a.at-b.at);
    const end=offset+100;
    return {session,entries:entries.slice(offset,end),media:media.slice(offset,end),next:Math.max(entries.length,media.length)>end?end:null,
      sharedUntil:this.shared?.id===id&&this.shared.until>Date.now()?this.shared.until:0};
  }
  allow(id:string,enabled:boolean){
    if(enabled===true){
      this.header(id);
      if(this.current===id)throw Error('Finish the session first.');
      this.shared={id,until:Date.now()+30*60_000};
    }else if(this.shared?.id===id)this.shared=undefined;
    return this.read(id);
  }
  revoke(){this.shared=undefined;}
  forAgent(offset?:number){
    if(!this.shared||this.shared.until<=Date.now())
      throw Error('Choose a past session in Pairkite → History and turn on Share with agent.');
    return this.read(this.shared.id,offset);
  }
  clear(id:string){
    if(this.current===id)throw Error('Finish the session first.');
    const dir=this.dir(id);
    if(this.shared?.id===id)this.shared=undefined;
    const trash=join(this.root,'deleting-'+id);
    renameSync(dir,trash);
    rmSync(trash,{recursive:true,force:true});
  }
}
