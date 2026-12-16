#!/usr/bin/env node
// Pairkite two-instance session rehearsal (dev-only, localhost-only). See README.md.
//
// REAL:      two Electron instances of the built app (dist/), each with its own throwaway --user-data-dir;
//            PeerJS signaling + WebRTC data channel through a local PeerServer and a loopback TURN relay;
//            invite, verification codes, approval, grants, revoke and stop through the app's own UI;
//            the helper's agent entry points (`--cli`, `--mcp`) over the app's private local IPC;
//            the native engine's read-only `status`; one harmless shell command (prints a fixed marker) run by the host.
// The test drives the real command window, accepting only its fixed printable marker.
// Optional stop variants simulate lifecycle events in the test instance.
// OPTIONAL:  on disposable Windows CI or explicitly on a Mac, drive the native fixture by pid and random title.
// NEVER:     any non-loopback network request,
//            the user's real profile, home folder or keychain.
//
// Exit codes: 0 PASS, 1 FAIL, 2 UNAVAILABLE (prerequisite missing; nothing tested).

import { localRelay } from './coturn.mjs';
import { observeRoute, verifyRoute } from './route.mjs';
import { fixtureTarget, verifyFixtureTitle } from '../native/target.mjs';
import { _electron } from 'playwright-core';
import { PeerServer } from 'peer';
import Turn from 'node-turn';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERBOSE = process.env.TD_QA_VERBOSE === '1';
const SHOTS = process.env.TD_QA_SHOTS ? path.resolve(process.env.TD_QA_SHOTS) : undefined;
// Reuse the lock rehearsal to cover a temporary helper profile with spaces.
const trial = process.env.TD_QA_STOP === 'lock-screen';
const TOTAL_MS = Number(process.env.TD_QA_TIMEOUT_MS) || 180_000;
const APPROVED = process.platform === 'win32' ? "[Console]::Write('QA-approved')" : 'printf QA-approved';
const DENIED = process.platform === 'win32' ? "[Console]::Write('QA-denied')" : 'printf QA-denied';
const NATIVE_PLATFORM = { darwin: /^macos$/, win32: /^win/i }[process.platform]; // agent-desktop `status` platform field

const log = (m) => console.log(`[session] ${m}`);
const pass = (m) => console.log(`[session] PASS ${m}`);
const clip = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);
class Unavailable extends Error {}

// ---------------------------------------------------------------- preflight
// Use the development runtime. Packaged apps deliberately disable the Node inspector Playwright needs.
let exe;
let appArgs;
function preflight() {
  if (!NATIVE_PLATFORM) throw new Unavailable(`native status is only rehearsed on macOS and Windows (this is ${process.platform})`);
  if (process.env.TD_QA_APP_EXE) throw new Unavailable('Use the dev runtime. Packaged builds disable inspection.');
  if (!existsSync(path.join(REPO, 'dist', 'main.js'))) throw new Unavailable('dist/main.js missing: run `npm run build` in the repo root first');
  try {
    exe = createRequire(path.join(REPO, 'package.json'))('electron');
  } catch {
    throw new Unavailable('electron not installed: run `npm ci` in the repo root first');
  }
  appArgs = ['.'];
}

// ---------------------------------------------------------------- resources (all cleaned up in finish())
const cleanup = [];
const children = new Set();
// Short root: macOS Unix socket paths for the app's agent IPC must stay under ~100 bytes.
const root = mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'td-session-'));
const home = path.join(root, 'home');
mkdirSync(home);
cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// Child env: no inherited Node/Electron overrides, a throwaway HOME (the host runs the shell command there).
const childEnv = { ...process.env, HOME: home, USERPROFILE: home };
for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_ENABLE_LOGGING']) delete childEnv[k];
childEnv.CODEX_HOME = path.join(home, '.codex');
childEnv.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
const chromiumFlags = ['--disable-background-networking', '--use-mock-keychain', '--no-first-run', '--disable-component-update'];

const freeUdpPort = () =>
  new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.once('error', reject);
    s.bind(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const withTimeout = (promise, ms, what) => {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`timeout: ${what}`)), ms)))]).finally(() =>
    clearTimeout(t),
  );
};

async function eventually(what, fn, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (Date.now() > end) throw new Error(`${what}: ${error.message}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

// ---------------------------------------------------------------- local network: PeerServer + loopback TURN
const route = process.env.PAIRKITE_QA_COTURN;
async function startNetwork() {
  let turnPort;
  do { turnPort = await freeUdpPort(); } while (turnPort >= 49160 && turnPort <= 49223);
  let iceServers;
  if (route) {
    iceServers = await localRelay(root, turnPort, route, cleanup);
  } else {
    const credential = randomBytes(20).toString('hex');
    const turn = new Turn({
      listeningIps: ['127.0.0.1'],
      relayIps: ['127.0.0.1'],
      listeningPort: turnPort,
      authMech: 'long-term',
      credentials: { qa: credential },
      debugLevel: VERBOSE ? 'INFO' : 'ERROR',
    });
    turn.start();
    cleanup.push(() => turn.stop());
    iceServers = [{ urls: `turn:127.0.0.1:${turnPort}?transport=udp`, username: 'qa', credential }];
  }
  const peer = await withTimeout(
    new Promise((resolve) => PeerServer({ host: '127.0.0.1', port: 0, path: '/', allow_discovery: false, key: 'peerjs' }, resolve)),
    5000,
    'local PeerServer',
  );
  cleanup.push(() => withTimeout(new Promise((r) => peer.close(r)), 2000, 'PeerServer close').catch(() => {}));
  const peerPort = peer.address().port;
  log(`local signaling 127.0.0.1:${peerPort}, loopback TURN ${route || "auto"} 127.0.0.1:${turnPort}`);
  return {
    peerServer: { host: '127.0.0.1', port: peerPort, path: '/', secure: false, key: 'peerjs' },
    iceServers,
  };
}

// ---------------------------------------------------------------- app instances
const apps = [];
const processes = new Map();

async function launch(role, network) {
  const dir = path.join(root, trial && role === 'helper' ? 'pk-trial-QA helper' : role);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(dir, 'network.json'), JSON.stringify(network));
  const app = await _electron.launch({
    executablePath: exe,
    args: [...appArgs, `--user-data-dir=${dir}`, ...chromiumFlags],
    cwd: REPO,
    env: childEnv,
    timeout: 20_000,
  });
  apps.push(app);
  processes.set(app, app.process());
  app.process().stderr?.on('data', (d) => VERBOSE && process.stderr.write(`[${role}:stderr] ${clip(d, 300)}\n`));

  // Guard 1: any non-loopback request from this instance is cancelled and fails the run.
  // Guard 2: deny any unrelated OS dialog. The real command window is driven below.
  await app.evaluate(
    ({ session, dialog, clipboard }) => {
      globalThis.__qa = { blocked: [], prompts: [], copied: [] };
      // Never change the person's clipboard. Capture only writes from the temporary app.
      clipboard.writeText = text => { globalThis.__qa.copied.push(text); };
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        const u = new URL(details.url);
        const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
        const ok = ['file:', 'devtools:', 'data:', 'blob:'].includes(u.protocol) || loopback;
        if (!ok) globalThis.__qa.blocked.push(details.url.slice(0, 120));
        callback({ cancel: !ok });
      });
      const answer = (opts) => {
        globalThis.__qa.prompts.push({ title: opts?.title });
        return 0;
      };
      dialog.showMessageBox = async (...a) => ({ response: answer(a.at(-1)), checkboxChecked: false });
      dialog.showMessageBoxSync = (...a) => answer(a.at(-1));
      dialog.showErrorBox = (title, content) => globalThis.__qa.prompts.push({ command: `error: ${title} ${content}`, run: false });
    },
  );

  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => console.log(`[${role}:pageerror] ${clip(e.message)}`));
  page.on('console', (m) => {
    if (VERBOSE || m.type() === 'error' || m.type() === 'warning') console.log(`[${role}:${m.type()}] ${clip(m.text().replace(/td[0-9a-f]{32}/gi, '[peer]'))}`);
  });
  await page.locator('#choose-host').waitFor();
  const cfg = await page.evaluate(() => window.harbor.config());
  assert.equal(cfg.network.peerServer.port, network.peerServer.port, `${role} did not load the local network.json`);
  if (route) await observeRoute(page, route !== 'direct');
  return { role, app, page, dir };
}

const qaState = (inst) => inst.app.evaluate(() => globalThis.__qa);
const shot = async (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`), scale: 'css', animations: 'disabled' }).catch(() => {});

// ---------------------------------------------------------------- helper-side agent entry points
function runChild(args, { input, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(exe, [...appArgs, ...args], { cwd: REPO, env: childEnv, timeout: timeoutMs, killSignal: 'SIGKILL' }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr || err.message)) : resolve(stdout),
    );
    children.add(child);
    child.on('exit', () => children.delete(child));
    if (input) child.stdin.end(input);
  });
}

const cli = async (inst, ...cmd) => JSON.parse(await runChild([`--user-data-dir=${inst.dir}`, '--cli', ...cmd]));
async function cliFails(inst, pattern, ...cmd) {
  const out = await cli(inst, ...cmd).then(
    (r) => ({ ok: true, r }),
    (e) => ({ ok: false, e }),
  );
  assert.equal(out.ok, false, `--cli ${cmd.join(' ')} unexpectedly succeeded: ${clip(JSON.stringify(out.r))}`);
  assert.match(out.e.message, pattern);
  return out.e.message;
}

// One short-lived `--mcp` process: sends each JSON-RPC call, matches replies by id, killed on timeout.
async function mcp(inst, calls, timeoutMs = 10_000, entry) {
  const child = spawn(entry?.command ?? exe, entry?.args ?? [...appArgs, `--user-data-dir=${inst.dir}`, '--mcp'], { cwd: REPO, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  child.on('exit', () => children.delete(child));
  let diagnostic = '';
  child.stderr.on('data', (d) => {
    diagnostic = (diagnostic + d).slice(-350);
    if (VERBOSE) process.stderr.write(`[mcp:stderr] ${clip(d)}\n`);
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  const replies = new Map();
  const rl = createInterface({ input: child.stdout });
  const waiters = new Map();
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      replies.set(msg.id, msg);
      waiters.get(msg.id)?.();
    } catch {
      /* not JSON-RPC; ignore */
    }
  });
  const exited = new Promise((_, rej) => child.on('close', (c, s) => rej(new Error(`mcp exited early (${c ?? s}) after ${replies.size} replies (stderr: ${clip(diagnostic) || 'none'})`))));
  exited.catch(() => {});
  try {
    const results = [];
    for (const [i, [method, params]] of calls.entries()) {
      const id = i + 1;
      const got = new Promise((r) => waiters.set(id, r));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      await Promise.race([got, exited]);
      const msg = replies.get(id);
      assert.ok(msg.result, `mcp ${method} returned no result: ${clip(JSON.stringify(msg))}`);
      results.push(msg.result);
    }
    return results;
  } finally {
    clearTimeout(timer);
    rl.close();
    child.stdin.end();
    setTimeout(() => child.exitCode == null && child.kill('SIGKILL'), 2000).unref();
  }
}
const toolJson = (r) => JSON.parse(r.content[0].text);
const mcpCalls = [
  ['initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'td-qa', version: '0' } }],
  ['tools/list', {}],
  ['tools/call', { name: 'remote_session', arguments: {} }],
  ['tools/call', { name: 'remote_status', arguments: {} }],
];

// Only act on a window with the exact nonce and pid we started.
// Test the whole helper MCP -> WebRTC -> host -> native accessibility path, including live withdrawal.
async function pairedDesktop(host, helper) {
  if (process.platform === 'darwin') {
    assert.equal(process.env.WH_QA_PAIRED_UI, 'mac-fixture');
  } else {
    assert.equal(process.platform, 'win32');
    assert.equal(process.env.GITHUB_ACTIONS, 'true');
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  }
  await host.page.check('#a-interact');
  await eventually('interact grant', async () => assert.equal((await cli(helper, 'session')).grants.interact, true));
  const nonce = randomBytes(8).toString('hex');
  // The two QA apps can retain focus on macOS. Minimize only their main
  // windows so the fixture can establish its foreground baseline first.
  async function setWorkspacesMinimized(minimize) {
    if (process.platform !== 'darwin') return;
    for (const instance of [helper, host]) {
      await withTimeout(instance.app.evaluate(async ({ BrowserWindow }, minimize) => {
        const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'));
        if (window.isMinimized() === minimize) return;
        await new Promise(resolve => {
          window.once(minimize ? 'minimize' : 'restore', () => resolve());
          if (minimize) window.minimize();
          else window.restore();
        });
      }, minimize), 5000, 'test window transition');
    }
    assert.equal(await host.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(w => w.webContents.getURL().endsWith('/banner.html') && w.isVisible() && !w.isMinimized())
    ), true, 'sharing strip must stay visible');
  }
  await setWorkspacesMinimized(true);
  const fixture = spawn(exe, [path.join(REPO, 'qa/native/fixture/main.cjs'), '--qa-nonce=' + nonce,
    '--user-data-dir=' + path.join(root, 'fixture')], { env: childEnv, stdio: ['pipe', 'pipe', 'inherit'] });
  children.add(fixture);
  fixture.once('exit', () => children.delete(fixture));
  fixture.stdin.on('error', () => {});
  const lines = createInterface({ input: fixture.stdout });
  const stream = lines[Symbol.asyncIterator]();
  async function receive(type) {
    for (;;) {
      const { value, done } = await stream.next();
      assert.equal(done, false, 'fixture exited');
      let reply;
      try { reply = JSON.parse(value); } catch { continue; }
      if (reply.type === type) return reply;
    }
  }
  async function call(name, args = {}, denied = false) {
    const [, result] = await mcp(helper, [mcpCalls[0], ['tools/call', { name, arguments: args }]], 35000);
    if (denied) {
      assert.equal(result.isError, true, name + ' succeeded after revocation');
      assert.match(result.content[0].text, /allowed|permission/i);
      return;
    }
    assert.ok(!result.isError, name + ' failed: ' + clip(result.content?.[0]?.text));
    return toolJson(result);
  }
  async function checkState() {
    fixture.stdin.write('{"type":"state","id":1}\n');
    const { state } = await withTimeout(receive('state'), 3000, 'fixture state');
    assert.equal(state.clicks, 1);
    assert.equal(state.status, 'applied:' + nonce);
    assert.equal(state.focusEvents.support, 0);
    assert.equal(state.pageFocusEvents, 0, 'target document received focus after startup');
    assert.equal(state.hasFocus, false);
    return state;
  }
  try {
    const ready = await withTimeout(receive('ready'), 15000, 'fixture ready');
    assert.equal(ready.pid, fixture.pid);
    const { windows } = await call('remote_windows');
    assert.ok(!windows.some(w => w.pid === host.app.process().pid), 'host approval UI visible to helper');
    const title = 'Pairkite QA Fixture ' + nonce;
    const target = fixtureTarget(windows, fixture.pid, title);
    const { controls } = await call('remote_snapshot', { windowId: target.windowId });
    verifyFixtureTitle(target, title, controls);
    const field = controls.find(c => c.ref && c.name === 'QA Name' && /field|edit|text/i.test(c.role));
    const button = controls.find(c => c.ref && c.name === 'QA Apply' && /button/i.test(c.role));
    assert.ok(field && button, 'fixture field and button must have semantic refs');
    await call('remote_set_value', { ref: field.ref, text: nonce });
    await call('remote_click', { ref: button.ref });
    await eventually('background action', async () => assert.equal((await checkState()).focused, 'decoy'));
    await setWorkspacesMinimized(false);
    await host.page.uncheck('#a-interact');
    await eventually('interact revoke', async () => assert.equal((await cli(helper, 'session')).grants.interact, false));
    await call('remote_click', { ref: button.ref }, true);
    await checkState();
    pass('paired MCP set the fixture value and invoked the button once without focus, then refused after revocation');
  } finally {
    lines.close();
    fixture.stdin.end('{"type":"quit"}\n');
  }
}

// Only the disposable helper's macOS permission reading is simulated. No OS grant is changed.
async function checkAccessibilityUpdates(helper) {
  if (process.platform !== 'darwin') {
    assert.equal(await helper.page.isVisible('#ax-row'), false);
    return;
  }
  const { app, page } = helper;
  await app.evaluate(({ systemPreferences }) => {
    const probe = globalThis.__qa.macPermission = {
      original: systemPreferences.isTrustedAccessibilityClient,
      allowed: false,
      prompts: 0,
    };
    systemPreferences.isTrustedAccessibilityClient = (prompt) => {
      if (prompt) probe.prompts++;
      return probe.allowed;
    };
  });
  try {
    const status = page.locator('#ax-title');
    for (const allowed of [false, true, false]) {
      await app.evaluate((_, on) => { globalThis.__qa.macPermission.allowed = on; }, allowed);
      const expected = allowed ? 'Accessibility is on' : 'Accessibility is off';
      await status.filter({ hasText: expected }).waitFor({ timeout: 10000 });
      assert.equal(await page.isVisible('#ax-button'), !allowed);
    }
    assert.equal(await app.evaluate(() => globalThis.__qa.macPermission.prompts), 0);
    pass('Mac home followed simulated grant and revocation without a prompt or refocus');
  } finally {
    await app.evaluate(({ systemPreferences }) => {
      systemPreferences.isTrustedAccessibilityClient = globalThis.__qa.macPermission.original;
      delete globalThis.__qa.macPermission;
    });
  }
}

// ---------------------------------------------------------------- the rehearsal
// Only fixed, harmless output markers run without a per-command prompt in this fixture.
async function runSessionCommands(host, helper) {
  const windows = [];
  const record = w => windows.push(w);
  host.app.on('window', record);
  try {
    for (const marker of ['QA-one', 'QA-two']) {
      const result = await cli(helper, 'terminal', APPROVED.replace('QA-approved', marker));
      assert.equal(result.stdout, marker);
      assert.equal(result.exitCode, 0);
    }
    assert.equal(windows.length, 0, 'unexpected review in session mode');
    pass('two commands completed under one host grant without additional prompts');
  } finally {
    host.app.off('window', record);
  }
}

async function exerciseBar(host, banner) {
  const width = () => host.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('banner.html')).getBounds().width);
  const full = await width();
  assert.equal(await banner.locator('.grip').evaluate(el => getComputedStyle(el).webkitAppRegion), 'drag');
  assert.equal(await banner.locator('#end').evaluate(el => getComputedStyle(el).webkitAppRegion), 'no-drag');
  const canMove = await host.app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('banner.html'));
    const { x, y } = win.getBounds();
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setPosition(x, Math.min(y + 70, area.y + area.height - 50));
    return win.isMovable() && win.getBounds().y !== y;
  });
  assert.ok(canMove, 'sharing bar cannot move');
  await banner.click('#collapse');
  await banner.locator('#expand').waitFor();
  await eventually('compact native bar', async () => assert.ok((await width()) < full * 0.75));
  assert.equal(await banner.isVisible('#end'), true);
  await shot(banner, '05-mini');
  await banner.click('#expand');
  await eventually('expanded native bar', async () => assert.equal(await width(), full));
  pass('sharing strip shrinks the native window, keeps End visible and expands again');
}

async function reconnect(host, helper, network) {
  const devices = inst => inst.page.evaluate(() => window.harbor.devices.list());
  for (const inst of [host, helper]) {
    const items = await devices(inst);
    assert.equal(items.length, 1, inst.role + ' did not save device');
    assert.deepEqual(Object.keys(items[0]).sort(), ['id','lastUsed','name','role']);
    assert.equal(items[0].role, inst.role);
    assert.equal(items[0].name, inst === host ? 'Mira' : 'Studio Mac');
    assert.deepEqual((await qaState(inst)).blocked, []);
    assert.deepEqual((await qaState(inst)).prompts, []);
  }
  // Restart from the same two disposable profiles. A saved row must survive a full restart.
  await Promise.all([host.app.close(), helper.app.close()]);
  Object.assign(host, await launch('host', network));
  Object.assign(helper, await launch('helper', network));
  assert.equal((await cli(helper, 'session')).connected, false);
  const row = inst => inst.page.locator('.saved-go').first();
  await row(host).waitFor();
  await row(helper).waitFor();
  await shot(helper.page, '06-saved');
  await shot(host.page, '06-saved-host');
  // Start with the host offline to exercise retry without pasting an invite.
  await row(helper).click();
  await helper.page.locator('#notice-retry').waitFor({timeout: 40000});
  const offline = await cli(helper, 'session');
  assert.equal(offline.stage, 'saved_offline');
  await shot(helper.page, '06-retry');
  await row(host).click();
  await host.page.locator('#host-wait-text').filter({hasText:/waiting/i}).waitFor();
  await helper.page.click('#notice-retry');
  await host.page.locator('#approve-allow').waitFor({timeout: 15000});
  await shot(host.page, '07-reconnect');
  assert.equal(await host.page.isVisible('#approve-code'), false);
  assert.equal(await host.page.isChecked('#g-view'), false);
  assert.equal(await host.page.isChecked('#g-terminal'), true);
  assert.equal(await host.page.isChecked('#g-session'), true);
  assert.equal((await cli(helper, 'session')).connected, false);
  await cliFails(helper, /not connected/i, 'terminal', DENIED);
  await host.page.click('#approve-allow');
  await helper.page.locator('#helper-end').waitFor();
  if (route) await verifyRoute(helper.page, route);
  const session = await cli(helper, 'session');
  assert.equal(session.connected, true);
  assert.equal(session.grants.terminalSession, true);
  await runSessionCommands(host, helper);
  await shot(host.page, '08-session');
  await shot(helper.page, '08-helper');
  await host.page.uncheck('#a-terminal');
  await eventually('revoke on reconnect', async () => assert.equal((await cli(helper, 'session')).grants.terminal, false));
  await cliFails(helper, /allowed|permission/i, 'terminal', DENIED);
  const bar = host.app.windows().find(p => p.url().endsWith('banner.html'));
  await bar.click('#collapse');
  await bar.locator('#expand').waitFor();
  await bar.click('#end');
  await helper.page.locator('#notice-home').waitFor();
  await eventually('end from compact bar', async () => assert.equal((await cli(helper,'session')).connected, false));
  for (const inst of [host,helper]) {
    if (await inst.page.isVisible('#notice-home')) await inst.page.click('#notice-home');
    await row(inst).waitFor();
    await inst.page.locator('.saved-forget').first().click();
    await inst.page.locator('.saved-forget[data-confirm]').first().click();
    await eventually('forget device', async () => assert.equal((await devices(inst)).length, 0));
  }
  pass('saved permissions survive restart and retry, require fresh approval and can be forgotten');
}

async function rehearse() {
  preflight();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  log(`app: electron . (${REPO}, dist/); profiles under ${root}`);
  if (!process.env.TD_QA_STOP) {
    const profile = { dir: path.join(root, 'offline') };
    const clean = (s) => s.replace(/\r\n/g, '\n').trim();
    const expected = clean(readFileSync(path.join(REPO, 'skills', 'pairkite', 'SKILL.md'), 'utf8'));
    const [init, listed, guide] = await mcp(profile, [
      mcpCalls[0], ['resources/list', {}], ['resources/read', { uri: 'pairkite://guide' }],
    ]);
    assert.ok(init.capabilities.resources);
    assert.match(init.instructions, /remote_session/);
    assert.ok(listed.resources.some(r => r.uri === 'pairkite://guide'));
    assert.equal(guide.contents[0].uri, 'pairkite://guide');
    assert.equal(clean(guide.contents[0].text), expected);
    assert.equal(clean(await runChild([`--user-data-dir=${profile.dir}`, '--cli', 'guide'])), expected);
    pass('offline MCP and CLI teach the same bundled guide before opening a window');
  }
  const network = await startNetwork();
  const host = await launch('host', network);
  const helper = await launch('helper', network);
  pass('two isolated instances started on the local network config');
  if (!process.env.TD_QA_STOP) await checkAccessibilityUpdates(helper);

  // Before any session: CLI and MCP reach the helper's running window but report "not connected".
  assert.equal((await cli(helper, 'session')).connected, false);
  await cliFails(helper, /not connected/i, 'status');
  {
    const [init, list, sess, status] = await mcp(helper, mcpCalls);
    assert.equal(init.serverInfo.name, 'pairkite');
    assert.deepEqual(list.tools.map((t) => t.name).sort(), [
      'remote_click', 'remote_session', 'remote_set_value', 'remote_snapshot', 'remote_status', 'remote_terminal', 'remote_windows',
    ]);
    assert.equal(toolJson(sess).connected, false);
    assert.equal(status.isError, true);
  }
  pass('CLI and MCP report no session before approval');

  // Host invites; helper joins with the code; both sides show the same verification code.
  await shot(host.page, '01-home');
  if (SHOTS) {
    await host.page.emulateMedia({ colorScheme: 'dark' });
    await shot(host.page, '01-home-dark');
    await host.page.emulateMedia({ colorScheme: 'light' });
  }
  await helper.page.click('#choose-setup');
  const copyPrompt = async selector => {
    await helper.page.click(selector);
    await eventually('copy reached main', async () => {
      assert.ok(await helper.app.evaluate(() => globalThis.__qa.copied.length > 0));
    });
    return helper.app.evaluate(() => globalThis.__qa.copied.shift());
  };
  await shot(helper.page, '01-agent-start');
  const prompt = await copyPrompt('#setup-agent-copy');
  assert.equal(prompt, await helper.page.textContent('#setup-agent-prompt'));
  assert.match(prompt, /--cli guide/);
  assert.match(prompt, /--cli session/);
  assert.ok(prompt.includes(exe.split(path.sep).at(-1)));
  if (trial) {
    assert.equal(await helper.page.locator('[data-setup-persistent]:visible').count(), 0);
    assert.doesNotMatch(prompt, /t3_mcp_server_update|mcp add/);
  } else {
    await helper.page.locator('#setup-t3-card summary').click();
    await helper.page.locator('#setup-t3').filter({ hasText: 't3_mcp_server_update' }).waitFor();
    await helper.page.locator('#setup-t3-card summary').click();
  }
  const entry = JSON.parse(await helper.page.textContent('#setup-json')).mcpServers.pairkite;
  assert.equal(entry.args.at(-1), '--mcp');
  assert.ok(path.isAbsolute(entry.command));
  assert.equal(realpathSync(entry.command), realpathSync(exe));
  assert.equal(entry.args.length, 3);
  assert.equal(realpathSync(entry.args[0]), realpathSync(REPO));
  assert.ok(entry.args[1].startsWith('--user-data-dir='));
  // Electron can resolve /tmp to /private/tmp on macOS.
  assert.equal(realpathSync(entry.args[1].slice('--user-data-dir='.length)), realpathSync(helper.dir));
  assert.ok(prompt.includes(entry.args[1]), 'the agent prompt must identify this profile');
  await shot(helper.page, '01-setup');
  await helper.page.click('#back');
  pass(trial ? 'temporary profile offers only Copy for agent' : 'agent setup provides T3 and stdio instructions');
  assert.equal(await helper.page.isDisabled('#helper-connect'), true);
  await helper.page.fill('#helper-invite', 'WH1-incomplete');
  assert.equal(await helper.page.isDisabled('#helper-connect'), true);
  await host.page.click('#edit-names');
  await host.page.fill('#host-name', 'Studio Mac');
  await host.page.click('#edit-names');
  await host.page.click('#host-start');
  await host.page.locator('#invite-code').filter({ hasText: /\S/ }).waitFor({ timeout: 10_000 });
  const invite = (await host.page.textContent('#invite-code')).trim();
  assert.ok(/^WH2-[A-Za-z0-9_-]{22}$/.test(invite), 'expected a compact private invite');
  await shot(host.page, '01-invite');
  const reveal = host.page.locator('#invite-reveal');
  assert.equal(await reveal.getAttribute('aria-pressed'), 'false');
  await reveal.click();
  assert.equal(await reveal.getAttribute('aria-pressed'), 'true');
  await reveal.click();
  assert.equal(await reveal.getAttribute('aria-pressed'), 'false');
  await host.page.locator('#host-wait-text').filter({ hasText: /waiting/i }).waitFor();
  await helper.page.click('#edit-names');
  await helper.page.fill('#helper-name', 'Mira');
  if (process.env.TD_QA_STOP) await helper.page.uncheck('#helper-remember');
  await helper.page.click('#edit-names');
  await helper.page.fill('#helper-invite', invite);
  assert.equal(await helper.page.isEnabled('#helper-connect'), true);
  assert.equal(await helper.page.isVisible('#helper-connect-label'), true);
  assert.ok(await helper.page.isVisible('#helper-invite'), 'paste must not connect automatically');
  const pasted = await cli(helper, 'session');
  assert.equal(pasted.connected, false);
  assert.equal(pasted.stage, 'ready');
  assert.ok(!JSON.stringify(pasted).includes(invite));
  if (process.env.TD_QA_STOP) await helper.page.click('#helper-connect');
  else await helper.page.press('#helper-invite', 'Enter');
  await host.page.locator('#approve-allow').waitFor({ timeout: 15_000 });
  await helper.page.locator('#helper-code').filter({ hasText: /\S/ }).waitFor();
  assert.equal((await host.page.textContent('#approve-code')).trim(), (await helper.page.textContent('#helper-code')).trim());
  await shot(host.page, '02-approve');
  pass('invite delivered over local signaling; verification codes match');

  const pending = await cli(helper, 'session');
  assert.equal(pending.connected, false, 'connected before the host approved');
  assert.equal(pending.stage, 'approval');
  const progress = JSON.stringify(pending);
  const code = (await helper.page.textContent('#helper-code')).trim();
  assert.ok(!progress.includes(invite) && !progress.includes(code) && !progress.includes(code.replace(/\s/g, '')));
  assert.ok(!progress.includes('Studio Mac') && !progress.includes('Mira'));
  assert.deepEqual(toolJson((await mcp(helper, mcpCalls.slice(0, 3)))[2]), pending);
  pass('agent sees Join and approval progress without invite, comparison code or peer names');
  assert.equal(await host.page.isChecked('#g-interact'), false);
  assert.equal(await host.page.isChecked('#g-terminal'), false);
  if (process.env.TD_QA_STOP) assert.equal(await host.page.isVisible('#g-remember-row'), false);
  else await host.page.check('#g-remember');
  if (SHOTS) {
    await host.page.check('#g-terminal');
    assert.equal(await host.page.isChecked('#g-session'), true);
    await shot(host.page, '02-once');
    await host.page.uncheck('#g-terminal');
  }
  await host.page.click('#approve-allow');
  await helper.page.locator('#helper-end').waitFor({ timeout: 10_000 });
  if (route) await verifyRoute(helper.page, route);
  const session = await cli(helper, 'session');
  assert.equal(session.connected, true);
  assert.equal(session.helping, 'Studio Mac');
  if (process.env.TD_QA_STOP) {
    for (const inst of [host, helper]) assert.deepEqual(await inst.page.evaluate(() => window.harbor.devices.list()), []);
    pass('helper opted out, neither computer saved a pairing');
  }
  assert.deepEqual(session.grants, { view: true, interact: false, terminal: false });
  await shot(helper.page, '03-agent-handoff');
  const connectedPrompt = await copyPrompt('#helper-agent-copy');
  assert.equal(connectedPrompt, prompt, 'copying while connected must not add session information');
  assert.ok(!connectedPrompt.includes(invite) && !connectedPrompt.includes('Studio Mac') && !connectedPrompt.includes('Mira'));
  pass('one prompt works from setup and the active session with no remote information');
  const commands = helper.page.locator('.setup-details');
  if (trial) {
    assert.equal(await commands.isVisible(), false);
  } else {
    await commands.locator('summary').click();
    for (const id of ['snip-claude', 'snip-codex', 'snip-raw']) {
      const box = helper.page.locator('#' + id);
      await box.waitFor();
      const line = await box.textContent();
      assert.ok(line.includes(entry.args[1]));
      if (id !== 'snip-raw') assert.match(line, /\bpairkite --/);
      assert.ok(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), id + ' clips');
      assert.equal(await copyPrompt('[data-copy="' + id + '"]'), line);
    }
    await shot(helper.page, '03-commands');
    await commands.locator('summary').click();
  }
  await shot(helper.page, '03-connected');
  pass('host approval with view-only grants reached the helper CLI');

  // Real native engine on the host, read-only.
  const status = await cli(helper, 'status');
  assert.match(String(status.platform), NATIVE_PLATFORM);
  {
    // Use the exact command and arguments shown by Agent setup, with no extra flags.
    const [, , sess, st] = await mcp(helper, mcpCalls, 10_000, entry);
    assert.equal(toolJson(sess).connected, true);
    assert.notEqual(st.isError, true, `MCP remote_status failed: ${clip(st.content?.[0]?.text)}`);
    assert.match(String(toolJson(st).platform), NATIVE_PLATFORM);
  }
  pass(`native status over WebRTC via CLI and MCP (engine ${clip(status.version, 40)})`);

  // Terminal without the grant: refused by the host before any prompt.
  await cliFails(helper, /allowed|permission/i, 'terminal', DENIED);
  assert.equal((await qaState(host)).prompts.length, 0, 'host prompted although terminal was not granted');
  pass('terminal refused without grant, no prompt shown');

  // Approve a real command, then exercise decline, Escape, revocation and a long, literal command.
  await host.page.check('#a-terminal');
  await eventually('session commands reach helper', async () =>
    assert.equal((await cli(helper, 'session')).grants.terminalSession, true));
  await runSessionCommands(host, helper);
  await shot(host.page, '03-session-commands');
  if (SHOTS) {
    const activeBar = host.app.windows().find(p => p.url().endsWith('banner.html'));
    await shot(activeBar, '03-bar');
  }
  await host.page.uncheck('#a-session');
  await eventually('switching to per-command review reaches helper', async () => {
    const { grants } = await cli(helper, 'session');
    assert.equal(grants.terminal, true);
    assert.equal(grants.terminalSession, undefined);
  });
  async function review(command, action) {
    const prompt = host.app.waitForEvent('window', { timeout: 9000 });
    const request = action === 'run' ? cli(helper, 'terminal', command) :
      cliFails(helper, /did not approve|denied|changed permissions|stopped/i, 'terminal', command);
    request.catch(() => {});
    const page = await prompt;
    page.setDefaultTimeout(8000);
    await page.locator('#command-text').filter({ hasText: /QA-/ }).waitFor();
    assert.equal(await page.textContent('#command-text'), command);
    assert.equal(await page.textContent('#command-helper'), 'Mira');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'command-decline');
    const closed = page.waitForEvent('close');
    if (action === 'run') {
      assert.equal(command, APPROVED);
      await page.waitForSelector('#command-run:enabled');
      await shot(page, '03-review');
      await page.click('#command-run');
    } else if (action === 'escape') {
      // A decision for an old review cannot act on the current one.
      const staleRejected = await page.evaluate(async () => {
        try {
          await window.commandPrompt.decide('expired-review', false);
          return false;
        } catch (error) {
          return /Not allowed/.test(String(error));
        }
      });
      assert.equal(staleRejected, true, 'stale command decision must be refused');
      assert.equal(await page.locator('#command-text img').count(), 0);
      await page.keyboard.down('Escape').catch((e) => { if (!page.isClosed()) throw e; });
    } else if (action === 'revoke-view') {
      await host.page.uncheck('#a-view');
    } else if (action === 'revoke') {
      await host.page.uncheck('#a-terminal');
    } else {
      await page.click('#command-decline');
    }
    await closed;
    return request;
  }
  const ran = await review(APPROVED, 'run');
  assert.equal(ran.stdout, 'QA-approved');
  assert.equal(ran.exitCode, 0);
  await review(DENIED, 'decline');
  await review(DENIED + '\n' + '# <img src="no">\n'.repeat(40) + '# QA-end', 'escape');
  await review(DENIED, 'revoke-view');
  await eventually('command review cancelled on view withdrawal', async () => {
    const { grants } = await cli(helper, 'session');
    assert.equal(grants.view, false);
    assert.equal(grants.terminal, true);
  });
  await host.page.check('#a-view');
  await review(DENIED, 'revoke');
  await eventually('terminal revoke', async () => assert.equal((await cli(helper, 'session')).grants.terminal, false));
  await host.page.check('#a-terminal');
  pass('real command window approved the exact command, refused via button and Escape, closed on revoke');

  if (['1', 'mac-fixture'].includes(process.env.WH_QA_PAIRED_UI)) await pairedDesktop(host, helper);

  // Live revoke of "view".
  await host.page.uncheck('#a-view');
  await eventually('view revoke', () => cliFails(helper, /allowed|permission/i, 'status'));
  await shot(host.page, '04-active');
  pass('live revoke of view enforced');

  // Stop from the host's always-on-top banner.
  const banner = await eventually('banner window', async () => {
    const w = host.app.windows().find((p) => p.url().endsWith('banner.html'));
    assert.ok(w, 'no banner');
    return w;
  });
  await shot(banner, '05-banner');
  await exerciseBar(host, banner);
  const stop = process.env.TD_QA_STOP || 'button';
  assert.ok(['button', 'lock-screen', 'suspend', 'banner-loss', 'reload', 'banner-reload'].includes(stop), 'unsupported TD_QA_STOP');
  const hostState = await qaState(host);
  if (stop === 'button') {
    await banner.click('#end');
  } else if (stop === 'reload' || stop === 'banner-reload') {
    const closing = banner.waitForEvent('close', { timeout: 6000 });
    await host.app.evaluate(({ BrowserWindow }, isBanner) => {
      const suffix = isBanner ? 'banner.html' : 'index.html';
      BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(suffix)).reload();
    }, stop === 'banner-reload');
    await closing;
  } else if (stop === 'banner-loss') {
    await host.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('banner.html'));
      w.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    });
  } else {
    const closed = new Promise(resolve => processes.get(host.app).once('exit', resolve));
    await host.app.evaluate(({ powerMonitor }, event) => {
      setImmediate(() => powerMonitor.emit(event));
    }, stop);
    assert.equal(await withTimeout(closed, 6000, 'host process exit'), 0);
    assert.equal(existsSync(path.join(host.dir, 'agent-endpoint.json')), false, 'host endpoint survived shutdown');
  }
  await helper.page.locator('#notice-home').waitFor({ timeout: stop === 'button' ? 10_000 : 55_000 });
  await eventually('session end reaches helper CLI', async () => assert.equal((await cli(helper, 'session')).connected, false));
  assert.equal(toolJson((await mcp(helper, mcpCalls.slice(0, 3)))[2]).connected, false);
  await cliFails(helper, /not connected/i, 'status');
  pass(`${stop} ended the session for helper UI, CLI and MCP`);
  if (stop === 'button') await reconnect(host, helper, network);

  for (const inst of [host, helper]) {
    const { blocked, prompts } = inst === host && ['lock-screen', 'suspend'].includes(stop) ? hostState : await qaState(inst);
    assert.deepEqual(blocked, [], `${inst.role} attempted non-loopback requests`);
    assert.deepEqual(prompts, [], inst.role + ' showed an unexpected native dialog');
  }
  pass('no non-loopback requests; no unexpected dialogs');
}

// ---------------------------------------------------------------- teardown
let finishing = false;
async function finish(code, message) {
  if (finishing) return;
  finishing = true;
  for (const app of apps) {
    const proc = processes.get(app);
    if (proc.exitCode !== null || proc.signalCode !== null) continue;
    await withTimeout(app.close(), 5000, 'close').catch(() => proc.kill('SIGKILL'));
  }
  for (const child of children) child.kill('SIGKILL');
  for (const fn of cleanup.reverse()) await Promise.resolve().then(fn).catch(() => {});
  console.log(code === 0 ? 'RESULT: PASS' : `RESULT: ${code === 2 ? 'UNAVAILABLE' : 'FAIL'} — ${clip(message, 600)}`);
  process.exit(code);
}

const watchdog = setTimeout(() => finish(1, `overall timeout after ${TOTAL_MS} ms`), TOTAL_MS);
watchdog.unref();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => finish(1, `interrupted (${sig})`));

rehearse().then(
  () => finish(0),
  async (error) => {
    if (error instanceof Unavailable) return finish(2, error.message);
    for (const inst of apps) {
      for (const w of inst.windows()) {
        const view = await w.evaluate(() => document.querySelector('[data-view]:not([hidden])')?.dataset.view).catch(() => '');
        const notice = await w.locator('#notice-text').textContent({ timeout: 300 }).catch(() => '');
        console.log(`[session] state: ${clip(w.url().split('/').pop(), 40)} view=${view} notice=${clip(notice, 120)}`);
      }
    }
    return finish(1, error.message);
  },
);
