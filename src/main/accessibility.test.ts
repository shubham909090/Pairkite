import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCESSIBILITY_SETTINGS_URL, type AccessibilityDeps, createAccessibility } from './accessibility';

function fake(overrides: Partial<AccessibilityDeps> & { trusted?: boolean } = {}) {
  const calls = { prompts: 0, silent: 0, opened: [] as string[], relaunched: 0 };
  let trusted = overrides.trusted ?? false;
  const deps: AccessibilityDeps = {
    platform: 'darwin',
    isTrusted: (prompt) => {
      if (prompt) calls.prompts++;
      else calls.silent++;
      return trusted;
    },
    openUrl: (url) => void calls.opened.push(url),
    busy: () => false,
    relaunch: () => void calls.relaunched++,
    ...overrides,
  };
  return { ax: createAccessibility(deps), calls, grant: (value: boolean) => (trusted = value) };
}

test('status never prompts and follows grants and revocations', () => {
  const { ax, calls, grant } = fake();
  assert.equal(ax.status(), false);
  grant(true);
  assert.equal(ax.status(), true);
  grant(false);
  assert.equal(ax.status(), false);
  assert.equal(calls.prompts, 0);
  assert.deepEqual(calls.opened, []);
});

test('open lists the app once per launch and only ever opens the fixed pane', async () => {
  const { ax, calls } = fake();
  assert.equal(await ax.open(), false);
  assert.equal(await ax.open(), false);
  assert.equal(calls.prompts, 1);
  assert.deepEqual(calls.opened, [ACCESSIBILITY_SETTINGS_URL, ACCESSIBILITY_SETTINGS_URL]);
  assert.match(ACCESSIBILITY_SETTINGS_URL, /^x-apple\.systempreferences:com\.apple\.preference\.security\?Privacy_Accessibility$/);
});

test('open does nothing when already trusted or not on macOS', async () => {
  const on = fake({ trusted: true });
  assert.equal(await on.ax.open(), true);
  assert.equal(on.calls.prompts, 0);
  assert.deepEqual(on.calls.opened, []);
  const win = fake({ platform: 'win32' });
  assert.equal(win.ax.status(), true);
  assert.equal(await win.ax.open(), true);
  assert.equal(win.calls.prompts + win.calls.silent, 0);
  assert.equal(win.ax.relaunch(), false);
});

test('relaunch is refused while a session or invite is in progress', () => {
  const busy = fake({ busy: () => true });
  assert.equal(busy.ax.relaunch(), false);
  assert.equal(busy.calls.relaunched, 0);
  const idle = fake();
  assert.equal(idle.ax.relaunch(), true);
  assert.equal(idle.calls.relaunched, 1);
});
