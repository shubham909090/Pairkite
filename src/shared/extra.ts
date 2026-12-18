export type ShellAction = 'open' | 'line' | 'read' | 'interrupt' | 'close';
export type ShellRequest = { op:'shell'; lane?:string; action: ShellAction; id?:string; line?:string; waitMs?:number };
export type VisualRequest = { op:'visual'; action:'photo'|'clip'|'gesture'|'point'|'part'|'beginVideo'|'endVideo'|'readVideo'; format?:'mp4'; avcSamples?:boolean; windowId?:string; index?:number; seconds?:number; frame?:string; x?:number; y?:number; text?:string; gesture?:'hover'|'right'|'double'|'drag'|'drop'; targetWindowId?:string; toX?:number; toY?:number };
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
    // A distinct action is essential. Legacy hosts must never interpret hover as click.
    if(action==='gesture'){
      const gesture=r.gesture;
      if((gesture!=='hover'&&gesture!=='right'&&gesture!=='double'&&gesture!=='drag'&&gesture!=='drop') || r.text!==undefined)
        throw Error('Use hover, right, double or drag without text.');
      const x=integer(r.x,0,4095),y=integer(r.y,0,4095);
      const base={op:'visual' as const,action,frame:handle(r.frame),x,y};
      if(gesture!=='drop'&&r.targetWindowId!==undefined)throw Error('Only drop accepts a destination window.');
      if(gesture==='drag'||gesture==='drop'){
        const toX=integer(r.toX,0,4095),toY=integer(r.toY,0,4095);
        if(x===toX && y===toY)throw Error('Choose a different drop point.');
        if(gesture==='drop'){
          if(typeof r.targetWindowId!=='string'||!/^w-[1-9]\d{0,19}$/.test(r.targetWindowId))throw Error('Choose the destination window.');
          return {...base,action,gesture,toX,toY,targetWindowId:r.targetWindowId};
        }
        return {...base,action,gesture,toX,toY};
      }
      if(r.toX!==undefined||r.toY!==undefined)throw Error('Only drag has a destination.');
      return {...base,action,gesture};
    }
    if(action==='point'){
      if(r.gesture!==undefined||r.toX!==undefined||r.toY!==undefined)throw Error('Use the gesture action.');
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
