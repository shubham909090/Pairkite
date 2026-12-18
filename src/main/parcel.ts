import {createHash,randomUUID} from 'node:crypto';
import {closeSync,openSync,writeFileSync,unlinkSync,linkSync} from 'node:fs';
import {join} from 'node:path';

// Only a complete, verified file gets a final name. Neither name comes from a peer.
export class ParcelSink {
  private part?:{id:string;fd:number;path:string;size:number;hash:ReturnType<typeof createHash>;offset:number;digest:string;turn:string};
  private timer?:ReturnType<typeof setTimeout>;
  cancel(){
    clearTimeout(this.timer);
    const p=this.part;
    this.part=undefined;
    if(p){
      if(p.fd>=0)closeSync(p.fd);
      try{unlinkSync(p.path)}catch{}
    }
  }
  write(m:any,turn:string,dir:string){
    if(typeof m?.id!=='string'||!/^[-a-f0-9]{36}$/.test(m.id))throw Error('Invalid transfer');
    if(m.cancel){
      if(this.part?.id===m.id && this.part?.turn===turn)this.cancel();
      return '';
    }
    try{
      if(!Number.isSafeInteger(m.size)||m.size<1||m.size>256*1024*1024||typeof m.data!=='string'||!m.data.length||m.data.length>262144||
        typeof m.digest!=='string'||!/^([A-Za-z0-9+/]{43})=$/.test(m.digest))throw Error('Invalid file');
      if(m.offset===0){
        this.cancel();
        const path=join(dir,'.zoop-'+randomUUID()+'.part');
        this.part={id:m.id,turn,path,fd:openSync(path,'wx',0o600),size:m.size,offset:0,hash:createHash('sha256'),digest:m.digest};
      }
      const p=this.part;
      const bytes=Buffer.from(m.data,'base64');
      if(!p||p.id!==m.id||turn!==p.turn||p.size!==m.size||p.digest!==m.digest||p.offset!==m.offset||
        bytes.length!==Math.min(196608,p.size-p.offset)||bytes.toString('base64')!==m.data)throw Error('Invalid transfer order');
      writeFileSync(p.fd,bytes);
      p.hash.update(bytes);
      p.offset+=bytes.length;
      clearTimeout(this.timer);
      if(p.offset<p.size){
        this.timer=setTimeout(()=>this.cancel(),95000);
        return '';
      }
      if(p.hash.digest('base64')!==p.digest)throw Error('File changed');
      closeSync(p.fd);
      p.fd=-1;
      const name='Zoop-'+randomUUID()+'.bin';
      linkSync(p.path,join(dir,name));
      this.cancel();
      return name;
    }catch(e){this.cancel();throw e;}
  }
}
