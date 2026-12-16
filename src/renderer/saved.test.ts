import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceTag, grantLabels, savedRows, sessionNote, whenText } from './saved';

const now = new Date(2026, 11, 16, 12).getTime();
const DAY = 86_400_000;

test('rows sort by last use and tag identical names with a stable id', () => {
  const rows = savedRows(
    [
      { id: 'a1b2c3d4e5', role: 'host', name: 'Helper', lastUsed: now - 3 * DAY },
      { id: 'ffff0000', role: 'helper', name: 'Mom', lastUsed: now - 1000 },
      { id: '9e8d7c6b5a', role: 'host', name: ' helper ', lastUsed: now - 60_000 },
    ],
    now,
  );
  assert.deepEqual(rows.map((r) => [r.id, r.tag]), [['ffff0000', undefined], ['9e8d7c6b5a', '9E8D'], ['a1b2c3d4e5', 'A1B2']]);
  assert.equal(rows[0].action, 'Help');
  assert.equal(rows[0].meta, 'You helped · Today');
  assert.equal(rows[1].action, 'Get help');
  assert.equal(rows[1].name, 'helper');
  assert.equal(rows[2].actionLabel, 'Get help from Helper (A1B2)');
});

test('tags do not move when recency changes', () => {
  const devices = [
    { id: 'aaaa1111', role: 'host' as const, name: '', lastUsed: now - DAY },
    { id: 'bbbb2222', role: 'host' as const, name: 'Helper', lastUsed: now - 2 * DAY },
  ];
  const before = new Map(savedRows(devices, now).map((r) => [r.id, r.tag]));
  devices[1].lastUsed = now - 1000;
  const after = savedRows(devices, now);
  assert.equal(after[0].id, 'bbbb2222');
  for (const r of after) assert.equal(r.tag, before.get(r.id));
  assert.deepEqual(after.map((r) => r.name), ['Helper', 'Helper']);
});

test('tags grow only as far as needed to differ', () => {
  const rows = savedRows(
    [
      { id: 'abcd1234', role: 'helper', name: 'Mac', lastUsed: 2 },
      { id: 'abcd9999', role: 'helper', name: 'Mac', lastUsed: 1 },
    ],
    now,
  );
  assert.deepEqual(rows.map((r) => r.tag), ['ABCD1', 'ABCD9']);
  assert.equal(deviceTag('ab-cd-ef'), 'ABCD');
  assert.equal(deviceTag('--'), undefined);
});

test('default names differ by role, so they never share a tag group', () => {
  const rows = savedRows(
    [
      { id: 'a', role: 'host', name: '', lastUsed: 2 },
      { id: 'b', role: 'helper', name: '', lastUsed: 1 },
    ],
    now,
  );
  assert.deepEqual(rows.map((r) => [r.name, r.tag]), [['Helper', undefined], ['Remote computer', undefined]]);
});

test('relative times', () => {
  assert.equal(whenText(now - DAY, now), 'Yesterday');
  assert.equal(whenText(now - 3 * DAY, now), '3 days ago');
  assert.equal(whenText(0, now), 'Not used yet');
});

test('grant labels name session commands', () => {
  assert.deepEqual(grantLabels({ view: true, interact: false, terminal: true, terminalSession: true }), ['View windows', 'Commands this session']);
  assert.deepEqual(grantLabels({ view: true, interact: false, terminal: true }), ['View windows', 'Commands with approval']);
  assert.deepEqual(grantLabels({ view: true, interact: false, terminal: false }), ['View only']);
});

test('session note names the scope or per-command approval', () => {
  assert.match(sessionNote(true), /until the session ends/);
  assert.match(sessionNote(false), /approve each command/);
});
