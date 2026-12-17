// Agent setup: tells the person how to add Zoop to their coding agent, and
// (only after an explicit click and a native confirmation) runs the agent's own
// official CLI to add it. Pure logic with injected effects so it can be tested
// with fakes; Electron wiring lives in setupIpc.ts.
//
// Safety rules enforced here:
//  - Only two known clients (Claude Code, Codex); the renderer can name one, nothing else.
//  - The server entry is always this app's own executable with --mcp (from main).
//  - Never overwrite: an existing "zoop" entry, a legacy "pairkite" or "windowharbor" one (or an unreadable
//    config) blocks registration.
//  - No shell. On Windows only a real .exe is run; npm .cmd shims get manual instructions,
//    unless the official package's own native .exe sits behind the shim.
//  - Detection only reads files and folders. Nothing is executed until the person confirms.
//  - An entry for a different copy (stale path, e.g. an earlier WindowHarbor install) is reported, never replaced.
//  - New entries are named "zoop". A legacy entry for this same command still
//    counts as set up, so earlier registrations keep working and are never duplicated.
//  - A window started with --user-data-dir gets that exact folder in every command (MCP, CLI, T3,
//    Copy for agent) as one --user-data-dir=<path> argument: no environment variables, spaces kept.
//  - A temporary pk-trial-* profile is never offered permanent registration: Copy for agent instead.
//  - Success is reported only when the entry is actually in the config afterwards.

import path from 'node:path';

export const SERVER_NAME = 'zoop';
/** Names used before the rename. Still recognised, never written. */
export const LEGACY_SERVER_NAMES: readonly string[] = ['pairkite', 'windowharbor'];

const USER_DATA_PREFIX = '--user-data-dir=';

export type ClientId = 'claude' | 'codex';
export const CLIENT_IDS: readonly ClientId[] = ['claude', 'codex'];

export interface AgentCommand {
  command: string;
  args: string[];
}

/**
 * This app's MCP command. An explicitly chosen profile folder travels as a single
 * `--user-data-dir=<absolute path>` argument, so every agent reaches this window's profile.
 */
export function buildAgentCommand(opts: { execPath: string; appPath?: string; userDataDir?: string }): AgentCommand {
  const args = [
    ...(opts.appPath ? [opts.appPath] : []),
    ...(opts.userDataDir ? [`${USER_DATA_PREFIX}${opts.userDataDir}`] : []),
    '--mcp',
  ];
  return { command: opts.execPath, args };
}

/** The explicit profile folder in the command, or undefined for the default profile. */
export function profileDir(agent: AgentCommand): string | undefined {
  const arg = agent.args.find((a) => a.startsWith(USER_DATA_PREFIX));
  return arg === undefined ? undefined : arg.slice(USER_DATA_PREFIX.length);
}

/** True for a throwaway test profile such as /tmp/pk-trial-XXXX (scripts/relay/trial.mjs). */
export function isTemporaryProfile(dir: string | undefined): boolean {
  return !!dir && dir.split(/[\\/]+/).some((segment) => /^pk-trial-/i.test(segment));
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface SetupDeps {
  platform: NodeJS.Platform;
  /** CPU architecture (process.arch). Used to pick an npm package's native binary. */
  arch?: string;
  env: Record<string, string | undefined>;
  homedir: string;
  /** True for an existing regular file this user may execute. */
  isExecutable(file: string): boolean;
  /** File contents, or undefined if it does not exist. Throws if it exists but cannot be read. */
  readFile(file: string): string | undefined;
  /** Entry names in a folder, or [] if it cannot be listed. */
  listDir?(dir: string): string[];
  /** Resolved real path (symlinks followed), or undefined if it does not exist. */
  realpath?(file: string): string | undefined;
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
  /** True when an entry exists but points to a different copy, e.g. an earlier WindowHarbor (reported as 'unknown'). */
  stale?: boolean;
  /** Name of the existing entry: "zoop", or a legacy name such as "windowharbor". */
  entryName?: string;
  /** The command line of an existing entry, when it could be read. */
  registeredCommand?: string;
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
  /** The explicit --user-data-dir folder every command targets, or undefined for the default profile. */
  profile?: string;
  /** True for a temporary pk-trial-* profile: no permanent registration is offered. */
  temporaryProfile: boolean;
  /** Prompt for T3 Code's agent, which manages T3's own MCP settings. */
  t3Prompt: string;
  /**
   * "Copy for agent": one paste into any agent chat. Uses the MCP tools if present, else this
   * app's CLI. Static: only this app's own path, never remote names, codes or session state.
   */
  agentPrompt: string;
  /** Exact `--cli guide` / `--cli session` lines for the person's usual shell (PowerShell on Windows). */
  cliGuide: string;
  cliSession: string;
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

/** PowerShell literal string. Every single-quote form PowerShell accepts (incl. curly ones) is doubled. */
export function powershellQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;
}

/**
 * A line an agent can run as-is: PowerShell on Windows (`& 'C:\Program Files\…' --cli guide`),
 * POSIX sh/zsh/bash elsewhere (single quotes, so spaces, quotes, $ and ! stay literal).
 */
export function invocation(parts: string[], platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const [command, ...args] = parts;
    const arg = (a: string) => (/^[A-Za-z0-9_./\\:-]+$/.test(a) ? a : powershellQuote(a));
    return ['&', powershellQuote(command), ...args.map(arg)].join(' ');
  }
  return parts.map((part) => (/^[A-Za-z0-9_./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** This app's own `--cli <sub>` command: the MCP command with `--mcp` swapped, so dev builds keep their app path. */
export function cliInvocation(agent: AgentCommand, sub: 'guide' | 'session', platform: NodeJS.Platform): string {
  const base = agent.args.filter((a) => a !== '--mcp');
  return invocation([agent.command, ...base, '--cli', sub], platform);
}

export function agentPromptText(agent: AgentCommand, platform: NodeJS.Platform): string {
  const shell = platform === 'win32' ? 'PowerShell' : 'a terminal';
  const cli = [`   ${cliInvocation(agent, 'guide', platform)}`, `   ${cliInvocation(agent, 'session', platform)}`];
  // Registered MCP tools may start a different profile; the CLI lines name this window's exact folder.
  const steps = profileDir(agent)
    ? [
        `This Zoop window uses its own profile folder, so use exactly these commands in ${shell} ` +
          'instead of any Zoop MCP tools you may have: the guide (read it), then the session check.',
        ...cli,
      ]
    : [
        `1. If you have the Zoop MCP tools (server "${SERVER_NAME}", or "${LEGACY_SERVER_NAMES.join('" or "')}" from before), call remote_session.`,
        '2. If the standalone Zoop CLI is installed for this profile, run zoop guide and zoop session.',
        `3. Otherwise, run these in ${shell}: the guide (read it), then the session check.`,
        ...cli,
      ];
  return [
    'Connect to Zoop, which lets you help on another computer with that person\'s approval.',
    '',
    ...steps,
    '',
    'Only tell me whether it is connected and which permissions were granted. ' +
      'Do not look at windows or run other commands yet. Wait for my task.',
    'For later tasks, use batch for known UI steps in one trip. Handle routine navigation within the task and grants without asking me to click. Pause for owner-only approvals or sign-in.',
  ].join('\n');
}

// ---------------------------------------------------------------- per-client facts

function addArgs(id: ClientId, agent: AgentCommand): string[] {
  const server = ['--', agent.command, ...agent.args];
  return id === 'claude' ? ['mcp', 'add', '--scope', 'user', SERVER_NAME, ...server] : ['mcp', 'add', SERVER_NAME, ...server];
}

function removeArgs(id: ClientId, name = SERVER_NAME): string[] {
  return id === 'claude' ? ['mcp', 'remove', '--scope', 'user', name] : ['mcp', 'remove', name];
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

export interface RegisteredEntry {
  registration: Registration;
  /** The entry's name, when registered. */
  name?: string;
  /** The existing entry's command and args, when they could be read with confidence. */
  command?: string;
  args?: string[];
}

/** Reads the client's config without running anything. Never guesses "not registered" on error. */
export function readRegistration(id: ClientId, file: string, deps: SetupDeps, name = SERVER_NAME): Registration {
  return readEntry(id, file, deps, name).registration;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function readEntry(id: ClientId, file: string, deps: SetupDeps, serverName = SERVER_NAME): RegisteredEntry {
  let text: string | undefined;
  try {
    text = deps.readFile(file);
  } catch {
    return { registration: 'unknown' };
  }
  if (text === undefined || text.trim() === '') return { registration: 'not-registered' };
  if (id === 'claude') {
    try {
      const json = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
      const servers = json && typeof json === 'object' ? json.mcpServers : undefined;
      if (!servers || typeof servers !== 'object' || !Object.hasOwn(servers, serverName)) return { registration: 'not-registered' };
      const entry = servers[serverName] as { command?: unknown; args?: unknown } | null;
      const command = entry && typeof entry.command === 'string' ? entry.command : undefined;
      const rawArgs = entry?.args ?? [];
      const args = Array.isArray(rawArgs) && rawArgs.every((a) => typeof a === 'string') ? (rawArgs as string[]) : undefined;
      return { registration: 'registered', name: serverName, command, args: command === undefined ? undefined : args };
    } catch {
      return { registration: 'unknown' };
    }
  }
  // TOML: [mcp_servers.zoop], quoted forms, or a sub-table like [mcp_servers.zoop.env].
  const n = escapeRegex(serverName);
  const name = `(?:${n}|"${n}"|'${n}')`;
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${name}\\s*[\\].]`, 'm');
  const inline = new RegExp(`^\\s*mcp_servers\\s*\\.\\s*(?:${n}|"${n}")\\s*[.=]`, 'm');
  if (header.test(text) || inline.test(text)) return { registration: 'registered', name: serverName, ...codexEntry(text, name) };
  // An inline table form (mcp_servers = { zoop = ... }) is rare; refuse to guess.
  if (/^\s*mcp_servers\s*=/m.test(text)) return { registration: 'unknown' };
  return { registration: 'not-registered' };
}

/** A TOML basic ("...") or literal ('...') string, or undefined if it is anything else. */
function tomlString(token: string): string | undefined {
  if (token.startsWith("'")) return token.slice(1, -1);
  if (/\\U/.test(token)) return undefined;
  try {
    const value: unknown = JSON.parse(token);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

const TOML_STRING = `"(?:[^"\\\\\\n]|\\\\.)*"|'[^'\\n]*'`;

/**
 * The entry that counts for this client: "zoop" if present (or if the config cannot be read),
 * otherwise a legacy "pairkite" or "windowharbor" entry, otherwise not registered.
 */
export function findEntry(id: ClientId, file: string, deps: SetupDeps): RegisteredEntry {
  const current = readEntry(id, file, deps, SERVER_NAME);
  if (current.registration !== 'not-registered') return current;
  for (const legacy of LEGACY_SERVER_NAMES) {
    const entry = readEntry(id, file, deps, legacy);
    if (entry.registration !== 'not-registered') return entry;
  }
  return current;
}

/** command/args of the plain [mcp_servers.<name>] table, only when written in the simple form Codex itself writes. */
function codexEntry(text: string, name: string): { command?: string; args?: string[] } {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${name}\\s*\\]\\s*(?:#.*)?$`).test(line));
  if (start < 0) return {};
  let end = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
  if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end).join('\n');
  const commandMatch = new RegExp(`^\\s*command\\s*=\\s*(${TOML_STRING})\\s*(?:#.*)?$`, 'm').exec(body);
  const command = commandMatch ? tomlString(commandMatch[1]) : undefined;
  if (command === undefined) return {};
  if (!/^\s*args\s*=/m.test(body)) return { command, args: [] };
  const argsMatch = /^\s*args\s*=\s*\[([^\]]*)\]\s*(?:#.*)?$/m.exec(body);
  if (!argsMatch) return { command };
  const items = argsMatch[1].replace(/#[^\n]*/g, '');
  const tokens = items.match(new RegExp(TOML_STRING, 'g')) ?? [];
  if (items.replace(new RegExp(TOML_STRING, 'g'), '').replace(/[\s,]/g, '') !== '') return { command };
  const args = tokens.map(tomlString);
  return args.every((a) => a !== undefined) ? { command, args: args as string[] } : { command };
}

function sameEntry(entry: RegisteredEntry, agent: AgentCommand, platform: NodeJS.Platform): boolean | undefined {
  if (entry.command === undefined || entry.args === undefined) return undefined;
  const norm = (v: string) => (platform === 'win32' ? v.toLowerCase() : v);
  const a = [entry.command, ...entry.args].map(norm);
  const b = [agent.command, ...agent.args].map(norm);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// ---------------------------------------------------------------- locating the official CLI

function pathApi(deps: SetupDeps) {
  return deps.platform === 'win32' ? path.win32 : path.posix;
}

function listDir(dir: string, deps: SetupDeps): string[] {
  try {
    return deps.listDir?.(dir) ?? [];
  } catch {
    return [];
  }
}

function realpath(file: string, deps: SetupDeps): string | undefined {
  try {
    return deps.realpath?.(file);
  } catch {
    return undefined;
  }
}

function compareVersionsDesc(a: string, b: string): number {
  const parse = (v: string) => v.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
}

/** nvm's per-version bin folders: the default alias first, then newest first. Only reads folders and the alias file. */
function nvmBinDirs(deps: SetupDeps): string[] {
  if (deps.platform === 'win32') return [];
  const p = pathApi(deps);
  const nvmDir = deps.env.NVM_DIR?.trim() || p.join(deps.homedir, '.nvm');
  const root = p.join(nvmDir, 'versions', 'node');
  const versions = listDir(root, deps)
    .filter((v) => /^v\d+(\.\d+)*$/.test(v))
    .sort(compareVersionsDesc);
  let alias = '';
  try {
    alias = (deps.readFile(p.join(nvmDir, 'alias', 'default')) ?? '').trim().replace(/^v/, '');
  } catch {
    alias = '';
  }
  const isDefault = (v: string) => /^\d+(\.\d+)*$/.test(alias) && (v === `v${alias}` || v.startsWith(`v${alias}.`));
  return [...versions.filter(isDefault), ...versions.filter((v) => !isDefault(v))].map((v) => p.join(root, v, 'bin'));
}

function pnpmHomes(deps: SetupDeps): string[] {
  const p = pathApi(deps);
  const home = deps.homedir;
  const fromEnv = deps.env.PNPM_HOME?.trim() ?? '';
  if (deps.platform === 'win32') return [fromEnv, deps.env.LOCALAPPDATA ? p.join(deps.env.LOCALAPPDATA, 'pnpm') : ''];
  if (deps.platform === 'darwin') return [fromEnv, p.join(home, 'Library', 'pnpm')];
  return [fromEnv, deps.env.XDG_DATA_HOME ? p.join(deps.env.XDG_DATA_HOME, 'pnpm') : '', p.join(home, '.local', 'share', 'pnpm')];
}

function searchDirs(deps: SetupDeps): string[] {
  const p = pathApi(deps);
  const fromPath = (deps.env.PATH ?? deps.env.Path ?? '').split(deps.platform === 'win32' ? ';' : ':').filter(Boolean);
  // Apps opened from Finder get a minimal PATH, so also look where the official installers and
  // the usual Node version/package managers put the CLIs.
  const home = deps.homedir;
  const extra =
    deps.platform === 'win32'
      ? [p.join(home, '.local', 'bin'), deps.env.APPDATA ? p.join(deps.env.APPDATA, 'npm') : '', deps.env.NVM_SYMLINK ?? '', ...pnpmHomes(deps)]
      : [
          p.join(home, '.local', 'bin'),
          p.join(home, '.claude', 'local'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          p.join(home, '.npm-global', 'bin'),
          p.join(home, '.bun', 'bin'),
          p.join(home, '.volta', 'bin'),
          ...nvmBinDirs(deps),
          ...pnpmHomes(deps),
        ];
  const seen = new Set<string>();
  return [...fromPath, ...extra].filter((dir) => dir && p.isAbsolute(dir) && !seen.has(dir) && seen.add(dir));
}

export interface FoundCli {
  path: string;
  /** False for a Windows .cmd/.bat shim, which cannot be run safely without a shell. */
  runnable: boolean;
}

const NPM_PACKAGE: Record<ClientId, string[]> = { claude: ['@anthropic-ai', 'claude-code'], codex: ['@openai', 'codex'] };

const CODEX_TRIPLES: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
};

/**
 * Where the official npm package keeps its real native program, relative to the package folder
 * (pkg) and its scope folder (scopeDir, which holds the platform packages when hoisted or under pnpm).
 */
function nativeCandidates(id: ClientId, pkg: string, scopeDir: string, deps: SetupDeps): string[] {
  const p = pathApi(deps);
  const exe = deps.platform === 'win32' ? '.exe' : '';
  const arches = [...new Set([deps.arch, 'arm64', 'x64'].filter((a): a is string => !!a))];
  const out: string[] = [];
  for (const arch of arches) {
    const key = `${deps.platform}-${arch}`;
    if (id === 'claude') {
      for (const variant of deps.platform === 'linux' ? [key, `${key}-musl`] : [key]) {
        const name = `claude-code-${variant}`;
        out.push(p.join(pkg, 'node_modules', '@anthropic-ai', name, `claude${exe}`), p.join(scopeDir, name, `claude${exe}`));
      }
    } else {
      const triple = CODEX_TRIPLES[key];
      if (!triple) continue;
      const name = `codex-${key}`;
      for (const base of [p.join(pkg, 'node_modules', '@openai', name), p.join(scopeDir, name), pkg]) {
        out.push(p.join(base, 'vendor', triple, 'bin', `codex${exe}`));
      }
      out.push(p.join(pkg, 'vendor', triple, 'codex', `codex${exe}`));
    }
  }
  // Claude Code's install step places the native program here on every platform.
  if (id === 'claude') out.push(p.join(pkg, 'bin', 'claude.exe'));
  return out;
}

/** The official package's native program behind a launcher (symlink, node script, or .cmd shim) in dir. */
function nativeBehind(id: ClientId, dir: string, launcher: string, deps: SetupDeps): string | undefined {
  const p = pathApi(deps);
  const [scope, name] = NPM_PACKAGE[id];
  const roots: string[] = [];
  // A symlinked bin (npm, nvm, Homebrew node) points into the exact package that was installed.
  const real = realpath(launcher, deps);
  const marker = p.join('node_modules', scope, name) + p.sep;
  const at = real?.lastIndexOf(p.sep + marker) ?? -1;
  if (real && at >= 0) roots.push(real.slice(0, at + 1 + marker.length - 1));
  // A symlink to somewhere else (e.g. a Homebrew cask) is its own program: do not guess a package for it.
  else if (real && (deps.platform === 'win32' ? real.toLowerCase() !== launcher.toLowerCase() : real !== launcher)) return undefined;
  // Otherwise (a script or .cmd shim) the usual global layouts: npm prefix
  // (Windows: dir\node_modules, else dir/../lib/node_modules) and pnpm's global store.
  const nodeModules = deps.platform === 'win32' ? [p.join(dir, 'node_modules')] : [p.join(dir, '..', 'lib', 'node_modules')];
  const pnpmStores = listDir(p.join(dir, 'global'), deps)
    .filter((n) => /^\d+$/.test(n))
    .sort(compareVersionsDesc)
    .map((n) => p.join(dir, 'global', n, 'node_modules'));
  for (const nm of [...nodeModules, ...pnpmStores]) roots.push(p.join(nm, scope, name));
  const seen = new Set<string>();
  for (const pkg of roots) {
    for (const base of [pkg, realpath(pkg, deps)]) {
      if (!base || seen.has(base)) continue;
      seen.add(base);
      for (const file of nativeCandidates(id, base, p.dirname(base), deps)) if (deps.isExecutable(file)) return file;
    }
  }
  return undefined;
}

export function findCli(id: ClientId, deps: SetupDeps): FoundCli | undefined {
  const p = pathApi(deps);
  let shim: FoundCli | undefined;
  for (const dir of searchDirs(deps)) {
    if (deps.platform === 'win32') {
      const exe = p.join(dir, `${id}.exe`);
      if (deps.isExecutable(exe)) return { path: exe, runnable: true };
      for (const ext of ['.cmd', '.bat']) {
        const file = p.join(dir, `${id}${ext}`);
        if (!deps.isExecutable(file)) continue;
        // Never run the shim itself; use the package's own .exe if it is there.
        const native = nativeBehind(id, dir, file, deps);
        if (native) return { path: native, runnable: true };
        shim ??= { path: file, runnable: false };
      }
      continue;
    }
    const file = p.join(dir, id);
    if (!deps.isExecutable(file)) continue;
    // Prefer the native program over a node script or pnpm shell shim, which need `node` on PATH.
    return { path: nativeBehind(id, dir, file, deps) ?? file, runnable: true };
  }
  // A genuine .exe anywhere wins over a shim found earlier; the shim only explains what to do.
  return shim;
}

// ---------------------------------------------------------------- status

export function validateAgentCommand(agent: AgentCommand, platform: NodeJS.Platform): void {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (!p.isAbsolute(agent.command)) throw new Error('The Zoop path is not absolute.');
  const [last, ...rest] = [...agent.args].reverse();
  rest.reverse();
  // [app path (dev builds)] [--user-data-dir=<absolute path>] --mcp, in that order.
  const profile = rest.at(-1)?.startsWith(USER_DATA_PREFIX) ? rest.pop()!.slice(USER_DATA_PREFIX.length) : undefined;
  if (last !== '--mcp' || rest.length > 1 || rest.some((arg) => !p.isAbsolute(arg))) throw new Error('Unexpected Zoop command.');
  if (profile !== undefined && !p.isAbsolute(profile)) throw new Error('The Zoop profile folder is not absolute.');
  if ([agent.command, ...agent.args].some((part) => /[\0\r\n]/.test(part))) throw new Error('Unexpected Zoop command.');
}

export function clientStatus(id: ClientId, agent: AgentCommand, deps: SetupDeps, allowRegister: boolean): ClientStatus {
  const file = configPath(id, deps);
  const entry = findEntry(id, file, deps);
  const entryName = entry.name ?? SERVER_NAME;
  const temporary = isTemporaryProfile(profileDir(agent));
  const stale = entry.registration === 'registered' && sameEntry(entry, agent, deps.platform) === false;
  // A stale entry is not "Ready": the agent would start a Zoop that is not this one.
  const registration: Registration = stale ? 'unknown' : entry.registration;
  const registeredCommand = entry.command !== undefined ? commandLine([entry.command, ...(entry.args ?? [])], deps.platform) : undefined;
  const removeCommand = commandLine([id, ...removeArgs(id, entryName)], deps.platform);
  const manualCommand = commandLine([id, ...addArgs(id, agent)], deps.platform);
  const cli = findCli(id, deps);
  let reason: string | undefined;
  if (registration === 'registered') reason = undefined;
  else if (stale)
    reason =
      `${CLIENT_NAMES[id]} already has a "${entryName}" entry for a different copy of Zoop or an earlier WindowHarbor install (${registeredCommand}), so Zoop will not change it. ` +
      `To update it, run: ${removeCommand} and then the command below.`;
  else if (temporary)
    reason =
      `This window uses a temporary test profile (${profileDir(agent)}), so Zoop does not add it to ${CLIENT_NAMES[id]} permanently. ` +
      'Use Copy for agent instead.';
  else if (!allowRegister) reason = 'One-click setup is available in the installed app.';
  else if (registration === 'unknown') reason = `Could not read ${file}, so Zoop will not change it.`;
  else if (!cli) reason = `${CLIENT_NAMES[id]} was not found on this computer.`;
  else if (!cli.runnable) reason = `${CLIENT_NAMES[id]} is installed as a script, which Zoop does not run for you.`;
  return {
    id,
    name: CLIENT_NAMES[id],
    scope: scopeText(id, file),
    configPath: file,
    cliPath: cli?.path,
    registration,
    ...(stale ? { stale: true } : {}),
    ...(entry.name !== undefined ? { entryName: entry.name } : {}),
    ...(registeredCommand !== undefined ? { registeredCommand } : {}),
    canRegister: allowRegister && !temporary && registration === 'not-registered' && !!cli?.runnable,
    reason,
    manualCommand,
    removeCommand,
  };
}

export function setupStatus(agent: AgentCommand, deps: SetupDeps, allowRegister: boolean): SetupStatus {
  validateAgentCommand(agent, deps.platform);
  const argsJson = JSON.stringify(agent.args);
  const profile = profileDir(agent);
  const temporaryProfile = isTemporaryProfile(profile);
  const agentPrompt = agentPromptText(agent, deps.platform);
  const legacy = LEGACY_SERVER_NAMES.join(' or ');
  return {
    serverName: SERVER_NAME,
    command: agent.command,
    args: [...agent.args],
    clients: CLIENT_IDS.map((id) => clientStatus(id, agent, deps, allowRegister)),
    ...(profile !== undefined ? { profile } : {}),
    temporaryProfile,
    // A temporary profile is gone after the test: never ask T3 to remember it.
    t3Prompt: temporaryProfile
      ? agentPrompt
      : `Please add a stdio MCP server for T3 Code's agents using t3_mcp_server_update. ` +
        `Name: ${SERVER_NAME}. Command: ${JSON.stringify(agent.command)}. Args: ${argsJson}. ` +
        `Use these args exactly as given, each as one argument. ` +
        `If a server named ${SERVER_NAME} (or ${legacy}) already exists, leave it unchanged and tell me. ` +
        `Do not edit any config files directly. ` +
        `Then call remote_session once (start a new chat if its tools are not available here yet), ` +
        `tell me only whether it is connected and which permissions were granted, and wait for my task.`,
    agentPrompt,
    cliGuide: cliInvocation(agent, 'guide', deps.platform),
    cliSession: cliInvocation(agent, 'session', deps.platform),
    jsonSnippet: JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: agent.command, args: agent.args } } }, null, 2),
    rawCommand: commandLine([agent.command, ...agent.args], deps.platform),
  };
}

// ---------------------------------------------------------------- registration

/** The exact program registration will run: the path found, and where it really lives if that differs. */
export interface ResolvedProgram {
  path: string;
  /** The fully resolved path (symlinks followed), when it could be read. */
  resolved?: string;
}

export function confirmPrompt(status: ClientStatus, program?: ResolvedProgram): ConfirmPrompt {
  const programText = program
    ? `\n\nProgram that will run:\n${program.path}` +
      (program.resolved && program.resolved !== program.path ? `\n(resolves to ${program.resolved})` : '')
    : '';
  return {
    title: `Add Zoop to ${status.name}?`,
    message: `Add Zoop to ${status.name}?`,
    detail:
      `Zoop will run ${status.name}'s own setup command once:\n\n${status.manualCommand}${programText}\n\n` +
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
    return { outcome: 'exists', message: `Zoop is already set up in ${before.name}. Nothing was changed.`, status: before };
  }
  if (!before.canRegister || !before.cliPath) {
    return { outcome: 'unavailable', message: before.reason ?? 'Use the command below instead.', status: before };
  }
  if (busy) return { outcome: 'unavailable', message: 'Another setup is already in progress.', status: before };
  busy = true;
  try {
    const program: ResolvedProgram = { path: before.cliPath, resolved: realpath(before.cliPath, deps) };
    if (!(await deps.confirm(confirmPrompt(before, program)))) {
      return { outcome: 'cancelled', message: 'Nothing was changed.', status: before };
    }
    // Re-check right before running: the config may have changed while the dialog was open.
    const fresh = clientStatus(clientId, agent, deps, allowRegister);
    // The program shown must be the program run: a path or link that moved while the dialog was open runs nothing.
    if (fresh.registration !== 'not-registered' || fresh.cliPath !== before.cliPath || !fresh.canRegister || realpath(before.cliPath, deps) !== program.resolved) {
      return { outcome: 'exists', message: `${fresh.name}'s settings changed. Nothing was changed by Zoop.`, status: fresh };
    }
    const result = await deps.run(before.cliPath, addArgs(clientId, agent), { env: runEnv(before.cliPath, deps), timeoutMs: 30_000 });
    const after = clientStatus(clientId, agent, deps, allowRegister);
    if (result.timedOut) return { outcome: 'failed', message: `${before.name} did not finish in time.`, status: after };
    if (result.code !== 0) {
      const why = lastLine(result.stderr) || lastLine(result.stdout) || `exit code ${result.code}`;
      return { outcome: 'failed', message: `${before.name} could not add it: ${why}`, status: after };
    }
    if (after.registration !== 'registered') {
      // Exit code 0 is not proof: the entry may have gone to another config or under another name.
      const why = after.stale ? `it points to ${after.registeredCommand}` : `it was not found in ${after.configPath}`;
      return {
        outcome: 'failed',
        message: `${before.name} reported success, but the Zoop entry could not be confirmed (${why}). Check with: ${commandLine([clientId, 'mcp', 'list'], deps.platform)}`,
        status: after,
      };
    }
    return { outcome: 'added', status: after };
  } finally {
    busy = false;
  }
}
