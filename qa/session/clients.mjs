// Exercise real clients against an echo endpoint. No windows, screen or shell
// operations are performed. Keep every client on the same disposable profile.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentIpcServer } from '../../src/main/agentIpc.ts';

const paths = process.argv.slice(2).map(file => resolve(file));
if (paths.length < 3) {
  throw Error('Pass the Electron executable, native console client and one or more Node pairkite.cjs files.');
}
const [electron, native, ...packages] = paths;
const home = mkdtempSync(join(tmpdir(), 'zoop-check-'));
const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home, PAIRKITE_PROFILE: home };
delete env.ELECTRON_RUN_AS_NODE;
const server = new AgentIpcServer(home, async request => request);
const clients = [
  { file: electron, args: ['--user-data-dir=' + home], embedded: true },
  { file: native, args: [] },
  ...packages.map(file => ({ file: process.execPath, args: [file] })),
];

async function invoke(client, command) {
  const args = [...client.args];
  if (command) {
    if (client.embedded) args.push('--cli');
    args.push(...command.split(' '));
  } else {
    args.push(client.embedded ? '--mcp' : 'mcp');
  }
  const output = await new Promise((done, fail) => {
    const child = execFile(client.file, args, { env, timeout: 15000, cwd: home }, (err, stdout) => {
      if (err) fail(err);
      else done(stdout);
    });
    child.stdin.on('error', fail);
    child.stdin.end(command ? '' : '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  });
  const reply = JSON.parse(output);
  return command ? reply : reply.result.tools;
}

const commands = [
  'session',
  'status',
  'wait',
  'windows --group --app Text',
  'snapshot w-1 w-2',
  'snapshot w-1 --query Name --visual-fallback',
  'click --verify @abc:e1',
  'right-click @abc:e1',
  'scroll @abc:e1 down 2',
  'set-value --verify @abc:e1 --literal',
  'press w-1 ctrl+l',
  'window focus w-1',
  'window quit w-1 Test',
  'launch Text Edit',
  'surface notification-center',
  'terminal echo Fixture',
  'batch focus w-1 press w-1 ctrl+l find w-1 Address',
  'batch click @abc:e1 wait-for w-1 Ready',
  'batch [{"op":"windows"}]',
  'local start',
  'local stop',
  'local session',
  'local windows',
  'local snapshot w-1',
  'history 100',
  'shell open',
  'shell line abc echo fixture',
  'shell read abc',
  'shell interrupt abc',
  'shell close abc',
  'record start',
  'record stop',
  'record status',
  'photo',
  'clip 2',
  'point abc 3 4 hi',
  '--agent web team claim w-1 --task Check --wait 100',
  '--agent web team release',
  '--agent web snapshot w-1',
  'local --agent web photo w-1',
];

try {
  await server.start();
  const schemas = await invoke(clients[0]);
  assert(schemas.length > 0);
  for (const client of clients.slice(1)) assert.deepEqual(await invoke(client), schemas);
  for (const command of commands) {
    const request = await invoke(clients[0], command);
    assert.ok(request.kind, command);
    for (const client of clients.slice(1)) {
      assert.deepEqual(await invoke(client, command), request, command);
    }
  }
  console.log(`PASS · ${clients.length} clients, ${schemas.length} MCP schemas and ${commands.length} CLI requests matched`);
} finally {
  server.stop();
  rmSync(home, { recursive: true, force: true });
}
