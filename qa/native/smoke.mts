// Pairkite native smoke test. Run from the repo root:  npx tsx qa/native/smoke.mts
// Exit codes: 0 pass, 1 fail, 2 unavailable (missing prerequisite or accessibility permission).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { fixtureTarget, verifyFixtureTitle } from './target.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const STEP_TIMEOUT_MS = 20_000;

class Unavailable extends Error {}

const log = (msg: string) => console.log(`[qa] ${msg}`);

// ---------- prerequisites ----------
function resolvePrereqs() {
  const req = createRequire(join(REPO, 'package.json'));
  let electron: string;
  try {
    electron = req('electron') as string; // the npm package exports the binary path
  } catch {
    throw new Unavailable('electron is not installed (run npm install in the repo).');
  }
  let binary = process.env.AGENT_DESKTOP_BIN;
  if (!binary) {
    try {
      const platform = req('agent-desktop/lib/platform.js');
      const entry = platform.resolve(process.platform, process.arch);
      if (!entry) throw new Unavailable(`agent-desktop has no binary for ${process.platform}-${process.arch}.`);
      binary = join(dirname(req.resolve('agent-desktop/package.json')), 'bin', entry.binaryName);
    } catch (err) {
      if (err instanceof Unavailable) throw err;
      throw new Unavailable('agent-desktop is not installed (run npm install in the repo).');
    }
  }
  if (!existsSync(binary)) {
    throw new Unavailable(`agent-desktop native binary not found at ${binary} (run npm rebuild agent-desktop, or set AGENT_DESKTOP_BIN).`);
  }
  const engineFile = join(REPO, 'src', 'engine.ts');
  if (!existsSync(engineFile)) throw new Unavailable(`engine not present yet: ${engineFile}`);
  return { electron, binary, engineFile };
}

// ---------- fixture process ----------
type FixtureState = {
  value: string;
  status: string;
  clicks: number;
  pageFocusEvents: number;
  hasFocus: boolean;
  focused: 'support' | 'decoy' | 'other' | null;
  focusEvents: { support: number; decoy: number };
};

function startFixture(electron: string, nonce: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // must run as a GUI app
  const child: ChildProcess = spawn(electron, [join(HERE, 'fixture', 'main.cjs'), `--qa-nonce=${nonce}`], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env,
  });
  child.stdin!.on('error', () => {}); // fixture may exit first; exit is handled below
  const waiters = new Map<string, (msg: any) => void>();
  let nextId = 0;
  let exited = false;
  child.on('exit', () => {
    exited = true;
    for (const w of waiters.values()) w({ type: 'exit' });
    waiters.clear();
  });
  createInterface({ input: child.stdout! }).on('line', (line) => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // ignore Electron/Chromium noise
    }
    const key = msg.type === 'ready' ? 'ready' : String(msg.id);
    waiters.get(key)?.(msg);
    waiters.delete(key);
  });
  const wait = (key: string) =>
    withTimeout(
      new Promise<any>((res) => (exited ? res({ type: 'exit' }) : waiters.set(key, res))),
      `fixture ${key}`,
    ).then((msg) => {
      if (msg.type === 'exit') throw new Error('fixture exited unexpectedly');
      if (msg.error) throw new Error(`fixture: ${msg.error}`);
      return msg;
    });
  return {
    child,
    ready: wait('ready') as Promise<{ pid: number; supportTitle: string; decoyTitle: string }>,
    async state(): Promise<FixtureState> {
      const id = String(++nextId);
      const p = wait(id);
      child.stdin!.write(JSON.stringify({ type: 'state', id }) + '\n');
      return (await p).state;
    },
    async stop() {
      if (exited) return;
      child.stdin!.write(JSON.stringify({ type: 'quit' }) + '\n');
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(3000)]);
      if (!exited) child.kill();
    },
  };
}

// ---------- helpers ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, what: string, ms = STEP_TIMEOUT_MS): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error(`timed out: ${what}`)), ms))),
  ]).finally(() => clearTimeout(t));
}

// Engine results may be the raw agent-desktop envelope or just its data.
function unwrap(result: any): any {
  if (result && typeof result === 'object' && 'ok' in result) {
    if (result.ok === false) throw new EngineError(result.error ?? result);
    return result.data ?? result;
  }
  return result;
}

class EngineError extends Error {
  constructor(readonly detail: any) {
    super(typeof detail?.message === 'string' ? `${detail.code ?? 'ERROR'}: ${detail.message}` : JSON.stringify(detail));
  }
}

function isPermissionDenied(err: unknown): boolean {
  const text = err instanceof EngineError ? JSON.stringify(err.detail) : String((err as any)?.stack ?? err);
  return /PERM_DENIED|accessibility permission|not trusted|AXIsProcessTrusted/i.test(text);
}

function windowList(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.windows)) return data.windows;
  throw new Error('windows: unexpected result shape');
}

type Node = { role?: string; name?: string; ref_id?: string; ref?: string; children?: Node[] };
function findNode(root: Node, pred: (n: Node) => boolean): Node | undefined {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n && typeof n === 'object') {
      if (pred(n)) return n;
      if (Array.isArray(n.children)) stack.push(...n.children);
    }
  }
  return undefined;
}
const refOf = (n: Node | undefined) => n?.ref_id ?? n?.ref;

async function waitForState(fixture: ReturnType<typeof startFixture>, what: string, ok: (s: FixtureState) => boolean) {
  // Bounded settle for the DOM to reflect an accessibility action (max ~3 s).
  let s = await fixture.state();
  for (let i = 0; i < 20 && !ok(s); i++) {
    await sleep(150);
    s = await fixture.state();
  }
  if (!ok(s)) throw new Error(`${what} — fixture state: ${JSON.stringify(s)}`);
  return s;
}

function assertFocusUnchanged(s: FixtureState, step: string) {
  if (s.focused !== 'decoy' || s.focusEvents.support !== 0 || s.pageFocusEvents !== 0 || s.hasFocus) {
    throw new Error(`focus moved during ${step}: ${JSON.stringify({ focused: s.focused, focusEvents: s.focusEvents, pageFocusEvents: s.pageFocusEvents, supportHasFocus: s.hasFocus })}`);
  }
}

// ---------- test ----------
async function main(): Promise<number> {
  const { electron, binary, engineFile } = resolvePrereqs();
  const nonce = randomBytes(4).toString('hex');
  const text = `harbor-qa-${nonce}`;
  log(`platform ${process.platform}-${process.arch}, nonce ${nonce}`);

  const fixture = startFixture(electron, nonce);
  let engine: any;
  const stopAll = () => void fixture.child.kill();
  process.once('SIGINT', stopAll);
  try {
    const ready = await fixture.ready;
    log(`fixture pid ${ready.pid}`);

    const baseline = await fixture.state();
    if (baseline.focused !== 'decoy') {
      throw new Error(`could not establish baseline: decoy window is not focused (${baseline.focused}). Do not click other windows while the test runs.`);
    }

    // GUI ops must never ask to run shell commands: deny and record any request.
    const confirmRequests: string[] = [];
    const { createEngine } = await import(pathToFileURL(engineFile).href);
    engine = createEngine({
      binary,
      confirmCommand: async (command: string) => {
        confirmRequests.push(command);
        return false;
      },
    });
    const run = async (req: object) =>
      unwrap(await withTimeout(Promise.resolve(engine.run(req)), `engine ${JSON.stringify(req)}`));

    // 1. Find the fixture window only; other windows are never printed or snapshotted.
    const windows = windowList(await run({ op: 'windows' }));
    if (ready.pid !== fixture.child.pid) throw new Error('Unexpected fixture pid');
    const target = fixtureTarget(windows, ready.pid, ready.supportTitle);
    const windowId = String(target.windowId ?? target.id);
    log(`PASS windows: fixture window id ${windowId}`);

    // 2. Snapshot the fixture window and pick its refs.
    const firstStart = performance.now();
    const snap = await run({ op: 'snapshot', windowId }).catch((failure) => {
      // Only on the disposable runner, inspect the fixture's UIA roles when activation fails.
      // No titles, values, window contents or stable refs are logged.
      if (process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' && target.pid === ready.pid) {
        const probe = spawnSync(binary, ['snapshot', '--window-id=' + windowId, '--force-electron-a11y', '--max-depth=30'],
          { encoding: 'utf8', timeout: 6000 });
        try {
          const data = JSON.parse(probe.stdout);
          const roles: string[] = [];
          findNode(data.data?.tree, (n) => (roles.push(n.role ?? '?'), false));
          log('fixture role diagnostics: ' + JSON.stringify(roles.slice(0, 60)));
        } catch { log('fixture role diagnostics unavailable'); }
      }
      throw failure;
    });
    if (snap?.windowId !== undefined && snap.windowId !== windowId) throw new Error('snapshot returned a different window');
    const firstMs = Math.round(performance.now() - firstStart);
    const nodes: Node[] = Array.isArray(snap?.controls) ? snap.controls : [];
    if (!nodes.length && snap?.tree) findNode(snap.tree, (n) => (nodes.push(n), false));
    verifyFixtureTitle(target, ready.supportTitle, nodes);
    const field = nodes.find((n) => !!refOf(n) && /text|field|edit|combo/i.test(n.role ?? '') && (n.name ?? '').includes('QA Name'));
    const button = nodes.find((n) => !!refOf(n) && /button/i.test(n.role ?? '') && (n.name ?? '').includes('QA Apply'));
    if (!field || !button) {
      const seen = nodes.map((n) => `${n.role}:${n.name ?? ''}`).slice(0, 40).join(', ');
      throw new Error(`snapshot missing ${!field ? '"QA Name" field ' : ''}${!button ? '"QA Apply" button' : ''} (fixture controls: ${seen})`);
    }
    const fieldRef = refOf(field)!;
    const buttonRef = refOf(button)!;
    log(`PASS snapshot: field ${fieldRef}, button ${buttonRef}`);

    // 3. setValue -> DOM input value, focus untouched.
    const setRes = await run({ op: 'setValue', ref: fieldRef, text }).catch(async failure => {
      // Never repeat a write after an uncertain delivery. Check the controlled
      // fixture directly so a missed edit is distinct from late verification.
      const current = await fixture.state();
      const settled = current.value === text ? current :
        await waitForState(fixture, 'edit never appeared', state => state.value === text).catch(() => null);
      log('setValue failed; fixture value matched immediately=' + (current.value === text) +
        ', after settle=' + (settled?.value === text) + ', target gained focus=' + (current.focusEvents.support > 0));
      throw failure;
    });
    let s = await waitForState(fixture, 'setValue did not reach the input', (x) => x.value === text);
    assertFocusUnchanged(s, 'setValue');
    log(`PASS setValue: input value set, decoy kept focus (delivery ${setRes?.delivery ?? 'n/a'})`);

    // 4. click -> button handler ran exactly once, focus untouched.
    const clickRes = await run({ op: 'click', ref: buttonRef });
    s = await waitForState(fixture, 'click did not run the button handler', (x) => x.clicks >= 1);
    if (s.clicks !== 1 || s.status !== `applied:${text}`) throw new Error(`unexpected click effect: ${JSON.stringify(s)}`);
    assertFocusUnchanged(s, 'click');
    log(`PASS click: button handler ran once, decoy kept focus (delivery ${clickRes?.delivery ?? 'n/a'})`);

    // 5. A stale ref from before a new snapshot must be refused, and nothing must reach the DOM.
    const nextStart = performance.now();
    const fresh = await run({ op: 'snapshot', windowId });
    const nextMs = Math.round(performance.now() - nextStart);
    if (!fresh.controls?.some((c: Node) => c.name?.includes('QA Apply') && refOf(c) && refOf(c) !== buttonRef)) {
      throw new Error('New snapshot did not return a fresh QA Apply control');
    }
    log('Verified window read times in ms, initial ' + firstMs + ', repeat ' + nextMs);
    const stale = await withTimeout(Promise.resolve(engine.run({ op: 'click', ref: buttonRef })), 'stale click');
    if ((stale as any)?.ok !== false) throw new Error(`stale ref was accepted: ${JSON.stringify(stale)}`);
    s = await fixture.state();
    if (s.clicks !== 1) throw new Error(`stale click reached the fixture: ${JSON.stringify(s)}`);
    assertFocusUnchanged(s, 'stale click');
    log(`PASS stale ref refused (${(stale as any).error?.code})`);

    if (confirmRequests.length) throw new Error(`GUI ops requested shell approval: ${JSON.stringify(confirmRequests)}`);
    log('PASS no shell approval requested');
    log('RESULT: PASS');
    return 0;
  } catch (err) {
    if (isPermissionDenied(err)) {
      throw new Unavailable('accessibility permission is not granted to this terminal. Not requesting it; grant it manually and rerun.');
    }
    throw err;
  } finally {
    process.off('SIGINT', stopAll);
    try {
      await engine?.close?.();
    } catch (err) {
      log(`warning: engine.close failed: ${String(err)}`);
    }
    await fixture.stop();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof Unavailable) {
      log(`RESULT: UNAVAILABLE — ${err.message}`);
      process.exit(2);
    }
    log(`RESULT: FAIL — ${err?.message ?? err}`);
    process.exit(1);
  },
);
