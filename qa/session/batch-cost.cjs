// Run from the repo with node --require tsx/cjs qa/session/batch-cost.cjs.
// Real CLI process, IPC, request validation and queue. Simulated transport and
// desktop only. Never connects to a running Zoop profile or sends real input.
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {promisify} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const {buildSync} = require('esbuild');
const {HostSession} = require('../../src/main/hostSession');
const {AgentIpcServer} = require('../../src/main/agentIpc');
const {AgentWorkspace} = require('../../src/agent/workspace');

async function measure() {
  const root = mkdtempSync(join(tmpdir(), 'zoop-bench-'));
  const cli = join(root, 'zoop.cjs');
  const calls = [];
  let batchVerify=false;
  const host = new HostSession({
    onActivity() {},
    createEngine: () => ({
      close() {},
      async run(step) {
        calls.push(step);
        return step.op === 'snapshot'
          ? {ok:true, windowId:'w-1', snapshotId:'abc',batchVerify,controls:[{ref:'@abc:e1',role:'textbox',name:'Address'}]}
          : {ok:true};
      },
    }),
  });
  const workspace = new AgentWorkspace();
  let trips = 0;
  const rtt = 80;
  const ipc = new AgentIpcServer(root, request => workspace.run(request, async step => {
    trips++;
    await delay(rtt/2);
    const result = await host.handle(step);
    await delay(rtt/2);
    if (!result.ok) throw Error(result.error);
    return result.result;
  }));
  async function run(...args) {
    const {stdout} = await promisify(execFile)(process.execPath, [cli, ...args], {
      env: {...process.env, PAIRKITE_PROFILE:root}, timeout:5000,
    });
    return JSON.parse(stdout);
  }
  try {
    buildSync({entryPoints:['src/agent/nodeClient.ts'], platform:'node', bundle:true, outfile:cli});
    host.start('Simulated', {interact:true});
    await ipc.start();
    const samples = [[], []];
    const expected = [
      {op:'window', windowId:'w-1', action:'focus'},
      {op:'press', windowId:'w-1', key:'ctrl+l'},
      {op:'snapshot', windowId:'w-1', query:'Address'},
    ];
    for (let round=0; round<7; round++) {
      for (const batch of round%2 ? [1,0] : [0,1]) {
        calls.length=0;
        trips=0;
        const start=performance.now();
        let snapshot;
        if (batch) {
          const reply=await run('batch','focus','w-1','press','w-1','ctrl+l','find','w-1','Address');
          snapshot=reply.results.at(-1);
        } else {
          await run('window','focus','w-1');
          await run('press','w-1','ctrl+l');
          snapshot=await run('snapshot','w-1','--query','Address');
        }
        samples[batch].push(Math.round(performance.now()-start));
        assert.equal(snapshot.controls[0].name,'Address');
        assert.deepEqual(calls,expected);
        assert.equal(trips,batch ? 1 : 3);
      }
    }
    const median = values => [...values].sort((a,b)=>a-b)[3];
    const verify=[[],[]];
    for(let round=0;round<7;round++){
      for(const bundled of round%2?[1,0]:[0,1]){
        batchVerify=Boolean(bundled);
        await run('snapshot','w-1');
        calls.length=0;
        trips=0;
        const start=performance.now();
        const result=await run('click','@abc:e1','--expect','Address');
        verify[bundled].push(Math.round(performance.now()-start));
        assert.equal(result.verified,true);
        assert.equal(trips,bundled?1:2);
        assert.deepEqual(calls,[{op:'click',ref:'@abc:e1'},{op:'snapshot',windowId:'w-1'}]);
      }
    }
    console.log({simulatedRttMs:rtt,samplesPerMode:7,navigationMs:samples.map(median),verifiedClickMs:verify.map(median)});
  } finally {
    host.end();
    ipc.stop();
    rmSync(root,{recursive:true,force:true});
  }
}
measure().catch(err=>{console.error(err);process.exitCode=1;});
