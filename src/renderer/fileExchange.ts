import {sha256} from '@noble/hashes/sha256';
// At most four credits. Hash in slices, then stream to a native sink
// that verifies again before publishing the finished file.
const LIMIT=256*1024*1024, PART=192*1024;
type Write={id:string;cancel:true}|{id:string;size:number;digest:string;offset:number;data:string};
export type Parcel = {t:'parcel';id:string;turn?:string;kind:'offer'|'pull'|'data'|'cancel'|'saved';name?:string;size?:number;digest?:string;offset?:number;data?:string};
type Transfer={id:string;size:number;digest:string;offset:number;file?:File;credit:number;out:boolean;accepted:boolean};
function encode(bytes:Uint8Array){
  // Avoid the WebView's platform-dependent argument limit for larger chunks.
  let binary='';
  for(let i=0;i<bytes.length;i+=4096)binary+=String.fromCharCode(...bytes.subarray(i,i+4096));
  return btoa(binary);
}
function hexDigest(base64:string) {
  return Array.from(atob(base64), c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
}
export class FileExchange {
  private job?:Transfer;
  private timer?:ReturnType<typeof setTimeout>;
  private generation=0;
  private active=false;
  constructor(private send:(p:Parcel)=>void,private save:(data:Write)=>Promise<string>,
    private render:(note:string,accept:boolean,busy:boolean)=>void){}
  enable(value:boolean) {
    this.active=value;
    this.finish('');
  }
  private finish(note:string){
    clearTimeout(this.timer);
    this.generation++;
    const j=this.job;
    if(j&&!j.out&&j.accepted)void this.save({id:j.id,cancel:true}).catch(()=>{});
    this.job=undefined;
    this.render(note,false,false);
  }
  cancel(note='Transfer cancelled.'){
    if(this.job)this.send({t:'parcel',kind:'cancel',id:this.job.id});
    this.finish(note);
  }
  private progress(note:string,accept=false){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.cancel('Transfer expired.'),90000);
    this.render(note,accept,true);
  }
  async offer(file:File){
    if(!this.active||this.job)return;
    if(file.size<1||file.size>LIMIT)return this.finish('Choose a file up to 256 MiB.');
    const generation=++this.generation;
    const name=file.name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'').trim().slice(0,100).replace(/[\p{Cs}]/gu,'');
    if(!name)return this.finish('Choose a file with a visible name.');
    try {
      this.progress('Preparing file…');
      const hasher=sha256.create();
      for(let i=0;i<file.size;i+=1024*1024){
        const bytes=await file.slice(i,i+1024*1024).arrayBuffer();
        if(generation!==this.generation||!this.active||this.job)return;
        hasher.update(new Uint8Array(bytes));
      }
      const hash=encode(hasher.digest());
      if(generation!==this.generation||this.job||!this.active)return;
      const id=crypto.randomUUID();
      this.job={id,digest:hash,size:file.size,offset:0,out:true,accepted:true,credit:0,file};
      this.progress('Waiting for approval · SHA-256 '+hexDigest(hash));
      this.send({t:'parcel',kind:'offer',id,digest:hash,size:file.size,name});
    }catch{if(generation===this.generation)this.finish('Could not read the file.');}
  }
  accept(){
    const j=this.job;
    if(!j||j.out||j.accepted)return;
    j.accepted=true;
    this.pull(j);
  }
  private pull(j:Transfer){
    this.progress('Receiving '+Math.floor(100*j.offset/j.size)+'%');
    while(j.credit<j.size&&j.credit<j.offset+4*PART){
      const offset=j.credit;
      j.credit+=PART;
      this.send({t:'parcel',id:j.id,kind:'pull',offset});
    }
  }
  private tail=Promise.resolve();
  private queued=0;
  receive(m:Record<string,unknown>){
    if(m.kind==='cancel')return this.consume(m);
    if(this.queued>=8){this.cancel('Transfer overloaded.');return Promise.resolve();}
    const generation=this.generation;
    this.queued++;
    this.tail=this.tail.then(()=>generation===this.generation?this.consume(m):undefined)
      .catch(()=>{if(generation===this.generation)this.cancel('Transfer interrupted.');})
      .finally(()=>{this.queued--;});
    return this.tail;
  }
  private async consume(m:Record<string,unknown>){
    if(!this.active||m.t!=='parcel'||typeof m.id!=='string'||!/^[-a-f0-9]{36}$/.test(m.id))return;
    const id=m.id,j=this.job;
    if(m.kind==='offer'){
      if(j){
        if(j.id!==id)this.send({t:'parcel',kind:'cancel',id});
        if(j.out&&j.offset===0)this.cancel('Both people offered a file. Send one at a time.');
        return;
      }
      if(typeof m.name!=='string'||!m.name.trim()||m.name.length>100||/[\p{C}\p{Zl}\p{Zp}]/u.test(m.name)||
        typeof m.digest!=='string'||!/^([A-Za-z0-9+/]{43})=$/.test(m.digest)||
        typeof m.size!=='number'||!Number.isInteger(m.size)||m.size<1||m.size>LIMIT)return;
      this.job={id,size:m.size,digest:m.digest,offset:0,out:false,accepted:false,credit:0};
      this.progress('Receive “'+m.name+'” ('+Math.ceil(m.size/1024)+' KB) in Downloads as .bin? · SHA-256 '+hexDigest(m.digest),true);
      return;
    }
    if(!j||id!==j.id)return;
    if(m.kind==='cancel')return this.finish('Transfer cancelled.');
    if(j.out&&m.kind==='saved'&&j.offset===j.size)return this.finish('File saved on the other computer.');
    if(!j.accepted||m.offset!==j.offset||j.offset>=j.size)return;
    const start=j.offset,end=Math.min(j.size,start+PART);
    if(j.out&&m.kind==='pull'){
      const bytes=new Uint8Array(await j.file!.slice(start,end).arrayBuffer());
      if(this.job!==j)return;
      if(bytes.length!==end-start)throw Error();
      j.offset=end;
      this.progress('Sending '+Math.floor(100*end/j.size)+'%');
      this.send({t:'parcel',kind:'data',id,offset:start,data:encode(bytes)});
    }else if(!j.out&&m.kind==='data'){
      try{
        if(typeof m.data!=='string'||m.data.length>PART*4/3)throw Error();
        const name=await this.save({id:j.id,digest:j.digest,size:j.size,offset:start,data:m.data});
        if(j!==this.job)return;
        j.offset=end;
        if(end<j.size)return this.pull(j);
        if(!name)throw Error();
        j.accepted=false;
        this.send({t:'parcel',kind:'saved',id});
        this.finish('Saved in Downloads as '+name+' · SHA-256 '+hexDigest(j.digest));
      }catch{if(this.job===j)this.cancel('Could not verify or save this file.');}
    }
  }
}

export function exchangeUI(role:'host'|'helper',send:(p:Parcel)=>void,save:(data:Write,turn:string)=>Promise<string>){
  const box=document.getElementById(role+'-files')!;
  let ticket='',epoch=0;
  const note=box.querySelector('span')!;
  const [choose,accept,cancel]=Array.from(box.querySelectorAll('button'));
  const files=new FileExchange(packet=>send({...packet,turn:ticket}),data=>save(data,ticket),(text,canSave,busy)=>{
    note.textContent=text; choose.hidden=busy; accept.hidden=!canSave;cancel.hidden=!busy;
  });
  choose.onclick=()=>{
    const when=epoch;
    const pick=document.createElement('input');
    pick.type='file';
    pick.onchange=()=>{const file=pick.files?.[0];if(file&&when===epoch)void files.offer(file);};
    pick.click();
  };
  accept.onclick=()=>files.accept();
  cancel.onclick=()=>files.cancel();
  return {
    enable(value:boolean,turn?:string){
      epoch++;
      if(turn&&turn!==ticket){files.enable(false);ticket=turn;}
      const permitted=value && ticket.length===36;
      box.hidden=!permitted;
      files.enable(permitted);
    },
    receive(m:Record<string,unknown>){
      if(m.turn===ticket)return files.receive(m);
    }
  };
}

