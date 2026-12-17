// One short-lived QUIC endpoint per failed WebRTC dial. A fresh public dial
// nonce is carried by signaling. Neither relay nor signaling gets the seed.
// The helper pins the host key, and the host pins the helper key before any
// application bytes. Each side also contributes a fresh challenge to the
// existing proof + comparison code to prevent a replay of a saved dial.
import type { Endpoint, Connection, SendStream } from '@number0/iroh';
import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
const protocol = [...Buffer.from('pairkite/preview/1')];
export function keys(seed:Buffer, role:'host'|'helper'){
  const key=(who:string)=>[...createHmac('sha256',seed).update('endpoint/'+who).digest()];
  return {local:key(role),remote:key(role==='host'?'helper':'host')};
}
const MAX_FRAME=61000;
export class Internet {
  private endpoint?:Endpoint;
  private conn?:Connection;
  private writer?:SendStream;
  private pending=Promise.resolve();
  private stopped=false;
  private queued=0;
  constructor(readonly id:string,private emit:(event:object)=>void, private nativeModule?:typeof import('@number0/iroh')){}
  close(){
    if(this.stopped)return;
    this.stopped=true;
    this.conn?.close(0n,[]);
    void this.endpoint?.close().catch(()=>{});
    this.emit({id:this.id,closed:true});
  }
  write(data:string){
    if(this.stopped)return;
    if(!this.writer||typeof data!=='string'||data.length>MAX_FRAME)return this.close();
    const bytes=Buffer.from(data);
    if(!bytes.length||bytes.length>MAX_FRAME||(this.queued+=bytes.length)>40*1024*1024)return this.close();
    const size=Buffer.alloc(2);
    size.writeUInt16BE(bytes.length);
    this.pending=this.pending.then(async()=>{
      if(!this.stopped)await this.writer!.writeAll([...size,...bytes]);
      this.queued-=bytes.length;
    }).catch(()=>this.close());
  }
  async run(role:'host'|'helper',seed:Buffer){
    try{
      const native=this.nativeModule ?? require(join(__dirname,'iroh.node')) as typeof import('@number0/iroh');
      const pair=keys(seed,role);
      const expected=native.SecretKey.fromBytes(pair.remote).public();
      const ep=await native.Endpoint.bind({alpns:[protocol],secretKey:pair.local});
      if(this.stopped){await ep.close();return}
      this.endpoint=ep;
      await ep.online();
      if(this.stopped)return;
      const host=role==='host';
      let conn:Connection;
      if(host){
        const incoming=await ep.acceptNext();
        if(!incoming)return;
        conn=await (await incoming.accept()).connect();
      }else{
        conn=await ep.connect(new native.EndpointAddr(expected),protocol);
      }
      if(this.stopped||!conn.remoteId().equals(expected)){conn.close(1n,[]);return}
      this.conn=conn;
      const stream=host?await conn.acceptBi():await conn.openBi();
      const challenge=randomBytes(32);
      const writer=stream.send,reader=stream.recv;
      await writer.writeAll([...challenge]);
      const reply=Buffer.from(await reader.readExact(32));
      const parts=host?[ep.id(),expected,challenge,reply]:[expected,ep.id(),reply,challenge];
      const transcript='Zoop/QUIC/1|'+parts.map(v=>Buffer.isBuffer(v)?v.toString('hex'):v.toString()).join('|');
      if(this.stopped)return;
      this.writer=writer;
      this.emit({id:this.id,transcript,route:conn.paths().some(p=>p.isSelected&&p.isRelay)?'iroh-relay':'iroh'});
      while(!this.stopped){
        const n=Buffer.from(await reader.readExact(2)).readUInt16BE();
        if(!n||n>MAX_FRAME)return;
        const data=Buffer.from(await reader.readExact(n)).toString('utf8');
        if(!this.stopped)this.emit({id:this.id,data});
      }
    }finally{this.close()}
  }
}
