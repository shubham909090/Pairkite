// Same Windows VM, same windows, same engine dependency. Measures HostSession,
// excluding the network, CLI startup and time spent waiting on a human.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'esbuild';

assert.equal(process.platform,'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
const require = createRequire(import.meta.url);
const binary = resolve('node_modules/agent-desktop/bin/agent-desktop-win32-x64.exe');
const hash = createHash('sha256').update(readFileSync('dist/Pairkite.Job.dll')).digest('hex');
const fixtures = [];
const hosts = [];
async function host(root,label) {
  const outfile = resolve('dist',label+'.cjs');
  await build({
    stdin: {contents:'export { createEngine } from "./engine"; export { HostSession } from "./main/hostSession";',
      resolveDir:resolve(root,'src'), loader:'ts'},
    outfile, platform:'node', bundle:true, format:'cjs',
    define:{WINDOWS_JOB_HASH: JSON.stringify(hash)},
  });
  const {createEngine,HostSession} = require(outfile);
  const session = new HostSession({onActivity(){},createEngine:()=>createEngine({binary,
    confirmCommand:async command=>commands.includes(command)})});
  hosts.push(session);
  session.start('Fixture',{view:true,terminal:true,interact:false});
  return async request=>{
    const start=performance.now();
    const reply=await session.handle(request);
    assert.equal(reply.ok,true,reply.error);
    const result=reply.result;
    if (request.op==='terminal') {
      assert.equal(result.exitCode,0);
      assert.equal(result.stdout.trim(),'42');
      assert.equal(result.note,undefined,result.note);
    } else if(request.op==='snapshot') {
      assert.equal(result.windowId,request.windowId);
      assert.ok(result.controls.some(c=>c.name==='QA Apply' && c.ref?.startsWith('@'+result.snapshotId+':')));
    }
    return {result,ms:Math.round(performance.now()-start)};
  };
}
const commands=['Write-Output (6 * 7)','Start-Sleep -Milliseconds 1000; Write-Output 42'];
async function fixture() {
  const nonce=randomBytes(8).toString('hex');
  const child=spawn(require('electron'),[resolve('qa/native/fixture/main.cjs'),'--qa-nonce='+nonce],{stdio:['pipe','pipe','inherit']});
  fixtures.push(child);
  child.stdin.on('error',()=>{});
  const timeout=setTimeout(()=>child.kill(),20000);
  for await(const line of createInterface({input:child.stdout})) {
    if(!line.startsWith('{')) continue;
    const msg=JSON.parse(line);
    if(msg.type==='ready') {
      clearTimeout(timeout);
      return {pid:child.pid,title:msg.supportTitle};
    }
  }
  throw Error('Fixture did not start');
}
function stats(times) {
  times.sort((a,b)=>a-b);
  const at=p=>times[Math.ceil(times.length*p)-1];
  return {samples:times.length,medianMs:at(.5),p95Ms:at(.95)};
}
try {
  const jobs=[await host('baseline','previous'),await host('.','current')];
  const targets=[];
  for(let i=0;i<3;i++) targets.push(await fixture());
  const {result}=await jobs[0]({op:'windows'});
  const ids=targets.map(t=>result.windows.find(w=>w.pid===t.pid && w.title===t.title)?.windowId);
  assert.ok(ids.every(Boolean));
  const samples=jobs.map(()=>({shell:[],read:[],duringShell:[]}));
  const batch=run=>Promise.all(ids.map(windowId=>run({op:'snapshot',windowId})));
  const terminal=(run,i=0)=>run({op:'terminal',command:commands[i]});
  for(const run of jobs) {await terminal(run);await batch(run);}
  // Alternate which build goes first to reduce cache/order effects.
  for(let round=0;round<6;round++) {
    for(const i of round%2?[1,0]:[0,1]) {
      const run=jobs[i];
      samples[i].shell.push((await terminal(run)).ms);
      samples[i].read.push(...(await batch(run)).map(v=>v.ms));
      if(round<3) {
        const slow=terminal(run,1);
        await delay(300);
        const [reads]=await Promise.all([batch(run),slow]);
        samples[i].duringShell.push(...reads.map(v=>v.ms));
      }
    }
  }
  for(const [i,s] of samples.entries()) {
    console.log('HOST_RESULT',i?'current':'0.3.1',JSON.stringify(Object.fromEntries(Object.entries(s).map(([k,v])=>[k,stats(v)]))));
  }
} finally {
  for(const s of hosts) s.end();
  for(const child of fixtures) {
    child.stdin.end('{"type":"quit"}\n');
    setTimeout(()=>child.kill(),2500).unref();
  }
}
