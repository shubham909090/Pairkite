// Owner-only. Listed repairs take no peer arguments. An approved command runs exactly as the owner saw it.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {COMMAND,isRepair,validCommand,type Repair} from '../shared/repairs';
import recipes from '../shared/repairs.json';
const POWERSHELL='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
export const COMMAND_TIMEOUT_S=300;
export function repairPlan(id:Exclude<Repair,typeof COMMAND>,platform:NodeJS.Platform){
  if(!isRepair(id)||(id as string)===COMMAND)throw Error('Unknown repair.');
  const {darwin,win32}=recipes[id];
  if(platform==='darwin')return {
    file:'/usr/bin/osascript',
    args:['-e','do shell script "'+darwin+'" with prompt "Zoop requests one approved action ('+id+')." with administrator privileges']
  };
  if(platform==='win32')return {
    file:POWERSHELL,
    args:['-NoLogo','-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; $p=Start-Process -FilePath 'C:\\Windows\\System32\\"+win32[0]+"' -ArgumentList '"+win32[1]+"' -WorkingDirectory 'C:\\Windows\\System32' -Verb RunAs -PassThru -Wait; exit $p.ExitCode"]
  };
  throw Error('Unsupported operating system');
}
export async function runRepair(id:Exclude<Repair,typeof COMMAND>){
  const {file,args}=repairPlan(id,process.platform);
  await promisify(execFile)(file,args,{windowsHide:true,cwd:process.platform==='win32'?'C:\\Windows\\System32':'/',timeout:300000});
}

// macOS: the command is argv, never spliced into AppleScript. Output goes to a private temp file.
// The command gets its own process group. At the limit the whole group is killed and a marker is printed.
// The tail drops a split UTF-8 character at its start.
const MAC_WRAPPER=String.raw`o=$(/usr/bin/mktemp) || exit 1
/usr/bin/perl -e 'my $t=shift; my $p=fork; defined $p or exit 1; if(!$p){ setpgrp(0,0); exec @ARGV; exit 127 } $SIG{ALRM}=sub{ kill "KILL", -$p; waitpid($p,0); print "\n[Zoop stopped it after $t s]\n"; exit 124 }; alarm $t; waitpid($p,0); exit($? & 127 ? 128+($? & 127) : $? >> 8)' ${COMMAND_TIMEOUT_S} /bin/sh -c "$1" </dev/null >"$o" 2>&1
c=$?
/usr/bin/perl -e 'open(F,"<",shift) or exit; seek(F,-65536,2) or seek(F,0,0); local $/; $_=<F>; s/^[\x80-\xBF]+//; print' "$o"
/bin/rm -f "$o"
printf '\n%s' "$c"`;
const MAC_SCRIPT=[
  'on run argv',
  'return do shell script "/bin/sh -c " & quoted form of (item 1 of argv) & " zoop " & quoted form of (item 2 of argv) '+
    'with prompt "Zoop: approve the administrator command shown in the Zoop window." with administrator privileges without altering line endings',
  'end run'];
const b64=(s:string)=>Buffer.from(s,'utf16le').toString('base64');
/** PowerShell single-quoted literal. It may span lines. All four single-quote characters are doubled. */
export const psQuote=(s:string)=>"'"+s.replace(/['\u2018\u2019\u201A\u201B]/g,m=>m+m)+"'";
/**
 * Windows: an elevated PowerShell starts the approved command in its own PowerShell process,
 * so it cannot touch this wrapper. Output and exit code go to a folder this user created.
 * At the limit the command's whole process tree is ended.
 */
export function windowsPlan(command:string,dir:string,limitS=COMMAND_TIMEOUT_S){
  const inner=[
    "$ErrorActionPreference='Stop'",
    '$o='+psQuote(dir),
    // Plain-text errors, no progress records, UTF-8 output.
    '$c='+psQuote("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'\n"+command),
    '$e=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($c))',
    '$p=Start-Process -FilePath '+psQuote(POWERSHELL)+" -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-OutputFormat','Text','-EncodedCommand',$e "+
      "-RedirectStandardOutput (Join-Path $o 'out.txt') -RedirectStandardError (Join-Path $o 'err.txt') -NoNewWindow -PassThru",
    '$null=$p.Handle',
    'if($p.WaitForExit('+limitS*1000+')){ $p.WaitForExit(); $x=[string]$p.ExitCode } else { & taskkill.exe /T /F /PID $p.Id *> $null; $x=\'timeout\' }',
    "[IO.File]::WriteAllText((Join-Path $o 'code.txt'),$x)"].join('\n');
  const outer=[
    "$ErrorActionPreference='Stop'",
    'try { $p=Start-Process -FilePath '+psQuote(POWERSHELL)+" -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','"+
      b64(inner)+"' -Verb RunAs -WindowStyle Hidden -PassThru } catch { exit 2 }",
    '$null=$p.Handle',
    'if(-not $p.WaitForExit('+(limitS+60)*1000+')){ exit 3 }',
    'exit 0'].join('; ');
  return {file:POWERSHELL,args:['-NoLogo','-NoProfile','-NonInteractive','-Command',outer]};
}
export function macPlan(command:string,limitS=COMMAND_TIMEOUT_S){
  return {file:'/usr/bin/osascript',args:[...MAC_SCRIPT.flatMap(line=>['-e',line]),MAC_WRAPPER.replace("' "+COMMAND_TIMEOUT_S+' /bin/sh',"' "+limitS+' /bin/sh'),command]};
}
export type CommandOutcome={result:'done';exitCode:number;output:string}|{result:'unconfirmed';note:string};
/**
 * Windows PowerShell 5.1 writes the error stream of a redirected -EncodedCommand as CLIXML
 * whatever -OutputFormat says. Keep only the text of each stream record.
 */
export function plainErrors(text:string){
  const at=text.indexOf('#< CLIXML');
  if(at<0)return text;
  const records=[...text.slice(at).matchAll(/<S S="[A-Za-z]+">([\s\S]*?)<\/S>/g)].map(m=>m[1]
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&')
    .replace(/_x([0-9A-Fa-f]{4})_/g,(_,hex:string)=>String.fromCharCode(parseInt(hex,16))));
  return text.slice(0,at)+records.join('');
}
function readTail(file:string){
  try{const text=readFileSync(file,'utf8');return text.length>65536?text.slice(-65536):text}catch{return ''}
}
/** Runs once. Never retries. Cancelling the OS prompt runs nothing. */
export async function runCommand(command:string,platform:NodeJS.Platform=process.platform,limitS=COMMAND_TIMEOUT_S):Promise<CommandOutcome>{
  if(!validCommand(command))throw Error('Invalid command.');
  const run=promisify(execFile);
  const wait=(limitS+90)*1000;
  if(platform==='darwin'){
    const {file,args}=macPlan(command,limitS);
    try{
      // osascript prints the script result plus one newline. The wrapper ends with "\n<exit code>".
      const out=(await run(file,args,{cwd:'/',timeout:wait,maxBuffer:4<<20,encoding:'utf8'})).stdout.replace(/\n$/,'');
      const at=out.lastIndexOf('\n'),tail=out.slice(at+1);
      if(at<0||!/^\d+$/.test(tail))return {result:'unconfirmed',note:'No result returned.'};
      return {result:'done',exitCode:Number(tail),output:out.slice(0,at)};
    }catch(e){
      return {result:'unconfirmed',note:/-128/.test(String((e as {stderr?:string}).stderr))?'The owner cancelled the system prompt. Nothing ran.':'Not confirmed.'};
    }
  }
  if(platform!=='win32')throw Error('Unsupported operating system');
  const dir=mkdtempSync(join(tmpdir(),'zoop-admin-'));
  try{
    const {file,args}=windowsPlan(command,dir,limitS);
    let code=0;
    try{await run(file,args,{windowsHide:true,cwd:'C:\\Windows\\System32',timeout:wait})}
    catch(e){code=Number((e as {code?:unknown}).code)}
    let exit:string;
    try{exit=readFileSync(join(dir,'code.txt'),'utf8').trim()}catch{
      return {result:'unconfirmed',note:code===2?'The owner cancelled the system prompt. Nothing ran.':
        code===3?'No result after '+(limitS+60)+' s. It may still be running.':'Not confirmed.'};
    }
    const out=readTail(join(dir,'out.txt')),err=plainErrors(readTail(join(dir,'err.txt'))).replace(/\s+$/,'');
    const output=out+(out&&err?'\n':'')+err;
    if(exit==='timeout')return {result:'done',exitCode:124,output:output+'\n[Zoop stopped it after '+limitS+' s]'};
    return /^-?\d{1,10}$/.test(exit)?{result:'done',exitCode:Number(exit),output}:{result:'unconfirmed',note:'No result returned.'};
  }finally{rmSync(dir,{recursive:true,force:true})}
}
