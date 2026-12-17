import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UpdateStatus } from '../shared/updates';
import {
  CancelledError,
  RELEASES_API,
  RELEASES_URL,
  type SignedUpdater,
  type UpdateDeps,
  UpdateController,
  compareVersions,
  decideMode,
  describeError,
  newestRelease,
  parseAppUpdateYml,
  parseVersion,
} from './updates';

const SIGNED_PKG = JSON.stringify({ name: 'windowharbor', windowHarborSignedUpdates: true });
const YML_MAC = 'owner: shubham909090\nrepo: Zoop\nprovider: github\nupdaterCacheDirName: windowharbor-updater\n';
const YML_WIN = `${YML_MAC}publisherName:\n  - Shubham Temak\n`;
const base = { packaged: true, platform: 'darwin' as const, customNetwork: false, packageJson: SIGNED_PKG, appUpdateYml: YML_MAC };

test('mode: dev, unknown OS and custom network.json never touch the network', () => {
  assert.equal(decideMode({ ...base, packaged: false }).kind, 'disabled');
  assert.equal(decideMode({ ...base, platform: 'linux' }).kind, 'disabled');
  assert.equal(decideMode({ ...base, customNetwork: true }).kind, 'disabled');
});

test('mode: signed only with the metadata flag and a matching app-update.yml (+ publisher on Windows)', () => {
  assert.equal(decideMode(base).kind, 'signed');
  assert.equal(decideMode({ ...base, platform: 'win32', appUpdateYml: YML_WIN }).kind, 'signed');
  assert.equal(decideMode({ ...base, platform: 'win32', appUpdateYml: `${YML_MAC}publisherName: "Shubham Temak"\n` }).kind, 'signed');
  // Anything less falls back to notify-only.
  assert.equal(decideMode({ ...base, platform: 'win32' }).kind, 'preview');
  assert.equal(decideMode({ ...base, packageJson: '{"windowHarborSignedUpdates":"true"}' }).kind, 'preview');
  assert.equal(decideMode({ ...base, packageJson: '{' }).kind, 'preview');
  assert.equal(decideMode({ ...base, packageJson: undefined }).kind, 'preview');
  assert.equal(decideMode({ ...base, appUpdateYml: undefined }).kind, 'preview');
  assert.equal(decideMode({ ...base, appUpdateYml: YML_MAC.replace('shubham909090', 'someone-else') }).kind, 'preview');
  assert.equal(decideMode({ ...base, appUpdateYml: YML_MAC.replace('github', 'generic') }).kind, 'preview');
  assert.equal(decideMode({ ...base, appUpdateYml: YML_MAC.replace('Zoop', 'SomethingElse') }).kind, 'preview');
});

test('both previous names remain valid in signed metadata and releases come from Zoop', () => {
  for (const previous of ['Pairkite', 'WindowHarbor']) {
    assert.equal(decideMode({ ...base, appUpdateYml: YML_MAC.replace('Zoop', previous) }).kind, 'signed');
    assert.equal(decideMode({ ...base, platform: 'win32', appUpdateYml: YML_WIN.replace('Zoop', previous) }).kind, 'signed');
  }
  assert.equal(RELEASES_URL, 'https://github.com/shubham909090/Zoop/releases');
  assert.equal(RELEASES_API, 'https://api.github.com/repos/shubham909090/Zoop/releases?per_page=20');
});

test('app-update.yml parsing', () => {
  assert.deepEqual(parseAppUpdateYml(YML_WIN), { provider: 'github', owner: 'shubham909090', repo: 'Zoop', publisherName: ['Shubham Temak'] });
  assert.deepEqual(parseAppUpdateYml('publisherName:\r\n  - \'A B\'\r\n  - C\r\nrepo: R\r\n')?.publisherName, ['A B', 'C']);
  assert.equal(parseAppUpdateYml(''), undefined);
});

test('versions: semver precedence including previews', () => {
  const v = (s: string) => parseVersion(s)!;
  const order = ['0.2.1', '0.3.0-preview.1', '0.3.0-preview.2', '0.3.0-preview.10', '0.3.0-rc.1', '0.3.0', '0.3.1', '1.0.0'];
  for (let i = 1; i < order.length; i++) assert.ok(compareVersions(v(order[i - 1]), v(order[i])) < 0, `${order[i - 1]} < ${order[i]}`);
  assert.equal(compareVersions(v('v1.2.3+build'), v('1.2.3')), 0);
  assert.equal(parseVersion('1.2'), undefined);
  assert.equal(parseVersion(42), undefined);
});

test('newestRelease: previews count, drafts, junk and older versions do not', () => {
  const releases = [
    { tag_name: 'v0.4.0', draft: true },
    { tag_name: 'v0.3.1-preview.1', prerelease: true },
    { tag_name: 'v0.3.0' },
    { tag_name: 'nightly' },
    null,
    { tag_name: 'v0.2.9' },
  ];
  assert.equal(newestRelease('0.3.0', releases), '0.3.1-preview.1');
  assert.equal(newestRelease('0.3.1', releases), undefined);
  assert.equal(newestRelease('0.3.0', { message: 'rate limited' }), undefined);
});

test('describeError keeps messages short and generic', () => {
  assert.match(describeError(Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' })), /reach GitHub/);
  assert.match(describeError(new Error('New version 0.4.0 is not signed by the application owner: publisherNames: X')), /signature/);
  assert.match(describeError(new Error('GitHub answered 403')), /busy/);
  assert.match(describeError(new Error('weird')), /Could not check/);
});

// ---------------------------------------------------------------- controller

function harness(over: Partial<UpdateDeps> & { signed?: Partial<SignedUpdater> } = {}) {
  const emitted: UpdateStatus[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const calls = { fetch: 0, open: 0, install: 0, create: 0, cancel: 0, check: 0 };
  let busy = false;
  let finishDownload!: (error?: Error) => void;
  let progress!: (p: number) => void;
  const signed: SignedUpdater = {
    check: async () => {
      calls.check++;
      return '0.4.0';
    },
    download: (onProgress) => {
      progress = onProgress;
      const done = new Promise<void>((resolve, reject) => {
        finishDownload = (error) => (error ? reject(error) : resolve());
      });
      return {
        done,
        cancel: () => {
          calls.cancel++;
          finishDownload(new CancelledError('cancelled'));
        },
      };
    },
    install: () => {
      calls.install++;
    },
    ...over.signed,
  };
  const deps: UpdateDeps = {
    mode: { kind: 'signed' },
    currentVersion: '0.3.0',
    busy: () => busy,
    emit: (s) => emitted.push(s),
    createSigned: async () => {
      calls.create++;
      return signed;
    },
    setTimer: (fn, ms) => {
      const entry = {
        fn: () => {
          entry.ms = -1; // fired
          fn();
        },
        ms,
      };
      return timers.push(entry);
    },
    clearTimer: (h) => {
      timers[(h as number) - 1] = { fn: () => assert.fail('cleared timer fired'), ms: -1 };
    },
    ...over,
  };
  const controller = new UpdateController(deps);
  return {
    controller,
    emitted,
    timers,
    calls,
    setBusy: (b: boolean) => {
      busy = b;
      controller.busyChanged();
    },
    finishDownload: (e?: Error) => finishDownload(e),
    progress: (p: number) => progress(p),
    live: () => timers.filter((t) => t.ms >= 0),
  };
}

const tick = () => new Promise((r) => setImmediate(r));

test('disabled mode: no timers, no network, apply does nothing', async () => {
  const h = harness({ mode: { kind: 'disabled', reason: 'Updates are off in development builds.' } });
  h.controller.start();
  assert.equal(h.timers.length, 0);
  assert.deepEqual(await h.controller.check(), { phase: 'disabled', message: 'Updates are off in development builds.' });
  await h.controller.apply();
  assert.deepEqual(h.calls, { fetch: 0, open: 0, install: 0, create: 0, cancel: 0, check: 0 });
});

test('preview uses the authenticated in-app path and installs once', async () => {
  const h = harness({mode:{kind:'preview'}});
  const checking = h.controller.check();
  await tick();
  assert.equal(h.controller.status().phase,'downloading');
  h.finishDownload();
  assert.equal((await checking).phase,'ready');
  await Promise.all([h.controller.apply(),h.controller.apply()]);
  assert.equal(h.calls.install,1);
  assert.equal(h.controller.installing,true);
});

test('signed mode: check → download with progress → ready → explicit restart', async () => {
  const h = harness();
  const pending = h.controller.check();
  await tick();
  assert.equal(h.controller.status().phase, 'downloading');
  h.progress(41.7);
  h.progress(41.9); // same integer: no duplicate event
  assert.equal(h.controller.status().progress, 41);
  assert.equal(h.emitted.filter((s) => s.progress === 41).length, 1);
  h.finishDownload();
  const ready = await pending;
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.version, '0.4.0');
  assert.equal(h.calls.install, 0, 'nothing installs by itself');
  // A second check while ready does nothing.
  await h.controller.check();
  assert.equal(h.calls.check, 1);
  await h.controller.apply();
  assert.equal(h.calls.install, 1);
});

test('signed mode: a session starting cancels the download; nothing runs while busy', async () => {
  const h = harness();
  const pending = h.controller.check();
  await tick();
  h.setBusy(true);
  assert.equal(h.calls.cancel, 1);
  await pending;
  const busy = h.controller.status();
  assert.equal(busy.phase, 'disabled');
  assert.match(busy.message!, /session/);
  assert.equal(h.emitted.at(-1)?.phase, 'disabled');
  // Busy: check and apply refuse without network or install.
  await h.controller.check();
  await h.controller.apply();
  assert.equal(h.calls.check, 1);
  assert.equal(h.calls.open + h.calls.install, 0);
  h.setBusy(false);
  assert.equal(h.controller.status().phase, 'available');
});

test('signed mode: ready but busy never installs', async () => {
  const h = harness();
  const p = h.controller.check();
  await tick();
  h.finishDownload();
  await p;
  h.setBusy(true);
  await h.controller.apply();
  assert.equal(h.calls.install, 0);
});

test('timer: busy at check time retries later without touching the network', async () => {
  const h = harness();
  h.controller.start();
  h.setBusy(true);
  h.live()[0].fn();
  await tick();
  assert.equal(h.calls.create, 0);
  assert.equal(h.live().length, 1);
  assert.equal(h.live()[0].ms, 10 * 60 * 1000);
});

test('concurrent checks share one request; failures surface as a short error', async () => {
  let rejectCheck!: (e: Error) => void;
  const h = harness({
    signed: {
      check: () =>
        new Promise((_r, reject) => {
          rejectCheck = reject;
        }),
    },
  });
  const a = h.controller.check();
  const b = h.controller.check();
  await tick();
  assert.equal(h.calls.create, 1);
  rejectCheck(Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), {}));
  const [sa, sb] = await Promise.all([a, b]);
  assert.equal(sa.phase, 'error');
  assert.deepEqual(sa, sb);
});

test('stop clears the timer and cancels a running download', async () => {
  const h = harness();
  h.controller.start();
  const p = h.controller.check();
  await tick();
  h.controller.stop();
  assert.equal(h.live().length, 0);
  assert.equal(h.calls.cancel, 1);
  await p;
  h.controller.start();
  assert.equal(h.live().length, 0, 'no restart after stop');
});

test('failed installer handoff leaves controls available for retry', async () => {
  const h=harness({signed:{install:()=>{throw new Error('cannot start')}}});
  const check=h.controller.check();
  await tick();
  h.finishDownload();
  await check;
  assert.equal((await h.controller.apply()).phase,'error');
  assert.equal(h.controller.installing,false);
});

test('cancelling a transition leaves the verified package ready without downloading again', async () => {
  let attempts = 0;
  const h = harness({signed:{install:()=>{if (++attempts === 1) throw new CancelledError();}}});
  const check=h.controller.check();
  await tick();
  h.finishDownload();
  await check;
  assert.equal((await h.controller.apply()).phase,'ready');
  await h.controller.apply();
  assert.equal(attempts,2);
  assert.equal(h.calls.check,1);
});
