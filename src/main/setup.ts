// Agent setup: tells the person how to add WindowHarbor to their coding agent, and
// (only after an explicit click and a native confirmation) runs the agent's own
// official CLI to add it. Pure logic with injected effects so it can be tested
// with fakes; Electron wiring lives in setupIpc.ts.
//
// Safety rules enforced here:
//  - Only two known clients (Claude Code, Codex); the renderer can name one, nothing else.
//  - The server entry is always this app's own executable with --mcp (from main).
//  - Never overwrite: an existing "windowharbor" entry (or an unreadable config) blocks registration.
//  - No shell. On Windows only a real .exe is run; npm .cmd shims get manual instructions.
//  - Detection only reads files. Nothing is executed until the person confirms.

import path from 'node:path';

export const SERVER_NAME = 'windowharbor';

export type ClientId = 'claude' | 'codex';
export const CLIENT_IDS: readonly ClientId[] = ['claude', 'codex'];

export interface AgentCommand {
  command: string;
  args: string[];
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface SetupDeps {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  homedir: string;
  /** True for an existing regular file this user may execute. */
  isExecutable(file: string): boolean;
  /** File contents, or undefined if it does not exist. Throws if it exists but cannot be read. */
  readFile(file: string): string | undefined;
  /** Runs a program directly (never through a shell). */
  run(file: string, args: string[], options: { env: Record<string, string | undefined>; timeoutMs: number }): Promise<RunResult>;
  /** Native confirmation owned by the main process. Resolves true only if the person agreed. */
  confirm(prompt: ConfirmPrompt): Promise<boolean>;
}

export interface ConfirmPrompt {
  title: string;
  message: string;
  detail: string;
  confirmLabel: string;
}

export type Registration = 'registered' | 'not-registered' | 'unknown';

export interface ClientStatus {
  id: ClientId;
  name: string;
  /** Where the entry is written, in words a person understands. */
  scope: string;
  configPath: string;
  cliPath?: string;
  registration: Registration;
  /** True when a click can add it for the person. */
  canRegister: boolean;
  /** Why a click cannot add it (shown next to the manual command). */
  reason?: string;
  /** Exact command to paste into a terminal instead. */
  manualCommand: string;
  removeCommand: string;
}

export interface SetupStatus {
  serverName: string;
  command: string;
  args: string[];
  clients: ClientStatus[];
  /** Prompt for T3 Code's agent, which manages T3's own MCP settings. */
  t3Prompt: string;
  /** Generic stdio MCP config (Claude Desktop, Cursor, and similar apps). */
  jsonSnippet: string;
  /** The bare stdio command line. */
  rawCommand: string;
}

export type RegisterResult =
  | { outcome: 'added'; status: ClientStatus }
  | { outcome: 'cancelled' | 'exists' | 'unavailable' | 'failed'; message: string; status: ClientStatus };

const CLIENT_NAMES: Record<ClientId, string> = { claude: 'Claude Code', codex: 'Codex' };

// ---------------------------------------------------------------- quoting

/** Quotes one argument for the person's usual terminal (zsh/bash, or PowerShell/cmd on Windows). */
export function shellQuote(value: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(value)) return value;
  if (platform === 'win32') return `"${value.replace(/"/g, '""')}"`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function commandLine(parts: string[], platform: NodeJS.Platform): string {
  return parts.map((part) => shellQuote(part, platform)).join(' ');
}

// ---------------------------------------------------------------- per-client facts

function addArgs(id: ClientId, agent: AgentCommand): string[] {
  const server = ['--', agent.command, ...agent.args];
  return id === 'claude' ? ['mcp', 'add', '--scope', 'user', SERVER_NAME, ...server] : ['mcp', 'add', SERVER_NAME, ...server];
}

function removeArgs(id: ClientId): string[] {
  return id === 'claude' ? ['mcp', 'remove', '--scope', 'user', SERVER_NAME] : ['mcp', 'remove', SERVER_NAME];
}

function configPath(id: ClientId, deps: SetupDeps): string {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  if (id === 'claude') {
    const dir = deps.env.CLAUDE_CONFIG_DIR?.trim();
    return dir ? p.join(dir, '.claude.json') : p.join(deps.homedir, '.claude.json');
  }
  const dir = deps.env.CODEX_HOME?.trim();
  return p.join(dir || p.join(deps.homedir, '.codex'), 'config.toml');
}

function scopeText(id: ClientId, file: string): string {
  return id === 'claude'
    ? `your Claude Code user settings (${file}), for all your projects`
    : `your Codex settings (${file}), used by the Codex CLI and IDE extension`;
}

/** Reads the client's config without running anything. Never guesses "not registered" on error. */
export function readRegistration(id: ClientId, file: string, deps: SetupDeps): Registration {
  let text: string | undefined;
  try {
    text = deps.readFile(file);
  } catch {
    return 'unknown';
  }
  if (text === undefined || text.trim() === '') return 'not-registered';
  if (id === 'claude') {
    try {
      const json = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
      const servers = json && typeof json === 'object' ? json.mcpServers : undefined;
      return servers && typeof servers === 'object' && Object.hasOwn(servers, SERVER_NAME) ? 'registered' : 'not-registered';
    } catch {
      return 'unknown';
    }
  }
  // TOML: [mcp_servers.windowharbor], quoted forms, or a sub-table like [mcp_servers.windowharbor.env].
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${SERVER_NAME}|"${SERVER_NAME}"|'${SERVER_NAME}')\\s*[\\].]`, 'm');
  const inline = new RegExp(`^\\s*mcp_servers\\s*\\.\\s*(?:${SERVER_NAME}|"${SERVER_NAME}")\\s*[.=]`, 'm');
  if (header.test(text) || inline.test(text)) return 'registered';
  // An inline table form (mcp_servers = { windowharbor = ... }) is rare; refuse to guess.
  if (/^\s*mcp_servers\s*=/m.test(text)) return 'unknown';
  return 'not-registered';
}

// ---------------------------------------------------------------- locating the official CLI

function searchDirs(deps: SetupDeps): string[] {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const fromPath = (deps.env.PATH ?? deps.env.Path ?? '').split(deps.platform === 'win32' ? ';' : ':').filter(Boolean);
  // Apps opened from Finder get a minimal PATH, so also look where the official installers put the CLIs.
  const home = deps.homedir;
  const extra =
    deps.platform === 'win32'
      ? [p.join(home, '.local', 'bin'), deps.env.APPDATA ? p.join(deps.env.APPDATA, 'npm') : '']
      : [
          p.join(home, '.local', 'bin'),
          p.join(home, '.claude', 'local'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          p.join(home, '.npm-global', 'bin'),
          p.join(home, '.bun', 'bin'),
          p.join(home, '.volta', 'bin'),
        ];
  const seen = new Set<string>();
  return [...fromPath, ...extra].filter((dir) => dir && p.isAbsolute(dir) && !seen.has(dir) && seen.add(dir));
}

export interface FoundCli {
  path: string;
  /** False for a Windows .cmd/.bat shim, which cannot be run safely without a shell. */
  runnable: boolean;
}

export function findCli(id: ClientId, deps: SetupDeps): FoundCli | undefined {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const names = deps.platform === 'win32' ? [`${id}.exe`, `${id}.cmd`, `${id}.bat`] : [id];
  for (const dir of searchDirs(deps)) {
    for (const name of names) {
      const file = p.join(dir, name);
      if (deps.isExecutable(file)) return { path: file, runnable: deps.platform !== 'win32' || name.endsWith('.exe') };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------- status

export function validateAgentCommand(agent: AgentCommand, platform: NodeJS.Platform): void {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (!p.isAbsolute(agent.command)) throw new Error('The WindowHarbor path is not absolute.');
  const last = agent.args.at(-1);
  if (last !== '--mcp' || agent.args.length > 2 || agent.args.slice(0, -1).some((arg) => !p.isAbsolute(arg))) {
    throw new Error('Unexpected WindowHarbor command.');
  }
}

export function clientStatus(id: ClientId, agent: AgentCommand, deps: SetupDeps, allowRegister: boolean): ClientStatus {
  const file = configPath(id, deps);
  const registration = readRegistration(id, file, deps);
  const cli = findCli(id, deps);
  let reason: string | undefined;
  if (registration === 'registered') reason = undefined;
  else if (!allowRegister) reason = 'One-click setup is available in the installed app.';
  else if (registration === 'unknown') reason = `Could not read ${file}, so WindowHarbor will not change it.`;
  else if (!cli) reason = `${CLIENT_NAMES[id]} was not found on this computer.`;
  else if (!cli.runnable) reason = `${CLIENT_NAMES[id]} is installed as a script, which WindowHarbor does not run for you.`;
  return {
    id,
    name: CLIENT_NAMES[id],
    scope: scopeText(id, file),
    configPath: file,
    cliPath: cli?.path,
    registration,
    canRegister: allowRegister && registration === 'not-registered' && !!cli?.runnable,
    reason,
    manualCommand: commandLine([id, ...addArgs(id, agent)], deps.platform),
    removeCommand: commandLine([id, ...removeArgs(id)], deps.platform),
  };
}

export function setupStatus(agent: AgentCommand, deps: SetupDeps, allowRegister: boolean): SetupStatus {
  validateAgentCommand(agent, deps.platform);
  const argsJson = JSON.stringify(agent.args);
  return {
    serverName: SERVER_NAME,
    command: agent.command,
    args: [...agent.args],
    clients: CLIENT_IDS.map((id) => clientStatus(id, agent, deps, allowRegister)),
    t3Prompt:
      `Please add a stdio MCP server for T3 Code's agents using t3_mcp_server_update. ` +
      `Name: ${SERVER_NAME}. Command: ${JSON.stringify(agent.command)}. Args: ${argsJson}. ` +
      `Do not edit any config files directly.`,
    jsonSnippet: JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: agent.command, args: agent.args } } }, null, 2),
    rawCommand: commandLine([agent.command, ...agent.args], deps.platform),
  };
}

// ---------------------------------------------------------------- registration

export function confirmPrompt(status: ClientStatus): ConfirmPrompt {
  return {
    title: `Add WindowHarbor to ${status.name}?`,
    message: `Add WindowHarbor to ${status.name}?`,
    detail:
      `WindowHarbor will run ${status.name}'s own setup command once:\n\n${status.manualCommand}\n\n` +
      `This adds one entry named "${SERVER_NAME}" to ${status.scope}. Nothing else is changed.\n\n` +
      `Your agent can only reach another computer while this window is connected and that person has approved it. ` +
      `To undo later, run: ${status.removeCommand}`,
    confirmLabel: `Add to ${status.name}`,
  };
}

function runEnv(cliPath: string, deps: SetupDeps): Record<string, string | undefined> {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const sep = deps.platform === 'win32' ? ';' : ':';
  const key = deps.platform === 'win32' && deps.env.Path !== undefined && deps.env.PATH === undefined ? 'Path' : 'PATH';
  // Script-based CLIs (#!/usr/bin/env node) need their own folder and the usual tool folders on PATH.
  const extra = deps.platform === 'win32' ? [p.dirname(cliPath)] : [p.dirname(cliPath), '/opt/homebrew/bin', '/usr/local/bin'];
  return { ...deps.env, [key]: [...extra, deps.env[key] ?? ''].filter(Boolean).join(sep) };
}

function lastLine(text: string): string {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  return (lines.at(-1) ?? '').slice(0, 300);
}

let busy = false;

export async function registerClient(id: unknown, agent: AgentCommand, deps: SetupDeps, allowRegister: boolean): Promise<RegisterResult> {
  if (typeof id !== 'string' || !(CLIENT_IDS as readonly string[]).includes(id)) throw new Error('Unknown agent');
  validateAgentCommand(agent, deps.platform);
  const clientId = id as ClientId;
  const before = clientStatus(clientId, agent, deps, allowRegister);
  if (before.registration === 'registered') {
    return { outcome: 'exists', message: `WindowHarbor is already set up in ${before.name}. Nothing was changed.`, status: before };
  }
  if (!before.canRegister || !before.cliPath) {
    return { outcome: 'unavailable', message: before.reason ?? 'Use the command below instead.', status: before };
  }
  if (busy) return { outcome: 'unavailable', message: 'Another setup is already in progress.', status: before };
  busy = true;
  try {
    if (!(await deps.confirm(confirmPrompt(before)))) {
      return { outcome: 'cancelled', message: 'Nothing was changed.', status: before };
    }
    // Re-check right before running: the config may have changed while the dialog was open.
    const fresh = clientStatus(clientId, agent, deps, allowRegister);
    if (fresh.registration !== 'not-registered' || fresh.cliPath !== before.cliPath || !fresh.canRegister) {
      return { outcome: 'exists', message: `${fresh.name}'s settings changed. Nothing was changed by WindowHarbor.`, status: fresh };
    }
    const result = await deps.run(before.cliPath, addArgs(clientId, agent), { env: runEnv(before.cliPath, deps), timeoutMs: 30_000 });
    const after = clientStatus(clientId, agent, deps, allowRegister);
    if (result.timedOut) return { outcome: 'failed', message: `${before.name} did not finish in time.`, status: after };
    if (result.code !== 0) {
      const why = lastLine(result.stderr) || lastLine(result.stdout) || `exit code ${result.code}`;
      return { outcome: 'failed', message: `${before.name} could not add it: ${why}`, status: after };
    }
    return { outcome: 'added', status: after };
  } finally {
    busy = false;
  }
}
