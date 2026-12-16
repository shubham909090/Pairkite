import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseCliArgs } from './cli';
import { createMcpHandler, serveStdio } from './mcpServer';
import { openStdin } from './stdin';
import type { LocalRequest } from './tools';

// Every wait below is bounded, so a stdin regression fails fast instead of hanging the run.
const TEST_TIMEOUT_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms: ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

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

test('stdio transport answers line by line', { timeout: TEST_TIMEOUT_MS }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveStdio(async () => ({}), '0.1.0', input, output);
  const lines: string[] = [];
  output.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)));
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\nnot json\n');
  input.end();
  await within(done, 5_000, 'serveStdio to finish');
  await sleep(10);
  const replies = lines.map((line) => JSON.parse(line));
  assert.deepEqual(replies.find((r) => r.id === 1), { jsonrpc: '2.0', id: 1, result: {} });
  assert.equal(replies.find((r) => r.id === null).error.code, -32700);
});

// Regression: Electron's Windows main process hands out a process.stdin that is
// already at EOF. The win32 path must read the inherited fd 0 pipe instead and
// keep serving while the parent holds stdin open.
test('win32 stdin reads the inherited pipe and serves until it closes', { timeout: TEST_TIMEOUT_MS }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wh-stdin-'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const script = path.join(dir, 'child.mts');
    const url = (file: string) => pathToFileURL(path.join(import.meta.dirname, file)).href;
    writeFileSync(
      script,
      `import { openStdin } from ${JSON.stringify(url('stdin.ts'))};
import { serveStdio } from ${JSON.stringify(url('mcpServer.ts'))};
const { stream, kind } = openStdin('win32');
await serveStdio(async () => ({}), '0.1.0', stream, process.stdout);
process.stderr.write(kind);`,
    );
    const proc = spawn(process.execPath, ['--import', 'tsx', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d));
    proc.stderr.on('data', (d) => (stderr += d));
    const exit = new Promise<number | null>((r) => proc.on('exit', r));
    let exited = false;
    void exit.then(() => (exited = true));

    proc.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    const deadline = Date.now() + 10_000;
    while (!stdout.includes('\n') && !exited && Date.now() < deadline) await sleep(20);
    assert.ok(stdout.includes('\n'), `no reply from the child (exited: ${exited}): ${stderr}`);
    assert.equal(JSON.parse(stdout.split('\n')[0]).result.serverInfo.name, 'windowharbor', stderr);
    await sleep(200);
    assert.equal(exited, false, 'server must stay up while stdin is open');

    proc.stdin.end();
    assert.equal(await within(exit, 5_000, 'child exit after stdin closed'), 0, stderr);
    assert.equal(stderr, 'pipe');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('win32 stdin redirected from a file reads to EOF', { timeout: TEST_TIMEOUT_MS }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wh-stdin-'));
  const file = path.join(dir, 'in.txt');
  writeFileSync(file, 'hello\n');
  const fd = openSync(file, 'r');
  try {
    const { stream, kind } = openStdin('win32', fd);
    assert.equal(kind, 'file');
    assert.equal(await within(readAll(stream), 5_000, 'reading the file to EOF'), 'hello\n');
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
});

// A device is neither a regular file nor a handle net.Socket accepts: it must fall back to fs.
test('win32 stdin from the null device falls back to a file stream', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fd = openSync(devNull, 'r');
  try {
    const { stream, kind } = openStdin('win32', fd);
    assert.equal(kind, 'file');
    assert.equal(await within(readAll(stream), 5_000, 'reading the null device to EOF'), '');
  } finally {
    closeSync(fd);
  }
});

test('non-Windows keeps process.stdin', () => {
  assert.equal(openStdin('darwin').stream, process.stdin);
});

test('cli argument parsing', () => {
  assert.deepEqual(parseCliArgs(['terminal', 'echo', 'hi']), { kind: 'engine', request: { op: 'terminal', command: 'echo hi' } });
  assert.deepEqual(parseCliArgs(['set-value', 'e1', 'a', 'b']), { kind: 'engine', request: { op: 'setValue', ref: 'e1', text: 'a b' } });
  assert.throws(() => parseCliArgs(['snapshot']));
  assert.throws(() => parseCliArgs(['bogus']));
});
