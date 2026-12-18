import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { AgentIpcServer, IpcUnavailableError, callAgentIpc, endpointFile, readEndpoint, readPrivateFile, writePrivateFileAtomic } from './agentIpc';

const dir = mkdtempSync(path.join(os.tmpdir(), 'td-ipc-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('round trip with the right token; wrong token is refused', async () => {
  const server = new AgentIpcServer(dir, async (request) => {
    if ((request as { fail?: boolean }).fail) throw new Error('nope');
    return { echo: request };
  });
  const endpoint = await server.start();
  try {
    assert.deepEqual(readEndpoint(dir), endpoint);
    if (process.platform !== 'win32') {
      assert.equal(statSync(endpointFile(dir)).mode & 0o077, 0, 'endpoint file is private to the user');
      assert.equal(statSync(endpoint.path).mode & 0o077, 0, 'socket is private to the user');
    }
    assert.deepEqual(await callAgentIpc(endpoint, { kind: 'session' }), { echo: { kind: 'session' } });
    await assert.rejects(callAgentIpc(endpoint, { fail: true }), /nope/);
    await assert.rejects(callAgentIpc({ ...endpoint, token: 'f'.repeat(64) }, {}), /Unauthorized/);
  } finally {
    server.stop();
  }
  assert.throws(() => readEndpoint(dir), IpcUnavailableError);
});

test('a stale endpoint reports that the app is not running', async () => {
  const stale = { path: process.platform === 'win32' ? '\\\\.\\pipe\\windowharbor-test-missing' : path.join(dir, 'gone.sock'), token: 'x', pid: 1 };
  await assert.rejects(callAgentIpc(stale, {}), IpcUnavailableError);
});

test('the endpoint file replaces a stale loose-permission file and a planted symlink without following it', { skip: process.platform === 'win32' }, async () => {
  const own = mkdtempSync(path.join(os.tmpdir(), 'td-ipc-stale-'));
  try {
    const file = endpointFile(own);
    // A stale file from an older run, readable by everyone.
    writeFileSync(file, '{"path":"/old","token":"old","pid":1}', { mode: 0o644 });
    chmodSync(file, 0o644);
    assert.throws(() => readEndpoint(own), IpcUnavailableError, 'a loose-permission file is not trusted');
    const target = path.join(own, 'elsewhere.txt');
    writeFileSync(target, 'untouched');
    const leftover = path.join(own, `.agent-endpoint.json.${'a'.repeat(16)}.tmp`);
    writeFileSync(leftover, 'partial');

    const first = new AgentIpcServer(own, async () => null);
    const endpoint = await first.start();
    try {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(readEndpoint(own), endpoint);
      assert.equal(existsSync(leftover), false, 'a crashed run leaves no temp file behind for long');
    } finally {
      first.stop();
    }

    // A symlink planted at the endpoint path is replaced, never written through.
    symlinkSync(target, file);
    assert.throws(() => readEndpoint(own), IpcUnavailableError, 'a symlink is never read');
    const second = new AgentIpcServer(own, async () => null);
    await second.start();
    try {
      assert.equal(lstatSync(file).isSymbolicLink(), false);
      assert.equal(readFileSync(target, 'utf8'), 'untouched');
      assert.equal(statSync(file).mode & 0o777, 0o600);
    } finally {
      second.stop();
    }
    assert.deepEqual(readdirSync(own).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
});

test('atomic private write keeps 0600 under a permissive umask', { skip: process.platform === 'win32' }, () => {
  const own = mkdtempSync(path.join(os.tmpdir(), 'td-ipc-umask-'));
  try {
    const file = path.join(own, 'x.json');
    writePrivateFileAtomic(file, 'one');
    writePrivateFileAtomic(file, 'two');
    assert.equal(readPrivateFile(file), 'two');
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
});

test('a large desktop read can span several IPC packets', async () => {
  const folder=mkdtempSync(path.join(dir,'large-'));
  const data='x'.repeat(1500000);
  const ipc=new AgentIpcServer(folder,async()=>data);
  try{
    const ep=await ipc.start();
    assert.equal((await callAgentIpc(ep,{kind:'session'}) as string).length,data.length);
  }finally{ipc.stop()}
});

test('reused sockets authenticate each call, keep parallel results isolated and close on stop',async()=>{
  const server=new AgentIpcServer(dir,async request=>request);
  const ep=await server.start();
  try{
    for(let i=0;i<8;i++)assert.equal(await callAgentIpc(ep,i),i);
    const values=[1,2,3,4,5,6];
    assert.deepEqual(await Promise.all(values.map(i=>callAgentIpc(ep,i))),values);
    await assert.rejects(callAgentIpc({...ep,token:'0'.repeat(64)},3),/Unauthorized/);
  }finally{server.stop()}
  await assert.rejects(callAgentIpc(ep,42,1000));
});
