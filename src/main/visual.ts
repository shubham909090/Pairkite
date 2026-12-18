import { VideoStream } from './videoStream';
import { desktopCapturer, screen, type DesktopCapturerSource, type Session, type WebContents } from 'electron';
import {randomBytes} from 'node:crypto';
import {execFile, type ChildProcess} from 'node:child_process';
import {join} from 'node:path';
import type {VisualRequest} from '../shared/extra';
import {screenLayout, desktopPoint, type ScreenLayout} from '../shared/screens';

type WindowEntry={windowId:string;pid:number;app:string;title:string;focused?:boolean};
type Frame={id:string;at:number;width:number;height:number;visible:WindowEntry[];target?:WindowEntry};
const key=()=>randomBytes(16).toString('hex');
const PART=192*1024;
export class Visual {
  private remaining:DesktopCapturerSource[]=[];
  private active?:ScreenLayout;
  private frame?:Frame;
  private busy=false;
  private clipActive=false;
  private job?:ChildProcess;
  private generation=0;
  private expiry?:NodeJS.Timeout;
  private recording?:{id:string;bytes:Buffer;next:number};
  private pending?:{key:string;done:(data:any)=>void};
  private ready=false;
  constructor(private deps:{
    contents:()=>WebContents|undefined;
    allowed:()=>boolean;
    canPoint:()=>boolean;
    windows:()=>Promise<WindowEntry[]>;
    changed:()=>void;
  }){}
  private video = new VideoStream((action,id)=>{
    const wc=this.deps.contents();
    if(wc&&!wc.isDestroyed())wc.send('visual:video',{action,id});
  },()=>this.deps.changed());
  allowVideo(on:boolean){
    if(on && (!this.ready||!this.deps.allowed()))throw Error('Turn on Share screens first.');
    this.video.allow(on);
    this.deps.changed();
  }
  videoData(id:string,data:unknown){return this.video.push(id,data);}
  get screenState(): import('../shared/protocol').ScreenState {
    return this.deps.allowed()?this.consent:'off';
  }
  // Consent belongs only to the current OS stream. Never recreate it on return.
  get consent(): import('../shared/protocol').ScreenState {
    if (!this.ready) return 'off';
    return this.video.recording ? 'recording' : this.video.allowed ? 'recording-allowed' : 'sharing';
  }
  get watchEpoch(){
    return this.screenState==='off' ? null : this.generation;
  }
  get status(){return this.ready ? (this.clipActive||this.video.recording?'Capturing':'Sharing') : '';}
  micEnabled=false;
  private micUntil=0;
  armMic(){
    if(!this.ready||!this.deps.allowed()||this.video.recording)throw Error('Not sharing');
    this.micEnabled=true;
    this.deps.changed();
    this.micUntil=Date.now()+3000;
  }
  microphone(wc:WebContents|null,consume:boolean){
    const ok=Date.now()<this.micUntil && !!wc && wc===this.deps.contents() && this.ready && this.deps.allowed();
    if(ok && consume)this.micUntil=0;
    return ok;
  }
  private soundSource?:DesktopCapturerSource;
  async armSound(){
    const token=this.generation;
    if(!this.ready||!this.deps.allowed()||this.video.recording)throw Error('Not sharing');
    const [source]=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}});
    if(!source||token!==this.generation||!this.ready||!this.deps.allowed())throw Error('Sharing changed');
    this.soundSource=source;
    setTimeout(()=>{if(this.soundSource===source)this.soundSource=undefined;},3000);
  }
  mayCapture(wc: WebContents|null,permission:string){
    return permission==='display-capture' && !!wc && wc===this.deps.contents() &&
      !!this.active && (!this.ready || !!this.soundSource) && this.deps.allowed();
  }
  install(s:Session){
    s.setDisplayMediaRequestHandler((req,callback)=>{
      if(!this.active || req.frame!==this.deps.contents()?.mainFrame || !req.userGesture ||
        !req.videoRequested || !this.deps.allowed())return callback(null);
      if(req.audioRequested){
        const source=this.soundSource;
        this.soundSource=undefined;
        return callback(this.ready && source ? {video:source,audio:'loopback'} : null);
      }
      const source=this.remaining.shift();
      callback(source ? {video:source} : null);
    });
    // Never silently include a newly plugged-in screen, or reuse old coordinates.
    const stop=()=>this.stop();
    screen.on('display-added',stop);
    screen.on('display-removed',stop);
    screen.on('display-metrics-changed',(_event,_display,metrics)=>{
      if(metrics.some(m=>m!=='workArea'))stop();
    });
  }
  async arm(){
    if(!this.deps.allowed()||this.active)throw Error('Enable See your windows first.');
    const token=++this.generation;
    const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}});
    if(token!==this.generation||!this.deps.allowed())throw Error('Sharing cancelled.');
    const displays=screen.getAllDisplays();
    const layout=screenLayout(displays.map(d=>d.bounds));
    this.remaining=displays.map(display=>{
      const source=sources.find(s=>s.display_id===String(display.id)) ??
        (sources.length===1 && displays.length===1 ? sources[0]:undefined);
      if(!source)throw Error('One of the screens is unavailable.');
      return source;
    });
    this.active=layout;
    this.deps.contents()?.setBackgroundThrottling(false);
    return layout;
  }
  started(){
    if(!this.active||this.remaining.length||!this.deps.allowed())throw Error('Capture cancelled.');
    this.ready=true;
    this.deps.changed();
  }
  private cancelRequests(){
    this.micUntil=0;
    this.soundSource=undefined;
    this.generation++;
    clearTimeout(this.expiry);
    this.job?.kill();
    this.job=undefined;
    this.pending?.done(null);
    this.pending=undefined;
    this.frame=this.recording=undefined;
    this.clipActive=this.busy=false;
  }
  handoff(held:boolean){
    const wc=this.deps.contents();
    if(!this.ready || !wc || wc.isDestroyed() || (!held&&!this.deps.allowed()))return this.stop();
    this.cancelRequests();
    this.video.handoff(held);
    wc.send('visual:hold',held);
  }
  stop(){
    this.micEnabled=false;
    this.cancelRequests();
    const wasActive=this.active;
    this.ready=false;
    this.active=undefined;
    this.video.reset();
    this.remaining=[];
    if(wasActive) {
      const wc=this.deps.contents();
      if(wc&&!wc.isDestroyed()) { wc.setBackgroundThrottling(true); wc.send('visual:ended'); }
    }
    this.deps.changed();
  }
  deliver(id:string,data:unknown){
    if(this.pending?.key===id)this.pending.done(data);
  }
  async run(r:VisualRequest):Promise<unknown>{
    const selected=this.active;
    const token=this.generation;
    const valid=()=>this.deps.allowed()&&this.ready&&this.active===selected&&this.generation===token;
    if(!selected||!valid())throw Error('Ask the owner to choose Share screens on the top bar and turn it on.');
    if(r.action==='readVideo'||r.action==='endVideo'||r.action==='beginVideo'){
      if(r.action==='beginVideo'&&this.busy)throw Error('Finish the current capture first.');
      return this.video.run(r);
    }
    if(r.action==='clip'&&this.video.recording)throw Error('A recording is already active.');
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
    this.clipActive=r.action==='clip';
    if(this.clipActive)this.deps.changed();
    const prior=this.frame;
    this.frame=undefined;
    this.recording=undefined;
    try{
      // A photo is bound to the foreground window, never a Pairkite window.
      // Recording has no input authority and doesn't need a window enumeration.
      const visible=r.action==='clip'?[]:await this.deps.windows();
      const win=visible.find(w=>w.focused);
      if(!valid())throw Error('Sharing stopped.');
      if(r.action==='photo' && r.windowId && win?.windowId!==r.windowId)
        throw Error('Focus the intended window first. No photo taken.');
      if((r.action==='point'||r.action==='gesture')){
        if(!this.deps.canPoint()||!prior||prior.id!==r.frame||Date.now()-prior.at>30000||r.x!>=prior.width||r.y!>=prior.height)
          throw Error('Enable Use your apps and take a fresh photo first.');
        if(!win || win.windowId!==prior.target?.windowId || win.pid!==prior.target.pid || win.app!==prior.target.app)
          throw Error('The foreground window changed. Bring the intended app to the front and take a fresh photo.');
      }
      const id=key();
      const data=await new Promise<any>(resolve=>{
        const timer=setTimeout(()=>done(null),20000);
        const done=(value:unknown)=>{clearTimeout(timer);this.pending=undefined;resolve(value);};
        this.pending={key:id,done};
        this.deps.contents()?.send('visual:take',{id,action:r.action,format:r.format,seconds:r.seconds,x:r.x,y:r.y,gesture:r.gesture,toX:r.toX,toY:r.toY});
      });
      if(!valid()||!data)throw Error('Screen sharing stopped or timed out.');
      if((r.action==='point'||r.action==='gesture') && prior) {
        if(data.match!==true)throw Error('The target changed. Take a new photo.');
        const path=join(__dirname.replace(/app\.asar([\\/])/,'app.asar.unpacked$1'),process.platform==='win32'?'PairkitePoint.exe':'PairkitePoint');
        if(!win)throw Error('No foreground window.');
        const position=desktopPoint(selected,r.x!,r.y!);
        const p=process.platform==='win32'?screen.dipToScreenPoint(position):position;
        const args=[win.windowId.slice(2),win.pid,p.x,p.y].map(String);
        if(r.action==='gesture'){
          args.push(r.gesture!);
          if(r.gesture==='drag'||r.gesture==='drop'){
            const tile=selected.tiles.find(t=>r.x!>=t.x && r.x!<t.x+t.width);
            if(!tile||r.toX!<tile.x||r.toX!>=tile.x+tile.width)throw Error('Drag within one display.');
            const end=desktopPoint(selected,r.toX!,r.toY!);
            const drop=process.platform==='win32'?screen.dipToScreenPoint(end):end;
            args.push(String(drop.x),String(drop.y));
            if(r.gesture==='drop'){
              const target=visible.find(w=>w.windowId===r.targetWindowId);
              const before=prior.visible.find(w=>w.windowId===r.targetWindowId);
              if(!target||target===win||!before||target.pid!==before.pid||target.app!==before.app)
                throw Error('Destination changed. Show both windows and take a fresh photo.');
              args.push(target.windowId.slice(2),String(target.pid));
            }
          }
        }
        await new Promise<void>((resolve,reject)=>{
          this.job=execFile(path,r.text?[...args,'1']:args,{timeout:4000,windowsHide:true},err=>{
            if(!err)return resolve();
            const reason=typeof err.code==='number'?({
              3:'Cannot read the window bounds.',4:'The photo no longer matches the window size.',
              5:'Bring the target to the front and take a new photo.',
              6:'The pointer moved. Check the target.',8:'Focus or pointer changed after the click. Text was not sent.',
              9:'Only part of the text may have arrived.'
            } as Record<number,string>)[err.code]:undefined;
            reject(Error((reason||'Could not confirm input. Check focus and permissions.')+' Inspect before trying again.'));
          });
          this.job.stdin?.on('error',()=>{}).end(r.text??'');
        });
        return {ok:true,typed:!!r.text,next:'Input sent. Inspect the foreground window before proceeding.'};
      }
      if(!(data.bytes instanceof Uint8Array)||data.bytes.length<8||data.bytes.length>4*1024*1024)throw Error('No image received or clip too large. Try a shorter clip.');
      const bytes=Buffer.from(data.bytes);
      if(r.action==='photo'){
        if(r.windowId){
          const after=(await this.deps.windows()).find(w=>w.focused);
          if(!valid()||!win||!after||after.windowId!==r.windowId||after.pid!==win.pid||after.app!==win.app)
            throw Error('Foreground changed. Photo discarded.');
        }
        const {width,height}=data;
        if(bytes.length>600000||![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=1920))throw Error('Invalid photo size.');
        if(width!==selected.width || height!==selected.height)throw Error('Display size changed. Share screens again.');
        this.frame={id,at:Date.now(),width,height,visible,target:win};
        return {ok:true,frame:id,width,height,clickable:this.deps.canPoint() && !!win,
          ...(win?{windowId:win.windowId}:{}),data:bytes.toString('base64')};
      }
      const parts=Math.ceil(bytes.length/PART);
      if(parts>1){
        this.recording={id,bytes,next:1};
        clearTimeout(this.expiry);
        this.expiry=setTimeout(()=>{this.recording=undefined;},60_000);
      }
      return {ok:true,frame:id,parts,data:bytes.subarray(0,PART).toString('base64')};
    }finally{
      if(token===this.generation){
        this.job=undefined;
        this.busy=false;
        if(this.clipActive){this.clipActive=false;this.deps.changed();}
      }
    }
  }
}
