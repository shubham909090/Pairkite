import recipes from './repairs.json';
/** Agent-written admin request. The owner sees it verbatim and approves it once. */
export const COMMAND='command';
export type Repair=keyof typeof recipes|typeof COMMAND;
export const repairs=[...Object.keys(recipes),COMMAND] as Repair[];
export const COMMAND_MAX=4000;
export const OUTPUT_MAX=16000;
export function isRepair(value:unknown):value is Repair{
  return value===COMMAND||typeof value==='string'&&Object.hasOwn(recipes,value);
}
export function validReason(s:unknown):s is string{
  return typeof s==='string'&&!!s.trim()&&s.length<=180&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(s);
}
/** One command, newlines and tabs allowed. No NUL, escape sequences or bidi tricks that hide text from the owner. */
export function validCommand(s:unknown):s is string{
  return typeof s==='string'&&!!s.trim()&&s.length<=COMMAND_MAX&&!/[^\P{C}\n\t]|[\p{Zl}\p{Zp}]/u.test(s);
}
/** A listed repair needs no command. `command` needs one. */
export function validRequest(repair:unknown,command:unknown):boolean{
  return repair===COMMAND?validCommand(command):isRepair(repair)&&command===undefined;
}
export function recipe(id:Repair,platform:string,command?:string){
  if(id===COMMAND){
    const shell=platform==='win32'?'Windows PowerShell':'/bin/sh';
    return {title:'Run this command as administrator ('+shell+')',command:command??''};
  }
  const {title,darwin,win32}=recipes[id];
  if(platform==='darwin')return {title,command:darwin};
  if(platform!=='win32')throw Error('Unsupported system.');
  return {title,command:'C:\\Windows\\System32\\'+win32.join(' ')};
}
export type RepairResult='done'|'declined'|'unconfirmed';
export function result(value:unknown):value is RepairResult{
  return value==='done'||value==='declined'||value==='unconfirmed';
}
/** Printable output only, newest part kept when long. */
export function cleanOutput(value:unknown):string{
  if(typeof value!=='string')return '';
  const text=value.replace(/\r\n?/g,'\n').replace(/[^\P{C}\n\t]|[\p{Zl}\p{Zp}]/gu,'');
  // Never start the kept part with the second half of an emoji or other paired character.
  return text.length>OUTPUT_MAX?'…'+text.slice(-OUTPUT_MAX).replace(/^[\uDC00-\uDFFF]/,''):text;
}

/**
 * A listed repair returns only its known exit summary and never accepts remote text.
 * An approved command returns its real exit code and cleaned output, like terminal output.
 */
export function receipt(id:string,result:RepairResult,exitCode?:unknown,output?:unknown) {
  if(result!=='done')return {result};
  if(id===COMMAND)return Number.isInteger(exitCode)&&Math.abs(exitCode as number)<2**32
    ? {result,exitCode:exitCode as number,output:cleanOutput(output)}
    : {result:'unconfirmed' as const};
  return isRepair(id)&&id!==COMMAND?{result,exitCode:0,output:recipes[id].output}:{result};
}
