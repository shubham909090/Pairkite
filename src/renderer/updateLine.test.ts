import assert from 'node:assert/strict';
import test from 'node:test';
import { updateLine, versionLabel } from './updateLine';

test('idle offers only a check', () => {
  assert.deepEqual(updateLine({ phase: 'idle' }), { phase: 'idle', text: '', action: { kind: 'check', label: 'Check for updates' }, busy: false });
  assert.equal(updateLine(undefined).phase, 'idle');
  assert.equal(updateLine({ phase: 'bogus' as never }).action?.label, 'Check for updates');
});

test('checking and downloading are busy with no action', () => {
  const checking = updateLine({ phase: 'checking' });
  assert.equal(checking.busy, true);
  assert.equal(checking.action, undefined);
  const dl = updateLine({ phase: 'downloading', version: '0.3.0', progress: 41.6 });
  assert.deepEqual(dl, { phase: 'downloading', text: 'Downloading v0.3.0 42%', progress: 42, busy: true });
  assert.equal(updateLine({ phase: 'downloading', progress: 140 }).progress, 100);
  assert.equal(updateLine({ phase: 'downloading', progress: Number.NaN }).progress, 0);
});

test('available and ready name the exact version in the action', () => {
  assert.deepEqual(updateLine({ phase: 'available', version: '0.3.0' }).action, { kind: 'apply', label: 'Download v0.3.0' });
  assert.deepEqual(updateLine({ phase: 'ready', version: 'v0.3.0' }).action, { kind: 'apply', label: 'Restart to update v0.3.0' });
  assert.equal(updateLine({ phase: 'ready' }).action?.label, 'Restart to update');
});

test('current, error and disabled', () => {
  assert.deepEqual(updateLine({ phase: 'current' }).action, { kind: 'check', label: 'Check again' });
  const err = updateLine({ phase: 'error', message: 'Offline\nnow' });
  assert.equal(err.text, 'Offline now');
  assert.equal(err.action?.kind, 'check');
  assert.equal(updateLine({ phase: 'error' }).text, 'Couldn’t check for updates');
  const off = updateLine({ phase: 'disabled' });
  assert.equal(off.action, undefined);
  assert.equal(off.text, 'Updates are off');
});

test('version labels reject junk', () => {
  assert.equal(versionLabel('1.2.3-beta.1'), 'v1.2.3-beta.1');
  assert.equal(versionLabel('<b>1</b>'), '');
  assert.equal(versionLabel(7), '');
});
