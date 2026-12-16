import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { parseCliArgs } from './cli';
import { createMcpHandler, serveStdio } from './mcpServer';
import type { LocalRequest } from './tools';

test('initialize, list and call tools', async () => {
  const seen: LocalRequest[] = [];
  const handle = createMcpHandler(async (request) => {
    seen.push(request);
    if (request.kind === 'engine' && request.request.op === 'terminal') throw new Error('not allowed');
    return { fine: true };
  }, '0.1.0');

  const init = (await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })) as any;
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'windowharbor');

  const list = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as any;
  assert.ok(list.result.tools.some((t: { name: string }) => t.name === 'remote_snapshot'));

  const ok = (await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'remote_click', arguments: { ref: 'e4' } } })) as any;
  assert.equal(ok.result.isError, false);
  assert.deepEqual(seen.at(-1), { kind: 'engine', request: { op: 'click', ref: 'e4' } });

  const bad = (await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'remote_terminal', arguments: { command: 'ls' } } })) as any;
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /not allowed/);

  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined);
  const unknown = (await handle({ jsonrpc: '2.0', id: 5, method: 'nope' })) as any;
  assert.equal(unknown.error.code, -32601);
});

test('stdio transport answers line by line', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveStdio(async () => ({}), '0.1.0', input, output);
  const lines: string[] = [];
  output.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)));
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\nnot json\n');
  input.end();
  await done;
  await new Promise((r) => setTimeout(r, 10));
  const replies = lines.map((line) => JSON.parse(line));
  assert.deepEqual(replies.find((r) => r.id === 1), { jsonrpc: '2.0', id: 1, result: {} });
  assert.equal(replies.find((r) => r.id === null).error.code, -32700);
});

test('cli argument parsing', () => {
  assert.deepEqual(parseCliArgs(['terminal', 'echo', 'hi']), { kind: 'engine', request: { op: 'terminal', command: 'echo hi' } });
  assert.deepEqual(parseCliArgs(['set-value', 'e1', 'a', 'b']), { kind: 'engine', request: { op: 'setValue', ref: 'e1', text: 'a b' } });
  assert.throws(() => parseCliArgs(['snapshot']));
  assert.throws(() => parseCliArgs(['bogus']));
});
