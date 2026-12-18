// The peer never supplies a URL, selector, expression, profile or launch flag.
export type WebRequest={op:'web';slot:number;action:'open'|'read'|'click'|'fill'|'close';element?:string;text?:string};
export function webRequest(r:Record<string,unknown>):WebRequest {
  const {slot,action,element,text}=r;
  if(typeof slot!=='number'||!Number.isInteger(slot)||slot<1||slot>4)throw Error('Choose browser 1–4.');
  if(action==='open'||action==='close'||action==='read')return {op:'web',slot,action};
  if(typeof element!=='string'||!/^b[a-f0-9]{24}$/.test(element))throw Error('Read this browser first.');
  if(action==='click')return {op:'web',slot,action,element};
  if(action==='fill'&&typeof text==='string'&&text.length<=2048&&!/[\p{C}]/u.test(text))return {op:'web',slot,action,element,text};
  throw Error('Use open, read, click, fill or close. Use one line of plain text.');
}
export function testSite(raw:unknown){
  if(typeof raw!=='string'||raw.length>2048)throw Error('Enter a test site.');
  const u=new URL(raw);
  if(u.username||u.password||u.hash||u.search||!(u.protocol==='https:'||
    (u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))throw Error('Use HTTPS or a local development server without login details or query strings.');
  return u.href;
}
