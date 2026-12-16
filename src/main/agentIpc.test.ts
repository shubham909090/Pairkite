import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { AgentIpcServer, IpcUnavailableError, callAgentIpc, endpointFile, readEndpoint } from './agentIpc';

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
