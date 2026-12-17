export type ShellAction = 'open' | 'line' | 'read' | 'interrupt' | 'close';
export type ShellRequest = { op:'shell'; lane?:string; action: ShellAction; id?:string; line?:string; waitMs?:number };
export type VisualRequest = { op:'visual'; action:'photo'|'clip'|'point'|'part'|'beginVideo'|'endVideo'|'readVideo'; format?:'mp4'; avcSamples?:boolean; windowId?:string; index?:number; seconds?:number; frame?:string; x?:number; y?:number; text?:string };
function integer(n:unknown, min:number, max:number) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n<min || n>max) throw Error('Expected integer in range '+min+'–'+max);
  return n;
}
function handle(id:unknown) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw Error('Use the exact handle from the previous result.');
  return id;
}
export function extraRequest(r:Record<string,unknown>): ShellRequest | VisualRequest {
  const action=r.action;
  if(r.op==='visual') {
    const format=r.format==='mp4'?{format:'mp4' as const,...(r.avcSamples===true?{avcSamples:true}:{})}:{};
    if(action==='beginVideo')return {op:r.op,action,...format};
    if(action==='endVideo')return {op:r.op,action,frame:handle(r.frame)};
    if(action==='readVideo')return {op:r.op,action,frame:handle(r.frame),index:integer(r.index,0,100000)};
    if(action==='part') return {op:r.op,action,frame:handle(r.frame),index:integer(r.index,1,31)};
    if(action==='photo'){
      if(r.windowId===undefined)return {op:r.op,action};
      if(typeof r.windowId!=='string'||!/^w-\d{1,20}$/.test(r.windowId))throw Error('Invalid photo target.');
      return {op:r.op,action,windowId:r.windowId};
    }
    if(action==='clip') return {op:r.op,action,...format,seconds:integer(r.seconds ?? 5,1,15)};
    if(action==='point'){
      if(r.text!==undefined && (typeof r.text!=='string' || !r.text.length || r.text.length>256 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(r.text)))
        throw Error('Use one line of visible text, up to 256 characters.');
      return {op:r.op,action,frame:handle(r.frame),x:integer(r.x,0,4095),y:integer(r.y,0,4095),...(r.text?{text:r.text}:{})};
    }
  }
  if(r.op==='shell' && (action==='open'||action==='line'||action==='read'||action==='close'||action==='interrupt')) {
    const result:ShellRequest={op:r.op,action,waitMs:integer(r.waitMs ?? (action==='read'?150:400),0,5000)};
    if(r.lane!==undefined){
      if(typeof r.lane!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(r.lane))throw Error('Invalid shell lane.');
      result.lane=r.lane;
    }
    if (action!=='open') result.id=handle(r.id);
    if(action==='line') {
      if(typeof r.line!=='string'||r.line.length>4000||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(r.line)) throw Error('Send a single line up to 4000 characters.');
      result.line=r.line;
    }
    return result;
  }
  throw Error('Unsupported action');
}
