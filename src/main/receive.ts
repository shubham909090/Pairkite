import {videoExtension} from './videoFormat';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import type {EngineRequest} from '../shared/protocol';

// Never honor a remote filename, extension or path. Only an explicit local
// capture request may create a file. Never open returned content automatically.
export async function receiveCapture(request:EngineRequest,result:unknown,downloadDir:string|(()=>string),send:(req:EngineRequest)=>Promise<unknown>, savePhoto=false){
  if(request.op!=='visual'||!['photo','clip'].includes(request.action))return result;
  const photo=request.action==='photo';
  const first=result as Record<string,unknown>;
  if(photo && ![first?.width,first?.height].every(n=>typeof n==='number' && Number.isSafeInteger(n) && n>=1 && n<=1920))
    throw Error('Invalid photo dimensions.');
  if(photo && request.windowId && request.windowId!==first?.windowId)
    throw Error('Foreground changed. Photo discarded.');
  const parts=photo?1:Number(first?.parts);
  if(!Number.isSafeInteger(parts)||parts<1||parts>22||typeof first?.frame!=='string'||!/^[a-f0-9]{32}$/.test(first.frame))
    throw Error('Invalid capture reply.');
  const buffers:Buffer[]=[];
  for(let i=0;i<parts;i++){
    const v=i===0?first:await send({op:'visual',action:'part',frame:first.frame,index:i}) as Record<string,unknown>;
    if(typeof v?.data!=='string'||v.data.length>(photo?800000:262144)||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw Error('Invalid capture data.');
    buffers.push(Buffer.from(v.data,'base64'));
  }
  const bytes=Buffer.concat(buffers);
  if((photo&&bytes.toString('hex',0,3)!=='ffd8ff')||bytes.length>4194304)throw Error('Unexpected capture format.');
  const extension=photo?'.jpg':videoExtension(bytes);
  let path:string|undefined;
  if(!photo||savePhoto){
    const directory=typeof downloadDir==='function'?downloadDir():downloadDir;
    mkdirSync(directory,{recursive:true,mode:0o700});
    path=join(directory,'Pairkite-'+randomUUID()+extension);
    const part=path+'.part';
    try{
      writeFileSync(part,bytes,{flag:'wx',mode:0o600});
      renameSync(part,path);
    }finally{rmSync(part,{force:true});}
  }
  return {ok:true,path,bytes:bytes.length,...(photo?{frame:first.frame,width:first.width,height:first.height,clickable:first.clickable===true,...(typeof first.windowId==='string' && /^w-\d+$/.test(first.windowId)?{windowId:first.windowId}:{}),jpeg:bytes.toString('base64')}:{})};
}
