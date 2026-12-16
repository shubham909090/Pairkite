import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ConfirmPrompt, type SetupDeps, findCli, readRegistration, registerClient, setupStatus, shellQuote } from './setup';

const MAC_AGENT = { command: '/Applications/WindowHarbor.app/Contents/MacOS/WindowHarbor', args: ['--mcp'] };
const WIN_AGENT = { command: 'C:\\Program Files\\WindowHarbor\\WindowHarbor.exe', args: ['--mcp'] };

function fakes(overrides: Partial<SetupDeps> & { files?: Record<string, string>; bins?: string[]; answer?: boolean } = {}) {
  const runs: { file: string; args: string[]; env: Record<string, string | undefined> }[] = [];
  const prompts: ConfirmPrompt[] = [];
  const files = overrides.files ?? {};
  const bins = new Set(overrides.bins ?? []);
  const deps: SetupDeps = {
    platform: 'darwin',
    env: { PATH: '/usr/bin:/bin' },
    homedir: '/Users/me',
    isExecutable: (file) => bins.has(file),
    readFile: (file) => files[file],
    run: async (file, args, { env }) => {
      runs.push({ file, args, env });
      return { code: 0, stdout: '', stderr: '' };
    },
    confirm: async (prompt) => {
      prompts.push(prompt);
      return overrides.answer ?? true;
    },
    ...overrides,
  };
  return { deps, runs, prompts };
}

test('status only reads files and finds CLIs outside the minimal Finder PATH', () => {
  const { deps, runs } = fakes({ bins: ['/Users/me/.local/bin/claude', '/opt/homebrew/bin/codex'] });
  const status = setupStatus(MAC_AGENT, deps, true);
  assert.equal(runs.length, 0);
  const [claude, codex] = status.clients;
  assert.equal(claude.cliPath, '/Users/me/.local/bin/claude');
  assert.equal(claude.canRegister, true);
  assert.equal(claude.registration, 'not-registered');
  assert.match(claude.scope, /\/Users\/me\/\.claude\.json/);
  assert.equal(claude.manualCommand, 'claude mcp add --scope user windowharbor -- /Applications/WindowHarbor.app/Contents/MacOS/WindowHarbor --mcp');
  assert.equal(codex.cliPath, '/opt/homebrew/bin/codex');
  assert.match(codex.scope, /\/Users\/me\/\.codex\/config\.toml/);
  assert.deepEqual(JSON.parse(status.jsonSnippet), { mcpServers: { windowharbor: MAC_AGENT } });
  assert.match(status.t3Prompt, /t3_mcp_server_update/);
  assert.match(status.t3Prompt, /Do not edit any config files directly/);
});

test('dev builds never offer one-click registration', async () => {
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude'] });
  const status = setupStatus(MAC_AGENT, deps, false);
  assert.equal(status.clients[0].canRegister, false);
  const result = await registerClient('claude', MAC_AGENT, deps, false);
  assert.equal(result.outcome, 'unavailable');
  assert.equal(prompts.length, 0);
  assert.equal(runs.length, 0);
});

test('registration asks first, names the scope, and runs the official CLI without a shell', async () => {
  const { deps, runs, prompts } = fakes({ bins: ['/Users/me/.local/bin/claude'] });
  const result = await registerClient('claude', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'added');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].detail, /Claude Code user settings \(\/Users\/me\/\.claude\.json\)/);
  assert.match(prompts[0].detail, /claude mcp remove --scope user windowharbor/);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].file, '/Users/me/.local/bin/claude');
  assert.deepEqual(runs[0].args, ['mcp', 'add', '--scope', 'user', 'windowharbor', '--', MAC_AGENT.command, '--mcp']);
  assert.ok(runs[0].env.PATH!.startsWith('/Users/me/.local/bin:'));
});

test('cancelling the confirmation runs nothing', async () => {
  const { deps, runs } = fakes({ bins: ['/usr/bin/codex'], answer: false });
  const result = await registerClient('codex', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'cancelled');
  assert.equal(runs.length, 0);
});

test('an existing entry is never overwritten', async () => {
  const claudeJson = JSON.stringify({ mcpServers: { windowharbor: { command: '/old/path' } } });
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude', '/usr/bin/codex'], files: { '/Users/me/.claude.json': claudeJson, '/Users/me/.codex/config.toml': '[mcp_servers.windowharbor]\ncommand = "/old"\n' } });
  for (const id of ['claude', 'codex']) {
    const result = await registerClient(id, MAC_AGENT, deps, true);
    assert.equal(result.outcome, 'exists');
  }
  assert.equal(prompts.length, 0);
  assert.equal(runs.length, 0);
});

test('an entry added while the dialog was open blocks the run', async () => {
  const files: Record<string, string> = {};
  const { deps, runs } = fakes({ bins: ['/usr/bin/codex'], files });
  deps.confirm = async () => {
    files['/Users/me/.codex/config.toml'] = '[mcp_servers."windowharbor"]\n';
    return true;
  };
  const result = await registerClient('codex', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'exists');
  assert.equal(runs.length, 0);
});

test('unreadable or unparseable config is left alone', async () => {
  const { deps, runs } = fakes({ bins: ['/usr/bin/claude'], files: { '/Users/me/.claude.json': '{ not json' } });
  assert.equal((await registerClient('claude', MAC_AGENT, deps, true)).outcome, 'unavailable');
  deps.readFile = () => {
    throw new Error('EACCES');
  };
  assert.equal((await registerClient('claude', MAC_AGENT, deps, true)).outcome, 'unavailable');
  assert.equal(runs.length, 0);
});

test('codex config detection', () => {
  const { deps } = fakes();
  const read = (text: string) => readRegistration('codex', '/c', { ...deps, readFile: () => text });
  assert.equal(read('[mcp_servers.other]\ncommand="x"\n'), 'not-registered');
  assert.equal(read('[mcp_servers.windowharbor.env]\nA="1"\n'), 'registered');
  assert.equal(read("[ mcp_servers.'windowharbor' ]\n"), 'registered');
  assert.equal(read('mcp_servers = { windowharbor = { command = "x" } }\n'), 'unknown');
  assert.equal(read('# [mcp_servers.windowharbor]\n'), 'not-registered');
});

test('only known agents and only this app as the server', async () => {
  const { deps, runs } = fakes({ bins: ['/usr/bin/claude'] });
  await assert.rejects(registerClient('bash', MAC_AGENT, deps, true), /Unknown agent/);
  await assert.rejects(registerClient('claude', { command: 'relative/app', args: ['--mcp'] }, deps, true), /absolute/);
  await assert.rejects(registerClient('claude', { command: '/x', args: ['--evil'] }, deps, true), /Unexpected/);
  assert.equal(runs.length, 0);
});

test('Windows: runs a real .exe, but only gives instructions for npm .cmd shims', async () => {
  const base = { platform: 'win32' as const, homedir: 'C:\\Users\\me', env: { Path: 'C:\\tools;C:\\Users\\me\\AppData\\Roaming\\npm', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' } };
  const exe = fakes({ ...base, bins: ['C:\\Users\\me\\.local\\bin\\claude.exe'] });
  const result = await registerClient('claude', WIN_AGENT, exe.deps, true);
  assert.equal(result.outcome, 'added');
  assert.equal(exe.runs[0].file, 'C:\\Users\\me\\.local\\bin\\claude.exe');
  assert.equal(exe.runs[0].args.at(-2), WIN_AGENT.command);
  assert.ok(exe.runs[0].env.Path!.startsWith('C:\\Users\\me\\.local\\bin;'));

  const shim = fakes({ ...base, bins: ['C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'] });
  assert.equal(findCli('codex', shim.deps)?.runnable, false);
  const status = setupStatus(WIN_AGENT, shim.deps, true).clients[1];
  assert.equal(status.canRegister, false);
  assert.equal(status.manualCommand, 'codex mcp add windowharbor -- "C:\\Program Files\\WindowHarbor\\WindowHarbor.exe" --mcp');
  assert.equal((await registerClient('codex', WIN_AGENT, shim.deps, true)).outcome, 'unavailable');
  assert.equal(shim.runs.length, 0);
});

test('a failing CLI reports its last error line', async () => {
  const { deps } = fakes({ bins: ['/usr/bin/codex'] });
  deps.run = async () => ({ code: 1, stdout: '', stderr: 'warming up\nError: config locked\n' });
  const result = await registerClient('codex', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'failed');
  assert.match((result as { message: string }).message, /config locked/);
});

test('shell quoting', () => {
  assert.equal(shellQuote('/a/b', 'darwin'), '/a/b');
  assert.equal(shellQuote("/Users/o'neil/My App", 'darwin'), `'/Users/o'\\''neil/My App'`);
  assert.equal(shellQuote('C:\\Program Files\\x.exe', 'win32'), '"C:\\Program Files\\x.exe"');
});
