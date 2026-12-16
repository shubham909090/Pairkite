// Electron main process. Two ways to start:
//   WindowHarbor                  the window (get help / give help)
//   WindowHarbor --mcp | --cli    agent entry points that talk to the running window over private local IPC

import { BrowserWindow, app, clipboard, ipcMain, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import path from 'node:path';
import { type CliCommand, parseCliArgs } from '../agent/cli';
import { guideMarkdown } from '../agent/guide';
import { serveStdio } from '../agent/mcpServer';
import { openStdin } from '../agent/stdin';
import type { LocalRequest } from '../agent/tools';
import { createEngine } from '../engine';
import { type HelperStage, helperStageHint, parseHelperStage } from '../shared/helperStage';
import { type AgentResponse, type Grants, NO_GRANTS, cleanName, describeRequest, grantsReduced, parseEngineRequest, parseGrants } from '../shared/protocol';
import { createAccessibility } from './accessibility';
import { AgentIpcServer, callAgentIpc, readEndpoint } from './agentIpc';
import { HostInvite, InviteKey } from './auth';
import { CommandPrompt, commandPromptPaths, isTrustedSender } from './commandPrompt';
import { HostSession } from './hostSession';
import { launchRefusal } from './launchGuard';
import { locateNativeBinary, nativeBinDir } from './nativeBinary';
import { type NetworkConfigResult, loadNetworkConfig } from './networkConfig';
import { setupHandler } from './setupIpc';
import { createAppUpdates } from './updateElectron';

const argv = process.argv.slice(1);
const agentMode = argv.includes('--mcp') ? 'mcp' : argv.includes('--cli') ? 'cli' : undefined;

// First, before ready: the installed app never starts with a remote debugging endpoint.
const refusal = launchRefusal({
  isPackaged: app.isPackaged,
  argv,
  platform: process.platform,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
});
if (refusal) {
  try {
    process.stderr.write(`${refusal}\n`);
  } catch {
    // No stderr (e.g. started from Finder): exit anyway.
  }
  app.exit(1);
} else if (agentMode) runAgentEntry(agentMode);
else runDesktopApp();

// ---------------------------------------------------------------- agent entry

function runAgentEntry(mode: 'mcp' | 'cli'): void {
  app.dock?.hide();
  // The agent shares the window's user-data dir (the IPC endpoint lives there) but never
  // renders or fetches anything. Keep Chromium off the HTTP and GPU disk caches, which the
  // running window holds locked: on Windows the collision logs cache errors to stderr.
  // These switches only take effect before ready, and this runs at module load.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-http-cache');
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  // A headless agent process must never show Electron's modal error dialog (it
  // blocks the CLI forever on macOS). Report on stderr and exit instead.
  const fatal = (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    try {
      process.stderr.write(`${text}\n`, () => app.exit(1));
    } catch {
      app.exit(1);
    }
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  const userData = app.getPath('userData');
  // The endpoint is read per call so an agent started before the window still works.
  // async: a missing endpoint becomes a rejected promise, never a synchronous throw.
  const call = async (request: LocalRequest) => callAgentIpc(readEndpoint(userData), request);

  if (mode === 'mcp') {
    // Not process.stdin: on Windows Electron replaces it with a stream already at EOF.
    const stdin = openStdin();
    serveStdio(call, app.getVersion(), stdin.stream, process.stdout).then(() => {
      process.stderr.write(`windowharbor --mcp: stdin (${stdin.kind}) closed, exiting\n`, () => app.exit(0));
    }, fatal);
    return;
  }
  const args = argv.slice(argv.indexOf('--cli') + 1);
  let request: CliCommand;
  try {
    request = parseCliArgs(args);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    app.exit(args.length === 0 || args[0] === 'help' ? 0 : 2);
    return;
  }
  // Bundled into the app: answered without the window, the IPC endpoint or a network.
  if (request.kind === 'guide') {
    process.stdout.write(guideMarkdown(), () => app.exit(0));
    return;
  }
  call(request).then(
    (result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`, () => app.exit(0));
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`, () => app.exit(1));
    },
  );
}

// ---------------------------------------------------------------- desktop app

// Shown to the local agent while no session is connected. Generic steps only: never an invite,
// name, address or connection detail, which the agent has no need for.
const DISCONNECTED_HINT =
  'Not connected. No code yet: the person who needs help opens WindowHarbor, chooses "Create invite" and sends it to the user privately. ' +
  'Then the user pastes it in "Give help" and presses Join (pasting alone does nothing), compares the six-digit code with them and waits for them to select Allow. ' +
  'Call remote_session again once the user says it is done; do not poll. If it cannot reach the other computer, try another network or a fresh invite. ' +
  'Never ask for or share the invite code.';

function runDesktopApp(): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let mainWindow: BrowserWindow | undefined;
  let banner: BrowserWindow | undefined;
  const mainPage = path.join(__dirname, 'renderer', 'index.html');
  const bannerPage = path.join(__dirname, 'renderer', 'banner.html');
  let agentIpc: AgentIpcServer | undefined;
  // Declared up here: the updater reads network.json while the app is being set up.
  let network: NetworkConfigResult | undefined;

  // ---- host state (this computer is being helped)
  let hostInvite: HostInvite | undefined;
  const hostSession = new HostSession({
    createEngine: () => {
      const native = locateNativeBinary({
        platform: process.platform,
        arch: process.arch,
        binDir: nativeBinDir(app.isPackaged, process.resourcesPath, app.getAppPath()),
      });
      Object.assign(process.env, native.env);
      // WindowHarbor's own windows (approval, permissions, banner) must never be driven remotely.
      const protectedPids = app.getAppMetrics().map((metric) => metric.pid);
      return createEngine({ binary: native.binary, confirmCommand, protectedPids });
    },
    onActivity: (activity) => send('host:activity', activity),
  });

  // ---- helper state (this computer gives help; its local agent drives the remote one)
  let helperKey: InviteKey | undefined;
  let helper: { connected: boolean; hostName: string; grants: Grants } = { connected: false, hostName: '', grants: { ...NO_GRANTS } };
  // Advisory join progress reported by the main window's page; never decides connected or grants.
  let helperStage: HelperStage | undefined;
  let requestSeq = 0;
  const pending = new Map<number, { resolve: (r: AgentResponse) => void; timer: NodeJS.Timeout }>();

  function send(channel: string, payload?: unknown): void {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  }

  // Terminal consent: a separate review window showing the exact command, defaulting to "Don't run".
  // It closes (declining) the moment the session ends or the terminal permission is withdrawn.
  const commandPrompt = new CommandPrompt({
    ...commandPromptPaths(__dirname),
    devTools: !app.isPackaged,
    onEndSession: () => endHostSession(true),
  });

  async function confirmCommand(command: string): Promise<boolean> {
    if (!hostSession.isActive || !hostSession.currentGrants.terminal) return false;
    const helperName = hostSession.helperName;
    const approved = await commandPrompt.ask(helperName, command);
    return approved && hostSession.isActive && hostSession.currentGrants.terminal && hostSession.helperName === helperName;
  }

  function endHostSession(notifyRenderer: boolean): void {
    const wasActive = hostSession.isActive;
    hostSession.end();
    commandPrompt.cancel();
    hostInvite?.cancel();
    hostInvite = undefined;
    closeBanner();
    if (wasActive && notifyRenderer) send('host:forceEnd');
    updates.busyChanged();
  }

  function sessionInProgress(): boolean {
    return hostSession.isActive || hostInvite !== undefined || helper.connected || helperKey !== undefined;
  }

  // Fail closed when the person can no longer see or stop the session (screen
  // locked, computer suspended, main window's renderer gone): tear everything
  // down right away, then quit cleanly. Nothing in progress: leave the app alone.
  function interruptSessions(reason: string): void {
    if (!sessionInProgress()) return;
    console.error(`WindowHarbor: ending session (${reason}).`);
    endHostSession(false);
    endHelperSession();
    app.quit();
  }

  // The main window's page reloaded or navigated: the renderer that held the peer
  // connection and the consent UI is gone, so nothing in progress may outlive it.
  function dropSessions(reason: string): void {
    if (!sessionInProgress()) return;
    console.error(`WindowHarbor: ending session (${reason}).`);
    endHostSession(false);
    endHelperSession();
  }

  function endHelperSession(): void {
    helperKey = undefined;
    helperStage = undefined;
    helper = { connected: false, hostName: '', grants: { ...NO_GRANTS } };
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: 'The session ended.' });
      pending.delete(id);
    }
    updates.busyChanged();
  }

  // Updates: no network in dev, with a custom network.json, or while anything is in progress;
  // a running download stops the moment a session starts. Installs only on an explicit click.
  const updates = createAppUpdates({
    busy: sessionInProgress,
    emit: (status) => send('updates:changed', status),
    customNetwork: () => {
      const result = networkConfig();
      return !!result.error || Object.keys(result.config ?? {}).length > 0;
    },
  });

  // ---- requests arriving from the local agent (helper side)
  async function handleLocalAgent(raw: unknown): Promise<unknown> {
    const local = raw as LocalRequest;
    if (local?.kind === 'session') {
      return helper.connected
        ? { connected: true, helping: helper.hostName, grants: helper.grants }
        : helperStage
          ? { connected: false, stage: helperStage, hint: helperStageHint(helperStage), guide: 'windowharbor://guide (or --cli guide)' }
          : { connected: false, hint: DISCONNECTED_HINT, guide: 'windowharbor://guide (or --cli guide)' };
    }
    if (local?.kind !== 'engine') throw new Error('Unknown request');
    if (!helper.connected) throw new Error(`WindowHarbor is not connected to anyone yet. Nothing was sent. ${DISCONNECTED_HINT}`);
    const request = parseEngineRequest(local.request);
    const id = ++requestSeq;
    send('helper:activity', { at: Date.now(), summary: describeRequest(request), outcome: 'sent' });
    const response = await new Promise<AgentResponse>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: 'The remote computer did not answer in time.' });
      }, 15 * 60 * 1000);
      pending.set(id, { resolve, timer });
      send('helper:request', { id, request });
    });
    if (!response.ok) throw new Error(response.error);
    return response.result;
  }

  // ---- renderer IPC. Only the main window's own page (top frame) may call these; a few also the banner's.
  function from(event: IpcMainInvokeEvent, window: BrowserWindow | undefined, page: string): boolean {
    return !!window && !window.isDestroyed() && isTrustedSender(event, window.webContents, page);
  }
  function handle(channel: string, fn: (...args: any[]) => unknown, allowBanner = false): void {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const ok = from(event, mainWindow, mainPage) || (allowBanner && from(event, banner, bannerPage));
      if (!ok) throw new Error('Not allowed');
      try {
        return fn(...args);
      } finally {
        // Session state changes only through these handlers and the end* functions.
        updates.busyChanged();
      }
    });
  }

  // No arguments reach these: a silent reading, the one fixed Settings pane, a guarded relaunch.
  const accessibility = createAccessibility({
    platform: process.platform,
    isTrusted: (prompt) => systemPreferences.isTrustedAccessibilityClient(prompt),
    openUrl: (url) => shell.openExternal(url),
    busy: sessionInProgress,
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
  });
  handle('app:config', () => ({
    platform: process.platform,
    version: app.getVersion(),
    network: networkConfig().config ?? {},
    networkError: networkConfig().error,
    agentCommand: agentCommand(),
    accessibility: accessibility.status(),
  }));
  handle('app:copy', (text: unknown) => clipboard.writeText(String(text)));
  handle('app:accessibility', () => accessibility.status());
  handle('app:accessibility:open', () => accessibility.open());
  handle('app:relaunch', () => accessibility.relaunch());
  // Agent setup: read-only status, or an explicit, natively confirmed registration via the agent's official CLI.
  // One-click registration only in the installed app, so a dev checkout never writes its own path into agent configs.
  handle('app:setup', setupHandler(() => mainWindow, agentCommand, app.isPackaged));
  // No arguments: the source, the URL and the installer are all fixed in main.
  handle('updates:status', async () => updates.status());
  handle('updates:check', () => updates.check());
  handle('updates:apply', () => updates.apply());

  handle('host:invite', () => {
    endHostSession(false);
    const { key, invite } = InviteKey.generate();
    hostInvite = new HostInvite(key);
    return { invite, peerId: key.peerId, expiresAt: hostInvite.expiresAt };
  });
  handle('host:cancel', () => endHostSession(false));
  handle('host:check', (transcript: string, proof: unknown) => {
    if (!hostInvite) return { ok: false, reason: 'Not sharing right now.', inviteClosed: true };
    return hostInvite.checkHelper(String(transcript), proof);
  });
  handle('host:approve', (transcript: string, helperName: unknown, grants: unknown) => {
    if (!hostInvite) throw new Error('Not sharing right now.');
    const proof = hostInvite.approve(String(transcript));
    hostInvite = undefined;
    const granted = hostSession.start(cleanName(helperName, 'Helper'), grants);
    showBanner();
    return { proof, grants: granted };
  });
  handle('host:grants', (grants: unknown) => {
    const before = hostSession.currentGrants;
    const updated = hostSession.setGrants(grants);
    // Any withdrawn permission invalidates host work, including a command awaiting review.
    if (grantsReduced(before, updated)) commandPrompt.cancel();
    updateBanner();
    return updated;
  });
  handle('host:end', () => endHostSession(false));
  handle('host:request', (request: unknown) => hostSession.handle(request));
  handle('banner:end', () => endHostSession(true), true);
  handle('banner:focus', () => mainWindow?.show(), true);

  handle('helper:join', (invite: unknown) => {
    endHelperSession();
    helperKey = InviteKey.fromInvite(String(invite));
    return { peerId: helperKey.peerId };
  });
  handle('helper:proof', (transcript: string) => {
    if (!helperKey) throw new Error('No invite');
    return { proof: helperKey.proof('helper', String(transcript)), code: helperKey.verificationCode(String(transcript)) };
  });
  handle('helper:verifyHost', (transcript: string, proof: unknown, hostName: unknown, grants: unknown) => {
    if (!helperKey || !helperKey.verify('host', String(transcript), proof)) {
      endHelperSession();
      return false;
    }
    helperKey = undefined;
    helperStage = undefined;
    helper = { connected: true, hostName: cleanName(hostName, 'Remote computer'), grants: parseGrants(grants) };
    return true;
  });
  handle('helper:grants', (grants: unknown) => {
    if (helper.connected) helper.grants = parseGrants(grants);
  });
  handle('helper:respond', (id: number, response: AgentResponse) => {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve(response && typeof response === 'object' && 'ok' in response ? response : { ok: false, error: 'Malformed response' });
  });
  handle('helper:end', () => endHelperSession());
  // Only an allowlisted code; anything else clears it. Ignored once connected.
  handle('helper:stage', (stage: unknown) => {
    helperStage = helper.connected ? undefined : parseHelperStage(stage);
  });

  // ---- windows
  function createMainWindow(): void {
    mainWindow = new BrowserWindow({
      width: 920,
      height: 640,
      minWidth: 760,
      minHeight: 540,
      show: false,
      title: 'WindowHarbor',
      backgroundColor: '#00000000',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      vibrancy: process.platform === 'darwin' ? 'sidebar' : undefined,
      backgroundMaterial: process.platform === 'win32' ? 'mica' : undefined,
      autoHideMenuBar: true,
      webPreferences: secureWebPreferences(),
    });
    mainWindow.loadFile(mainPage);
    mainWindow.once('ready-to-show', () => mainWindow?.show());
    mainWindow.on('closed', () => {
      mainWindow = undefined;
      app.quit();
    });
    // The renderer holds the peer connection and the consent UI; without it the person cannot see or stop anything.
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      helperStage = undefined;
      interruptSessions(`window ${details.reason}`);
    });
    // A reload (any newly committed document) or a failed load discards that renderer state just the same.
    // Blocked navigations never commit, so they don't end anything.
    mainWindow.webContents.on('did-navigate', () => {
      helperStage = undefined;
      dropSessions('window reloaded');
    });
    mainWindow.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      helperStage = undefined;
      dropSessions('window failed to load');
    });
  }

  function showBanner(): void {
    if (banner && !banner.isDestroyed()) {
      updateBanner();
      return;
    }
    const display = screen.getPrimaryDisplay().workArea;
    const width = 560;
    const b = new BrowserWindow({
      width,
      height: 52,
      x: Math.round(display.x + (display.width - width) / 2),
      y: display.y + 8,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      transparent: true,
      hasShadow: true,
      webPreferences: secureWebPreferences(),
    });
    banner = b;
    b.setAlwaysOnTop(true, 'screen-saver');
    b.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // A banner that cannot show its page is an invisible session: end it like a closed banner.
    // Only for the current banner, so a replaced one can never end a newer session.
    const failed = () => {
      if (banner === b && hostSession.isActive) endHostSession(true);
    };
    b.loadFile(bannerPage).then(
      () => {
        // After the first load, a reload (newly committed document) blanks the banner's state.
        b.webContents.on('did-navigate', failed);
      },
      failed,
    );
    b.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) failed();
    });
    // showInactive: the banner must never take the keyboard away from the person.
    b.once('ready-to-show', () => {
      if (b.isDestroyed()) return;
      b.showInactive();
      updateBanner();
    });
    b.webContents.on('render-process-gone', failed);
    b.on('closed', () => {
      if (banner !== b) return;
      banner = undefined;
      // Closing the banner any other way still ends the session: no invisible sessions.
      if (hostSession.isActive) endHostSession(true);
    });
  }

  function updateBanner(): void {
    if (banner && !banner.isDestroyed()) {
      banner.webContents.send('banner:state', { helperName: hostSession.helperName, grants: hostSession.currentGrants });
    }
  }

  function closeBanner(): void {
    const b = banner;
    banner = undefined;
    if (b && !b.isDestroyed()) b.destroy();
  }

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('web-contents-created', (_event, contents: WebContents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    endHostSession(false);
    endHelperSession();
    updates.stop();
    agentIpc?.stop();
  });

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    agentIpc = new AgentIpcServer(app.getPath('userData'), handleLocalAgent);
    try {
      await agentIpc.start();
    } catch (error) {
      console.error('WindowHarbor: local agent channel unavailable:', error);
    }
    createMainWindow();
    powerMonitor.on('lock-screen', () => interruptSessions('screen locked'));
    powerMonitor.on('suspend', () => interruptSessions('system suspend'));
    updates.start();
  });

  function agentCommand(): { command: string; args: string[] } {
    return app.isPackaged
      ? { command: process.execPath, args: ['--mcp'] }
      : { command: process.execPath, args: [app.getAppPath(), '--mcp'] };
  }

  // Read once: a broken network.json blocks sharing and joining until it is fixed and the app restarts.
  function networkConfig(): NetworkConfigResult {
    if (!network) {
      network = loadNetworkConfig(path.join(app.getPath('userData'), 'network.json'));
      if (network.error) console.error('WindowHarbor: network.json is invalid:', network.error);
    }
    return network;
  }
}

// A blocked or superseded navigation; the current document stays as it was.
const ERR_ABORTED = -3;

function secureWebPreferences(): Electron.WebPreferences {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    devTools: !app.isPackaged,
  };
}
