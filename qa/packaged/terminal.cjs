'use strict';
// Local, throwaway PTY. No profiles, user files, network, or desktop access.
const path = require('node:path');
const os = require('node:os');
const pty = require(path.resolve(process.argv[2],'lib','index.js'));
const win=process.platform==='win32';
const child=pty.spawn(win?path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/zsh',
  win?['-NoLogo','-NoProfile']:['-f'],{cwd:os.tmpdir(),useConptyDll:win,cols:100,rows:32});
const timer=setTimeout(()=>{child.kill(); console.error('No terminal response'); process.exit(1);},8500);
let output='';
let done=false;
child.onData(s=>{
  output+=s;
  if(!done&&output.includes('5723')){
    done=true;
    child.write('exit 0\r');
  }
});
child.onExit(e=>{
  clearTimeout(timer);
  console.error('Shell exit',e.exitCode,'verified output',done);
  if(!done || e.exitCode!==0){console.error('Terminal state check failed');process.exitCode=1;}
});
child.write(win?'$pkNumber = 53 * 108 - 1\r':'pkNumber=$(( 53 * 108 - 1 ))\r');
child.write('echo $pkNumber\r');
