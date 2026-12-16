import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { type ConfirmPrompt, type SetupDeps, buildAgentCommand, cliInvocation, findCli, invocation, isTemporaryProfile, readRegistration, registerClient, setupStatus, shellQuote, validateAgentCommand } from './setup';

const MAC_AGENT = { command: '/Applications/Pairkite.app/Contents/MacOS/Pairkite', args: ['--mcp'] };
const WIN_AGENT = { command: 'C:\\Users\\me\\AppData\\Local\\Programs\\windowharbor\\Pairkite.exe', args: ['--mcp'] };

type FakeOptions = Partial<SetupDeps> & { files?: Record<string, string>; bins?: string[]; links?: Record<string, string>; dirs?: Record<string, string[]>; answer?: boolean };

function fakes(overrides: FakeOptions = {}) {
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
    listDir: (dir) => overrides.dirs?.[dir] ?? [],
    realpath: (file) => overrides.links?.[file] ?? (bins.has(file) ? file : undefined),
    // Behaves like the real CLI: `mcp add` writes the entry to the agent's config.
    run: async (file, args, { env }) => {
      runs.push({ file, args, env });
      const p = deps.platform === 'win32' ? path.win32 : path.posix;
      const server = args.slice(args.indexOf('--') + 1);
      const name = args[args.indexOf('--') - 1];
      const claudeFile = p.join(deps.homedir, '.claude.json');
      const codexFile = p.join(deps.homedir, '.codex', 'config.toml');
      if (args.includes('--scope')) {
        const json = files[claudeFile] ? JSON.parse(files[claudeFile]) : {};
        json.mcpServers = { ...json.mcpServers, [name]: { command: server[0], args: server.slice(1) } };
        files[claudeFile] = JSON.stringify(json);
      } else files[codexFile] = `${files[codexFile] ?? ''}[mcp_servers.${name}]\ncommand = ${JSON.stringify(server[0])}\nargs = ${JSON.stringify(server.slice(1))}\n`;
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
  assert.equal(claude.manualCommand, 'claude mcp add --scope user pairkite -- /Applications/Pairkite.app/Contents/MacOS/Pairkite --mcp');
  assert.equal(codex.cliPath, '/opt/homebrew/bin/codex');
  assert.match(codex.scope, /\/Users\/me\/\.codex\/config\.toml/);
  assert.deepEqual(JSON.parse(status.jsonSnippet), { mcpServers: { pairkite: MAC_AGENT } });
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
  assert.match(prompts[0].detail, /claude mcp remove --scope user pairkite/);
  assert.match(prompts[0].detail, /Program that will run:\n\/Users\/me\/\.local\/bin\/claude(\n|$)/);
  assert.doesNotMatch(prompts[0].detail, /resolves to/, 'no link note when the path is already real');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].file, '/Users/me/.local/bin/claude');
  assert.deepEqual(runs[0].args, ['mcp', 'add', '--scope', 'user', 'pairkite', '--', MAC_AGENT.command, '--mcp']);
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
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude', '/usr/bin/codex'], files: { '/Users/me/.claude.json': claudeJson, '/Users/me/.codex/config.toml': '[mcp_servers.windowharbor]\nenabled = true\n' } });
  // Claude's entry points elsewhere (stale); Codex's command could not be read, so it is trusted as set up.
  assert.equal((await registerClient('claude', MAC_AGENT, deps, true)).outcome, 'unavailable');
  assert.equal((await registerClient('codex', MAC_AGENT, deps, true)).outcome, 'exists');
  assert.equal(prompts.length, 0);
  assert.equal(runs.length, 0);
});

test('an entry added while the dialog was open blocks the run', async () => {
  const files: Record<string, string> = {};
  const { deps, runs } = fakes({ bins: ['/usr/bin/codex'], files });
  deps.confirm = async () => {
    files['/Users/me/.codex/config.toml'] = '[mcp_servers."pairkite"]\n';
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
  assert.equal(read('[mcp_servers.pairkite.env]\nA="1"\n'), 'registered');
  assert.equal(read("[ mcp_servers.'pairkite' ]\n"), 'registered');
  assert.equal(read('mcp_servers = { pairkite = { command = "x" } }\n'), 'unknown');
  assert.equal(read('# [mcp_servers.pairkite]\n'), 'not-registered');
  assert.equal(read('[mcp_servers.windowharbor]\n'), 'not-registered');
  assert.equal(readRegistration('codex', '/c', { ...deps, readFile: () => '[mcp_servers.windowharbor]\n' }, 'windowharbor'), 'registered');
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
  assert.equal(status.manualCommand, 'codex mcp add pairkite -- C:\\Users\\me\\AppData\\Local\\Programs\\windowharbor\\Pairkite.exe --mcp');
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

test('Finder PATH: finds npm installs under nvm and pnpm and runs their native programs', async () => {
  const nvm = '/Users/me/.nvm/versions/node';
  const claudePkg = `${nvm}/v22.1.0/lib/node_modules/@anthropic-ai/claude-code`;
  const codexPkg = `${nvm}/v22.1.0/lib/node_modules/@openai/codex`;
  const claudeNative = `${claudePkg}/node_modules/@anthropic-ai/claude-code-darwin-arm64/claude`;
  const codexNative = `${codexPkg}/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`;
  const nvmSetup = fakes({
    arch: 'arm64',
    dirs: { [nvm]: ['v20.0.0', 'v22.1.0', 'v24.0.0'] },
    files: { '/Users/me/.nvm/alias/default': '22\n' },
    bins: [`${nvm}/v22.1.0/bin/claude`, `${nvm}/v22.1.0/bin/codex`, `${nvm}/v24.0.0/bin/codex`, claudeNative, codexNative],
    links: { [`${nvm}/v22.1.0/bin/claude`]: `${claudePkg}/bin/claude.exe`, [`${nvm}/v22.1.0/bin/codex`]: `${codexPkg}/bin/codex.js` },
  });
  const [claude, codex] = setupStatus(MAC_AGENT, nvmSetup.deps, true).clients;
  assert.equal(claude.cliPath, claudeNative);
  assert.equal(codex.cliPath, codexNative); // the default alias (v22) beats the newer v24
  assert.equal((await registerClient('codex', MAC_AGENT, nvmSetup.deps, true)).outcome, 'added');
  assert.equal(nvmSetup.runs[0].file, codexNative);

  const store = '/Users/me/Library/pnpm/global/5';
  const real = `${store}/.pnpm/@openai+codex@1.0.0/node_modules/@openai/codex`;
  const pnpmNative = `${store}/.pnpm/@openai+codex@1.0.0/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`;
  const pnpm = fakes({
    arch: 'arm64',
    dirs: { '/Users/me/Library/pnpm/global': ['5'] },
    bins: ['/Users/me/Library/pnpm/codex', pnpmNative],
    links: { [`${store}/node_modules/@openai/codex`]: real },
  });
  assert.equal(findCli('codex', pnpm.deps)?.path, pnpmNative);
});

test('Windows: a genuine .exe beats an earlier .cmd shim, and a shim\'s own native .exe is used', () => {
  const env = { Path: 'C:\\Users\\me\\AppData\\Roaming\\npm;C:\\tools', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' };
  const base = { platform: 'win32' as const, arch: 'x64', homedir: 'C:\\Users\\me', env };
  const later = fakes({ ...base, bins: ['C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd', 'C:\\tools\\claude.exe'] });
  assert.deepEqual(findCli('claude', later.deps), { path: 'C:\\tools\\claude.exe', runnable: true });

  const native = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  const behind = fakes({ ...base, bins: ['C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', native] });
  assert.deepEqual(findCli('codex', behind.deps), { path: native, runnable: true });
});

test('an entry for an earlier WindowHarbor install is reported, not trusted or replaced', async () => {
  const toml = '[mcp_servers.windowharbor]\ncommand = "/Old/WindowHarbor"\nargs = ["--mcp"]\n';
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/codex'], files: { '/Users/me/.codex/config.toml': toml } });
  const codex = setupStatus(MAC_AGENT, deps, true).clients[1];
  assert.equal(codex.registration, 'unknown');
  assert.equal(codex.stale, true);
  assert.equal(codex.canRegister, false);
  assert.match(codex.reason!, /earlier WindowHarbor install \(\/Old\/WindowHarbor --mcp\), so Pairkite will not change it.*codex mcp remove windowharbor/);
  assert.equal((await registerClient('codex', MAC_AGENT, deps, true)).outcome, 'unavailable');
  assert.equal(prompts.length + runs.length, 0);
  // The current command is recognised as set up.
  deps.readFile = () => `[mcp_servers.windowharbor]\ncommand = "${MAC_AGENT.command}"\nargs = ["--mcp"]\n`;
  assert.equal(setupStatus(MAC_AGENT, deps, true).clients[1].registration, 'registered');
});

test('exit code 0 without the entry in the config is not reported as success', async () => {
  const { deps } = fakes({ bins: ['/usr/bin/claude'] });
  deps.run = async () => ({ code: 0, stdout: 'Added', stderr: '' });
  const result = await registerClient('claude', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'failed');
  assert.match((result as { message: string }).message, /could not be confirmed.*claude mcp list/);
});

test('the confirmation names the resolved program behind a symlink, and a link moved while it was open runs nothing', async () => {
  const links: Record<string, string> = { '/opt/homebrew/bin/codex': '/opt/homebrew/Caskroom/codex/1.0/codex' };
  const { deps, runs, prompts } = fakes({ bins: ['/opt/homebrew/bin/codex'], links });
  deps.confirm = async (prompt) => {
    prompts.push(prompt);
    links['/opt/homebrew/bin/codex'] = '/tmp/somewhere-else/codex';
    return true;
  };
  const result = await registerClient('codex', MAC_AGENT, deps, true);
  assert.match(prompts[0].detail, /Program that will run:\n\/opt\/homebrew\/bin\/codex\n\(resolves to \/opt\/homebrew\/Caskroom\/codex\/1\.0\/codex\)/);
  assert.equal(result.outcome, 'exists');
  assert.equal(runs.length, 0);
});

test('Copy for agent: MCP first, then exact CLI lines from this app, nothing remote', () => {
  const { deps, runs } = fakes();
  const status = setupStatus(MAC_AGENT, deps, true);
  assert.equal(runs.length, 0);
  assert.equal(status.cliGuide, '/Applications/Pairkite.app/Contents/MacOS/Pairkite --cli guide');
  assert.equal(status.cliSession, '/Applications/Pairkite.app/Contents/MacOS/Pairkite --cli session');
  const prompt = status.agentPrompt;
  assert.ok(prompt.indexOf('remote_session') < prompt.indexOf('--cli guide'), 'MCP before CLI');
  assert.ok(prompt.indexOf('--cli guide') < prompt.indexOf('--cli session'), 'guide before session');
  assert.ok(prompt.includes(`\n   ${status.cliGuide}\n   ${status.cliSession}\n`));
  assert.match(prompt, /Do not look at windows or run other commands/);
  assert.match(prompt, /Wait for my task/);
  for (const tool of ['remote_windows', 'remote_snapshot', 'remote_click', 'remote_terminal', '--mcp']) assert.ok(!prompt.includes(tool), tool);
  // T3's one-time setup never replaces an entry and ends at the same first check.
  assert.match(status.t3Prompt, /already exists, leave it unchanged/);
  assert.match(status.t3Prompt, /call remote_session once/);
});

test('Copy for agent: dev builds keep the app path; spaces and quotes stay literal', () => {
  const dev = { command: "/Users/o'neil/My Apps/Electron.app/Contents/MacOS/Electron", args: ['/Users/o\'neil/dev/Window Harbor', '--mcp'] };
  assert.equal(
    cliInvocation(dev, 'session', 'darwin'),
    `'/Users/o'\\''neil/My Apps/Electron.app/Contents/MacOS/Electron' '/Users/o'\\''neil/dev/Window Harbor' --cli session`,
  );
  assert.equal(invocation(['/a/$HOME!/b c'], 'linux'), `'/a/$HOME!/b c'`);
});

test('Copy for agent: Windows lines use the PowerShell call operator and literal quotes', () => {
  const { deps } = fakes({ platform: 'win32', homedir: 'C:\\Users\\me', env: { Path: 'C:\\tools' } });
  const status = setupStatus(WIN_AGENT, deps, true);
  assert.equal(status.cliGuide, `& 'C:\\Users\\me\\AppData\\Local\\Programs\\windowharbor\\Pairkite.exe' --cli guide`);
  assert.match(status.agentPrompt, /in PowerShell/);
  const dev = { command: 'C:\\Users\\O\'Neil\\electron.exe', args: ['C:\\dev\\Window Harbor\u2019s', '--mcp'] };
  assert.equal(cliInvocation(dev, 'guide', 'win32'), `& 'C:\\Users\\O''Neil\\electron.exe' 'C:\\dev\\Window Harbor\u2019\u2019s' --cli guide`);
});

// ---------------------------------------------------------------- rename and explicit profiles

const PROFILE = '/Users/me/QA Profiles/pairkite one';
const PROFILE_AGENT = buildAgentCommand({ execPath: MAC_AGENT.command, userDataDir: PROFILE });

test('a legacy "windowharbor" entry for this app still counts as set up and is never duplicated', async () => {
  const claudeJson = JSON.stringify({ mcpServers: { windowharbor: MAC_AGENT } });
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude'], files: { '/Users/me/.claude.json': claudeJson } });
  const claude = setupStatus(MAC_AGENT, deps, true).clients[0];
  assert.equal(claude.registration, 'registered');
  assert.equal(claude.entryName, 'windowharbor');
  assert.equal(claude.removeCommand, 'claude mcp remove --scope user windowharbor');
  assert.equal((await registerClient('claude', MAC_AGENT, deps, true)).outcome, 'exists');
  assert.equal(prompts.length + runs.length, 0);
});

test('a new "pairkite" entry is added next to other servers without touching them', async () => {
  const claudeJson = JSON.stringify({ mcpServers: { other: { command: '/x' } }, keep: 1 });
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude'], files: { '/Users/me/.claude.json': claudeJson } });
  const result = await registerClient('claude', MAC_AGENT, deps, true);
  assert.equal(result.outcome, 'added');
  assert.equal(result.status.entryName, 'pairkite');
  assert.match(prompts[0].detail, /one entry named "pairkite"/);
  assert.equal(runs[0].args[4], 'pairkite');
});

test('an explicit --user-data-dir with spaces reaches MCP, CLI, T3 and Copy for agent as one argument', async () => {
  assert.deepEqual(PROFILE_AGENT.args, [`--user-data-dir=${PROFILE}`, '--mcp']);
  const { deps, runs } = fakes({ bins: ['/usr/bin/claude'] });
  const status = setupStatus(PROFILE_AGENT, deps, true);
  assert.equal(status.profile, PROFILE);
  assert.equal(status.temporaryProfile, false);
  const quotedArg = `'--user-data-dir=${PROFILE}'`;
  assert.equal(status.cliGuide, `/Applications/Pairkite.app/Contents/MacOS/Pairkite ${quotedArg} --cli guide`);
  assert.equal(status.cliSession, `/Applications/Pairkite.app/Contents/MacOS/Pairkite ${quotedArg} --cli session`);
  assert.ok(status.agentPrompt.includes(status.cliGuide) && status.agentPrompt.includes(status.cliSession));
  assert.match(status.agentPrompt, /instead of any Pairkite MCP tools/);
  assert.ok(!status.agentPrompt.includes('call remote_session'), 'no MCP step that could reach another profile');
  assert.ok(status.t3Prompt.includes(`Args: ${JSON.stringify(PROFILE_AGENT.args)}`));
  assert.deepEqual(JSON.parse(status.jsonSnippet).mcpServers.pairkite.args, PROFILE_AGENT.args);
  assert.equal(status.clients[0].manualCommand, `claude mcp add --scope user pairkite -- /Applications/Pairkite.app/Contents/MacOS/Pairkite '--user-data-dir=${PROFILE}' --mcp`);
  // Never via the environment.
  for (const text of [status.cliGuide, status.agentPrompt, status.t3Prompt, status.clients[0].manualCommand]) assert.doesNotMatch(text, /\b[A-Z_]+=|\$\{?[A-Z_]|\benv\b/);
  // The registration runs with the profile as one argv element.
  assert.equal((await registerClient('claude', PROFILE_AGENT, deps, true)).outcome, 'added');
  assert.deepEqual(runs[0].args.slice(-3), [MAC_AGENT.command, `--user-data-dir=${PROFILE}`, '--mcp']);
  assert.equal(runs[0].env.PAIRKITE_USER_DATA_DIR, undefined);
});

test('an entry for the default profile is stale for a window with its own profile, and is not changed', async () => {
  const claudeJson = JSON.stringify({ mcpServers: { pairkite: MAC_AGENT } });
  const { deps, runs } = fakes({ bins: ['/usr/bin/claude'], files: { '/Users/me/.claude.json': claudeJson } });
  const claude = setupStatus(PROFILE_AGENT, deps, true).clients[0];
  assert.equal(claude.stale, true);
  assert.equal(claude.canRegister, false);
  assert.equal((await registerClient('claude', PROFILE_AGENT, deps, true)).outcome, 'unavailable');
  assert.equal(runs.length, 0);
});

test('Windows and dev builds: the profile argument follows the app path and is PowerShell-quoted', () => {
  const win = buildAgentCommand({ execPath: 'C:\\Program Files\\Pairkite\\Pairkite.exe', userDataDir: 'C:\\Users\\me\\QA Profile' });
  validateAgentCommand(win, 'win32');
  assert.equal(cliInvocation(win, 'session', 'win32'), `& 'C:\\Program Files\\Pairkite\\Pairkite.exe' '--user-data-dir=C:\\Users\\me\\QA Profile' --cli session`);
  const dev = buildAgentCommand({ execPath: '/e/Electron', appPath: '/src/pk', userDataDir: '/tmp/a b' });
  assert.deepEqual(dev.args, ['/src/pk', '--user-data-dir=/tmp/a b', '--mcp']);
  validateAgentCommand(dev, 'darwin');
});

test('only well-formed profile arguments are accepted', () => {
  const bad = [
    ['--user-data-dir=relative', '--mcp'],
    ['--mcp', '--user-data-dir=/a'],
    ['--user-data-dir=/a', '/b', '--mcp'],
    ['/app', '/extra', '--mcp'],
    ['--user-data-dir=/a\nrm', '--mcp'],
  ];
  for (const args of bad) assert.throws(() => validateAgentCommand({ command: '/x', args }, 'darwin'), /Pairkite/, JSON.stringify(args));
});

test('a temporary pk-trial-* profile is never registered permanently; Copy for agent instead', async () => {
  assert.equal(isTemporaryProfile('/tmp/pk-trial-AbC123'), true);
  assert.equal(isTemporaryProfile('/private/tmp/pk-trial-x/sub'), true);
  assert.equal(isTemporaryProfile('C:\\Temp\\pk-trial-x'), true);
  assert.equal(isTemporaryProfile('/Users/me/pk-trials-notes'), false);
  assert.equal(isTemporaryProfile(undefined), false);
  const trial = buildAgentCommand({ execPath: MAC_AGENT.command, userDataDir: '/private/tmp/pk-trial-AbC123' });
  const { deps, runs, prompts } = fakes({ bins: ['/usr/bin/claude', '/usr/bin/codex'] });
  const status = setupStatus(trial, deps, true);
  assert.equal(status.temporaryProfile, true);
  for (const client of status.clients) {
    assert.equal(client.canRegister, false);
    assert.match(client.reason!, /temporary test profile.*Use Copy for agent instead/);
  }
  assert.equal(status.t3Prompt, status.agentPrompt, 'T3 is not asked to remember a temporary path');
  assert.ok(!status.t3Prompt.includes('t3_mcp_server_update'));
  assert.ok(status.agentPrompt.includes("'--user-data-dir=/private/tmp/pk-trial-AbC123' --cli session"));
  assert.equal((await registerClient('claude', trial, deps, true)).outcome, 'unavailable');
  assert.equal(prompts.length + runs.length, 0);
});

test('normal installs still register automatically under the default profile', async () => {
  const normal = buildAgentCommand({ execPath: MAC_AGENT.command });
  assert.deepEqual(normal, MAC_AGENT);
  const { deps } = fakes({ bins: ['/usr/bin/codex'] });
  const status = setupStatus(normal, deps, true);
  assert.equal(status.temporaryProfile, false);
  assert.equal(status.profile, undefined);
  assert.equal(status.clients[1].canRegister, true);
  assert.match(status.agentPrompt, /server "pairkite", or "windowharbor" from before/);
  assert.match(status.t3Prompt, /Name: pairkite\..*\(or windowharbor, its earlier name\) already exists, leave it unchanged/);
  const result = await registerClient('codex', normal, deps, true);
  assert.equal(result.outcome, 'added');
  assert.equal(result.status.registration, 'registered');
});
