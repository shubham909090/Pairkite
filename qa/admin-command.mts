// Windows CI only: exercises the real elevated admin-command path through Start-Process -Verb RunAs.
// Hosted runners elevate without a prompt, so this checks the plumbing, not the UAC dialog.
import assert from 'node:assert/strict';
import {runCommand} from '../src/main/repair.ts';
assert.equal(process.platform,'win32');
async function run(command:string,limit=30){
  const started=Date.now(),r=await runCommand(command,'win32',limit);
  console.log(JSON.stringify({command,ms:Date.now()-started,...r}));
  assert.equal(r.result,'done');
  return r as {exitCode:number;output:string};
}
let r=await run("Write-Output 'hello'; Write-Error 'oops'; exit 7");
assert.equal(r.exitCode,7);
assert.match(r.output,/hello/);
assert.match(r.output,/oops/);
assert.doesNotMatch(r.output,/CLIXML|_x000D_/);
r=await run("$o='C:\\Windows'; Write-Output \"o=$o\"");
assert.equal(r.exitCode,0);
assert.match(r.output,/o=C:\\Windows/);
r=await run("cmd.exe /c exit 0; throw 'failed on purpose'");
assert.equal(r.exitCode,1);
assert.match(r.output,/failed on purpose/);
// PowerShell treats ’ as a quote mark, so the owner-approved text is parsed exactly as PowerShell would.
r=await run('Write-Output "界 ’quoted’ text"');
assert.match(r.output,/界 ’quoted’ text/);
assert.doesNotMatch(r.output,/CLIXML/);
r=await run("whoami /groups | Select-String 'S-1-16-12288'");
assert.match(r.output,/S-1-16-12288/,'expected a high-integrity (administrator) token');
const started=Date.now();
r=await run("Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -NoNewWindow -Wait; Write-Output late",3);
assert.equal(r.exitCode,124);
assert.match(r.output,/stopped it after 3 s/);
assert.doesNotMatch(r.output,/late/);
assert(Date.now()-started<30000);
console.log('admin command checks passed');
