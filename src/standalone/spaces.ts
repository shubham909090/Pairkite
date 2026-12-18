// Named remote sessions never fall through to the default desktop. A second
// local UI server would compete for the same input devices, so only remote
// targets can have distinct profile names.
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
export function spaceFolder(base:string,space?:string){
  if(space===undefined)return join(base,'peer');
  if(!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(space))throw Error('Use a short lowercase workspace name.');
  return join(base,'sessions','space-'+space);
}
export function registered(text:string){
  return text.split(/\r?\n/).flatMap(line=>{
    const match=/^"(.+)" \{([a-fA-F0-9-]{36})\}$/.exec(line);
    if(!match||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(match[2]))return [];
    return [{name:match[1].replace(/[\p{C}]/gu,''),id:match[2]}];
  });
}
// Boot an existing VM in its own console. No guest commands, guest credentials,
// clipboard configuration, shared folders or unattended Zoop service.
export async function machine(args:string[],prompt:(s:string)=>Promise<string>){
  const exe=process.platform==='win32'?'C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe':
    '/Applications/VirtualBox.app/Contents/MacOS/VBoxManage';
  if(!existsSync(exe))throw Error('Install VirtualBox and register a VM, or use zoop space with a separate computer.');
  const run=async(...a:string[])=>(await promisify(execFile)(exe,a,{timeout:30000,windowsHide:true})).stdout;
  const entries=registered(await run('list','vms'));
  if(args.length===1&&args[0]==='list')return console.log(JSON.stringify(entries,null,2));
  const target=entries.find(e=>e.id===args[1]);
  if(!target||args.length!==2||args[0]!=='start')throw Error('Use zoop vm list, then zoop vm start UUID.');
  if(await prompt('Open '+JSON.stringify(target.name)+' on this computer? Type start to confirm: ')!=='start')throw Error('Cancelled.');
  await run('startvm',target.id,'--type','gui');
  console.log('Open Zoop inside the guest and approve a separate invite. Use zoop space NAME join here.');
}
