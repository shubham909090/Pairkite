import {videoExtension} from './videoFormat';
import { randomUUID } from 'node:crypto';
import { appendFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { History } from './history';
import type { VisualRequest } from '../shared/extra';

type Send = (req:VisualRequest)=>Promise<unknown>;
type State = {
  history: History; session: string; local: boolean; send: Send;
  path: string; name: string; started: number; clock:number; bytes: number; frame?: string;
  next:number; generation:number; pausedAt?:number; pausedMs:number;
  elapsedAtStop?:number; extension?:ReturnType<typeof videoExtension>; stopped: boolean; deadline?: NodeJS.Timeout; done: Promise<Result>; resolve: (result:Result)=>void;
};
type Result = { recording:boolean; paused?:boolean; elapsedMs:number; bytes:number; path?:string; interrupted?:boolean };
const MAX_BYTES = 512 * 1024 * 1024;

function bounded(send:Send,req:VisualRequest) {
  return new Promise<any>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Recording transfer timed out.')),12000);
    send(req).then(resolve,reject).finally(()=>clearTimeout(timer));
  });
}

// Owned by the desktop process. A CLI invocation may exit as soon as capture
// starts. Only this side generates file names and writes the received video.
export class Recording {
  private active?:State;
  private last?:Result;
  constructor(private changed:(state:Result)=>void){}
  status():Result {
    const s=this.active;
    return s ? {recording:true, ...(s.pausedAt!==undefined?{paused:true}:{}),
      elapsedMs:s.elapsedAtStop??Math.max(0,Math.round((s.pausedAt??performance.now())-s.clock-s.pausedMs)),bytes:s.bytes} :
      this.last ?? {recording:false,elapsedMs:0,bytes:0};
  }
  clear(){
    if(this.active)this.finish(this.active,true);
    this.last=undefined;
    this.changed(this.status());
  }
  handoff(held:boolean) {
    const s=this.active;
    if(!s)return;
    if(!s.frame || s.stopped){this.interrupt();return;}
    if(held && s.pausedAt===undefined){
      s.generation++;
      s.pausedAt=performance.now();
      this.changed(this.status());
    }else if(!held && s.pausedAt!==undefined){
      s.pausedMs+=performance.now()-s.pausedAt;
      s.pausedAt=undefined;
      this.changed(this.status());
      void this.pull(s);
    }
  }
  interrupt(){if(this.active)this.finish(this.active,true);}
  private finish(s:State, interrupted:boolean) {
    if(this.active!==s)return;
    const {elapsedMs}=this.status();
    s.history.timeline(s.session);
    this.active=undefined;
    clearTimeout(s.deadline);
    let saved=false;
    try {
      if(s.bytes && s.extension && s.history.current===s.session) {
        const path=s.path.slice(0,-5)+s.extension;
        renameSync(s.path+'.part',path);
        s.name=s.name.slice(0,-5)+s.extension;
        s.path=path;
        saved=true;
        s.history.video(s.session,s.name,s.started,elapsedMs,interrupted);
      }
    }catch{interrupted=true;}
    finally{
      if(!saved)try{rmSync(s.path+'.part',{force:true})}catch{/* cleaned at launch */}
      if(s.local && s.history.current===s.session)try{
        s.history.end();
        if(!s.frame&&!saved)s.history.clear(s.session);
      }catch{interrupted=true}
      this.last={recording:false,elapsedMs,bytes:s.bytes,interrupted:interrupted||!saved,...(saved?{path:s.path}:{})};
      s.resolve(this.last);
      this.changed(this.last);
    }
  }
  async start(history:History,local:boolean,send:Send){
    if(this.active)throw Error('Already recording. Use record status or record stop.');
    if(local && history.current)throw Error('History is busy.');
    if(local)history.begin('This computer','local');
    const session=history.current;
    if(!session)throw Error('Recording needs an active session with History available.');
    const base='Pairkite-'+randomUUID();
    const name=base+'.webm';
    const path=join(history.mediaDir(session),name);
    let resolve!:(result:Result)=>void;
    const done=new Promise<Result>(r=>resolve=r);
    const s:State={history,session,local,send,name,path,started:Date.now(),clock:performance.now(),bytes:0,next:0,pausedMs:0,generation:0,stopped:false,done,resolve};
    this.active=s;
    try{
      writeFileSync(path+'.part','',{flag:'wx',mode:0o600});
      const result=await bounded(send,{op:'visual',action:'beginVideo',format:'mp4'});
      if(this.active!==s)throw Error('Session changed.');
      if(typeof result?.frame!=='string'||!/^[a-f0-9]{32}$/.test(result.frame))throw Error('Invalid recording response.');
      s.frame=result.frame;
      s.started=Date.now();
      s.clock=performance.now();
      history.timeline(session,()=>this.active===s && s.pausedAt===undefined && !s.stopped
        ? {base,offsetMs:this.status().elapsedMs} : undefined);
      this.changed(this.status());
      void this.pull(s);
      return this.status();
    }catch(error){this.finish(s,true);throw error;}
  }
  async stop(){
    const s=this.active;
    if(!s)return this.status();
    if(s.pausedAt!==undefined)throw Error('Recording is paused. The owner can turn off recording.');
    if(!s.frame)throw Error('Recording is starting. Check status first.');
    if(!s.stopped){
      s.elapsedAtStop=this.status().elapsedMs;
      s.stopped=true;
      // A peer must not keep Stop waiting by sending endless non-final chunks.
      s.deadline=setTimeout(()=>this.finish(s,true),15000);
      void bounded(s.send,{op:'visual',action:'endVideo',frame:s.frame}).catch(()=>this.finish(s,true));
    }
    return s.done;
  }
  private async pull(s:State){
    const generation=s.generation;
    const current=()=>this.active===s && generation===s.generation;
    try{
      while(current()){
        const index=s.next;
        const reply=await bounded(s.send,{op:'visual',action:'readVideo',frame:s.frame,index});
        if(!current())return;
        if(reply?.index!==index||typeof reply.done!=='boolean'||typeof reply.data!=='string'||
          reply.data.length>262144||!/^[a-zA-Z0-9+/]*={0,2}$/.test(reply.data))throw Error('Invalid transfer');
        const bytes=Buffer.from(reply.data,'base64');
        if(bytes.length){
          if(!s.bytes)s.extension=videoExtension(bytes);
          if(s.bytes+bytes.length>MAX_BYTES)throw Error('Recording limit');
          appendFileSync(s.path+'.part',bytes);
          s.bytes+=bytes.length;
        }
        s.next++;
        if(reply.done){this.finish(s,false);return;}
        if(index>=10000 || performance.now()-s.clock>3610_000)throw Error('Recording limit');
        if(!bytes.length)await new Promise(r=>setTimeout(r,200));
      }
    }catch{
      if(current()){
        if(!s.stopped)void bounded(s.send,{op:'visual',action:'endVideo',frame:s.frame}).catch(()=>{});
        this.finish(s,true);
      }
    }
  }
}
