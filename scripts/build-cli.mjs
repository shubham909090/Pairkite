import {build} from 'esbuild';
import {readFileSync,cpSync,writeFileSync,chmodSync,mkdirSync} from 'node:fs';
const version=process.env.ZOOP_CLI_OUT?'0.7.0-dev.1':JSON.parse(readFileSync('package.json','utf8')).version;
const out=process.env.ZOOP_CLI_OUT || 'release/cli';
mkdirSync(out,{recursive:true});
await build({plugins:process.env.ZOOP_CLI_OUT?[{name:'client-version',setup(b){
  b.onLoad({filter:/package\.json$/},({path})=>path===process.cwd()+'/package.json'?{loader:'json',contents:JSON.stringify({version})}:undefined)
}}]:[],entryPoints:['src/agent/nodeClient.ts'],platform:'node',target:'node22',format:'cjs',bundle:true,
  outfile:out+'/pairkite.cjs',banner:{js:'#!/usr/bin/env node'},
  define:{PAIRKITE_GUIDE:JSON.stringify(readFileSync('skills/pairkite/SKILL.md','utf8'))}});
chmodSync(out+'/pairkite.cjs',0o755);
cpSync('LICENSE',out+'/LICENSE');
cpSync('cli/README.md',out+'/README.md');
writeFileSync(out+'/package.json',JSON.stringify({
  name:'@pairkite/cli',version,description:'Attended Pairkite desktop client, MCP bridge and Node API',
  bin:{zoop:'pairkite.cjs',windowharbor:'pairkite.cjs',pairkite:'pairkite.cjs'},main:'pairkite.cjs',engines:{node:'>=22'},license:'MIT',
  repository:'github:shubham909090/Pairkite',files:['pairkite.cjs','README.md','LICENSE']
},null,2)+'\n');
