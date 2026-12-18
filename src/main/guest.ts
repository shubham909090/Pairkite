// Fixed launch recipe. Keep each worker's Chrome process separate from the
// personal profile. The caller never chooses arguments, a URL or a path.
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, lstatSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

export function guestSlot(name:string){
  return /^Chrome guest ([1-4])$/i.exec(name)?.[1];
}
export async function openGuest(name:string):Promise<string>{
  const slot=guestSlot(name);
  if(!slot)throw Error('Choose Chrome guest 1 through 4.');
  const win=process.platform==='win32';
  if(!win&&process.platform!=='darwin')return 'Guest workspaces require Windows or macOS.';
  const roots=win?[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]:
    ['/Applications',join(homedir(),'Applications')];
  const exe=roots.filter(Boolean).map(root=>win?join(root!,'Google','Chrome','Application','chrome.exe'):
    join(root!,'Google Chrome.app','Contents','MacOS','Google Chrome')).find(path=>existsSync(path)&&lstatSync(path).isFile());
  const base=win?process.env.LOCALAPPDATA:join(homedir(),'Library','Caches');
  if(!exe||!base)return 'Install Google Chrome to use a guest workspace.';
  const folder=join(base,'Zoop-Guest-'+slot);
  mkdirSync(folder,{recursive:true,mode:0o700});
  if(!lstatSync(folder).isDirectory())throw Error('Invalid workspace folder.');
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(PATH|HOME|USER|LOGNAME|LANG|TMPDIR|TEMP|TMP|SYSTEMROOT|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES|COMSPEC)$/i.test(key)));
  return new Promise(resolve=>{
    const browser=spawn(exe,['--user-data-dir='+folder,'--guest','--no-first-run','--new-window','about:blank'],
      {detached:true,stdio:'ignore',cwd:homedir(),env});
    browser.once('error',()=>resolve('Could not open Chrome.'));
    browser.once('spawn',()=>{browser.unref();resolve('');});
  });
}

