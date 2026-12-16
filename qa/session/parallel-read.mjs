// Attended test only. Pass the helper executable and 2–5 explicit test-window IDs.
// Never print window titles, control values, or the remote computer's name.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';
import assert from 'node:assert/strict';

const [exe, ...ids] = process.argv.slice(2);
if (!exe || !isAbsolute(exe) || ids.length < 2 || ids.length > 5 ||
    new Set(ids).size !== ids.length || !ids.every(id => /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(id))) {
  throw new Error('Usage: node qa/session/parallel-read.mjs /absolute/path/to/Pairkite windowId1 windowId2 [...]');
}

function client() {
  const proc = spawn(exe, ['--mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;
  let failure;
  proc.on('error', error => { failure = error; });
  proc.stdin.on('error', error => { failure = error; });
  async function rpc(method, params) {
    const timer = setTimeout(() => proc.kill('SIGKILL'), 30000);
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const line = await lines.next();
      if (line.done || failure) throw failure ?? new Error('MCP stopped or timed out');
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      if (reply.error || reply.result?.isError) throw new Error('MCP failed: ' + (params.name ?? method));
      return reply.result;
    } finally { clearTimeout(timer); }
  }
  async function call(name, args = {}) {
    const result = await rpc('tools/call', { name, arguments: args });
    return JSON.parse(result.content[0].text);
  }
  return {
    async ready() {
      await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'parallel-qa', version: '1' } });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const session = await call('remote_session');
      assert.ok(session.connected && session.grants.view, 'Expected an approved session with View');
    },
    async read(windowId) {
      const start = performance.now();
      const s = await call('remote_snapshot', { windowId, interactive: true });
      assert.ok(s.ok && s.windowId === windowId && s.snapshotId && s.controls?.length, 'Incorrect or empty window response');
      assert.ok(s.controls.every(c => !c.ref || c.ref.startsWith('@' + s.snapshotId + ':')), 'Mixed control refs');
      return Math.round(performance.now() - start);
    },
    close() {
      proc.stdin.end();
      const timer = setTimeout(() => proc.kill('SIGKILL'), 2000);
      timer.unref();
    },
  };
}

const clients = ids.map(client);
try {
  await Promise.all(clients.map(c => c.ready()));
  const samples = [];
  for (let round = 0; round < 5; round++) {
    const batch = await Promise.all(clients.map((c,i) => c.read(ids[i])));
    samples.push(...batch);
    console.log('Round', round + 1, 'ms by client', batch);
  }
  samples.sort((a,b) => a-b);
  const percentile = p => samples[Math.ceil(samples.length * p) - 1];
  console.log({ verified: samples.length, medianMs: percentile(.5), p95Ms: percentile(.95) });
} finally {
  for (const c of clients) c.close();
}
