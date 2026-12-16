import {desktopCapturer, type DesktopCapturerSource, type Session, type WebContents} from 'electron';
import {randomBytes} from 'node:crypto';
import {execFile, type ChildProcess} from 'node:child_process';
import {join} from 'node:path';
import type {VisualRequest} from '../shared/extra';

type WindowEntry={windowId:string;pid:number;app:string;title:string};
type Source={win:WindowEntry;source:DesktopCapturerSource};
type Frame={id:string;at:number;width:number;height:number};
const key=()=>randomBytes(16).toString('hex');
const PART=192*1024;
export class Visual {
  private choices=new Map<string,Source>();
  private active?:Source;
  private armed?:Source;
  private frame?:Frame;
  private point=false;
  private busy=false;
  private job?:ChildProcess;
  private generation=0;
  private expiry?:NodeJS.Timeout;
  private recording?:{id:string;bytes:Buffer;next:number};
  private pending?:{key:string;done:(data:any)=>void};
  private ready=false;
  constructor(private deps:{
    contents:()=>WebContents|undefined;
    allowed:()=>boolean;
    windows:()=>Promise<WindowEntry[]>;
    changed:()=>void;
  }){}
  get status(){return this.ready ? (this.busy?'Capturing':'Sharing') : '';}
  mayCapture(wc: WebContents|null,permission:string){
    return permission==='display-capture' && !!wc && wc===this.deps.contents() &&
      !!(this.armed||this.active) && !this.ready && this.deps.allowed();
  }
  install(s:Session){
    s.setDisplayMediaRequestHandler((req,callback)=>{
      const current=this.armed;
      this.armed=undefined;
      if(!current || req.frame!==this.deps.contents()?.mainFrame || !req.userGesture || req.audioRequested ||
        !req.videoRequested || !this.deps.allowed())return callback(null);
      this.active=current;
      callback({video:current.source});
    });
  }
  async list(){
    if(!this.deps.allowed())throw Error('Enable See your windows first.');
    this.stop();
    const token=this.generation;
    const [wins,sources]=await Promise.all([this.deps.windows(),desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}})]);
    if(this.generation!==token||!this.deps.allowed())return [];
    const choices:{token:string;label:string}[]=[];
    for(const source of sources){
      const id=/^window:(\d+):/.exec(source.id)?.[1];
      const win=id && wins.find(w=>w.windowId==='w-'+id);
      if(!win || !win.app || !Number.isSafeInteger(win.pid)||win.pid<=0 || win.pid===process.pid)continue;
      const token=key();
      this.choices.set(token,{source,win});
      choices.push({token,label:(win.app+' · '+win.title).slice(0,120)});
    }
    return choices;
  }
  arm(token:string, allowPoint:boolean){
    const selected=this.choices.get(token);
    if(!selected||this.active||!this.deps.allowed())throw Error('Select the window again.');
    this.armed=selected;
    this.point=allowPoint===true;
  }
  started(){
    if(!this.active||!this.deps.allowed())throw Error('Capture cancelled.');
    this.ready=true;
    this.choices.clear();
    this.deps.changed();
  }
  stop(){
    this.generation++;
    clearTimeout(this.expiry);
    const wasActive=this.active||this.armed||this.choices.size;
    this.job?.kill();
    this.job=undefined;
    this.pending?.done(null);
    this.pending=undefined;
    this.active=this.frame=this.armed=this.recording=undefined;
    this.busy=this.ready=this.point=false;
    this.choices.clear();
    if(wasActive) this.deps.contents()?.send('visual:ended');
    this.deps.changed();
  }
  deliver(id:string,data:unknown){
    if(this.pending?.key===id)this.pending.done(data);
  }
  async run(r:VisualRequest):Promise<unknown>{
    const selected=this.active;
    const token=this.generation;
    const valid=()=>this.deps.allowed()&&this.ready&&this.active===selected&&this.generation===token;
    if(!selected||!valid())throw Error('Ask the owner to choose Window capture and share one window.');
    if(this.busy)throw Error('A capture is in progress.');
    if(r.action==='part'){
      const rec=this.recording;
      if(!rec||r.frame!==rec.id||r.index!==rec.next)throw Error('Recording expired or out of order.');
      const start=rec.next++*PART;
      const data=rec.bytes.subarray(start,start+PART).toString('base64');
      if(start+PART>=rec.bytes.length)this.recording=undefined;
      return {ok:true,data};
    }
    this.busy=true;
    this.deps.changed();
    const prior=this.frame;
    this.frame=undefined;
    this.recording=undefined;
    try{
      const {win}=selected;
      const wins=await this.deps.windows();
      if(!valid()||!wins.some(w=>w.windowId===win.windowId&&w.pid===win.pid&&w.app===win.app)) {
        if(valid())this.stop();
        throw Error('The shared window is no longer available.');
      }
      if(r.action==='point'){
        if(!this.point||!prior||prior.id!==r.frame||Date.now()-prior.at>30000||r.x!>=prior.width||r.y!>=prior.height)
          throw Error('Enable visual clicks locally and use a fresh photo of the shared window.');
      }
      const id=key();
      const data=await new Promise<any>(resolve=>{
        const timer=setTimeout(()=>done(null),20000);
        const done=(value:unknown)=>{clearTimeout(timer);this.pending=undefined;resolve(value);};
        this.pending={key:id,done};
        this.deps.contents()?.send('visual:take',{id,action:r.action,seconds:r.seconds,x:r.x,y:r.y});
      });
      if(!valid()||!data)throw Error('Window capture stopped or timed out.');
      if(r.action==='point' && prior) {
        if(data.match!==true)throw Error('The target changed. Take a new photo.');
        const path=join(__dirname.replace(/app\.asar([\\/])/,'app.asar.unpacked$1'),process.platform==='win32'?'PairkitePoint.exe':'PairkitePoint');
        const args=[win.windowId.slice(2),win.pid,prior.width,prior.height,r.x,r.y].map(String);
        await new Promise<void>((resolve,reject)=>{
          this.job=execFile(path,r.text?[...args,'1']:args,{timeout:4000,windowsHide:true},err=>{
            if(!err)return resolve();
            const reason=typeof err.code==='number'?({
              3:'Cannot read the window bounds.',4:'The photo no longer matches the window size.',
              5:'Bring the selected window in front and uncover the target.',
              6:'The pointer moved. Check the target.',8:'Focus or pointer changed after the click. Text was not sent.',
              9:'Only part of the text may have arrived.'
            } as Record<number,string>)[err.code]:undefined;
            reject(Error((reason||'Could not confirm input. Check focus and permissions.')+' Inspect before trying again.'));
          });
          this.job.stdin?.on('error',()=>{}).end(r.text??'');
        });
        return {ok:true,typed:!!r.text,next:'Input sent. Inspect the selected window before proceeding.'};
      }
      if(!(data.bytes instanceof Uint8Array)||data.bytes.length<8||data.bytes.length>4*1024*1024)throw Error('No image received or clip too large. Try a shorter clip.');
      const bytes=Buffer.from(data.bytes);
      if(r.action==='photo'){
        const {width,height}=data;
        if(bytes.length>600000||![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=1920))throw Error('Invalid photo size.');
        this.frame={id,at:Date.now(),width,height};
        return {ok:true,frame:id,width,height,clickable:this.point,data:bytes.toString('base64')};
      }
      const parts=Math.ceil(bytes.length/PART);
      if(parts>1){
        this.recording={id,bytes,next:1};
        clearTimeout(this.expiry);
        this.expiry=setTimeout(()=>{this.recording=undefined;},60_000);
      }
      return {ok:true,frame:id,parts,data:bytes.subarray(0,PART).toString('base64')};
    }finally{
      if(token===this.generation){this.job=undefined;this.busy=false;this.deps.changed();}
    }
  }
}
