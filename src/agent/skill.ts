import {homedir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {guideMarkdown} from './guide';

export function installSkill(target='agents',home=homedir(),env=process.env){
  const root=target==='codex'?env.CODEX_HOME||join(home,'.codex'):
    target==='claude'?env.CLAUDE_CONFIG_DIR||join(home,'.claude'):
    target==='agents'?join(home,'.agents'):undefined;
  if(!root||!isAbsolute(root))throw Error('Use codex, claude or agents and an absolute config directory.');
  const dir=join(root,'skills','pairkite');
  const file=join(dir,'SKILL.md');
  const text=guideMarkdown();
  mkdirSync(dir,{recursive:true,mode:0o700});
  try{writeFileSync(file,text,{flag:'wx',mode:0o600})}
  catch(e){
    if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
    if(readFileSync(file,'utf8')!==text)throw Error('Kept existing skill at '+file+'. Review it before replacing it.');
    return 'Already installed at '+file;
  }
  return 'Installed '+file+'. Start a new agent session.';
}
