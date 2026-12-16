import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DeviceStore, MAX_DEVICES, type SecureCodec } from './deviceStore';

const SECRET = 'ab'.repeat(32);

// A reversible stand-in for safeStorage that never leaves plaintext on disk.
function codec(available = true): SecureCodec & { on: boolean } {
  return {
    on: available,
    available() {
      return this.on;
    },
    encrypt: (text) => Buffer.from(Buffer.from(text).map((b) => b ^ 0x5a)),
    decrypt: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
  };
}

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wh-devices-')), 'devices.bin');
}

test('saves encrypted, lists without secrets, reloads', () => {
  const file = tmpFile();
  let now = 1000;
  const store = new DeviceStore(file, codec(), () => now);
  const id = store.add({ role: 'host', name: 'Sam', secret: SECRET, grants: { view: true, interact: false, terminal: true, terminalSession: true } });
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.ok(!fs.readFileSync(file).toString().includes(SECRET), 'no plaintext secret on disk');
  assert.deepEqual(store.list(), [{ id, role: 'host', name: 'Sam', lastUsed: 1000 }]);
  assert.equal(JSON.stringify(store.list()).includes(SECRET), false);

  const again = new DeviceStore(file, codec(), () => now);
  assert.equal(again.get(id, 'host')?.secret, SECRET);
  assert.equal(again.get(id, 'helper'), undefined, 'role-bound');
  now = 2000;
  again.touch(id, { view: true, interact: true, terminal: false });
  assert.deepEqual(again.get(id, 'host')?.grants, { view: true, interact: true, terminal: false });
  assert.equal(again.list()[0].lastUsed, 2000);
  assert.equal(again.forget(id), true);
  assert.equal(again.forget(id), false);
  assert.deepEqual(new DeviceStore(file, codec()).list(), []);
});

test('keeps only the most recent devices', () => {
  let now = 0;
  const store = new DeviceStore(tmpFile(), codec(), () => ++now);
  const ids = Array.from({ length: MAX_DEVICES + 3 }, (_, i) => store.add({ role: 'helper', name: `H${i}`, secret: SECRET }));
  const listed = store.list();
  assert.equal(listed.length, MAX_DEVICES);
  assert.equal(listed[0].id, ids.at(-1));
  assert.equal(store.get(ids[0], 'helper'), undefined);
});

test('fails closed without secure storage and never fails reads', () => {
  const file = tmpFile();
  const off = new DeviceStore(file, codec(false));
  assert.throws(() => off.add({ role: 'host', name: 'X', secret: SECRET }));
  assert.equal(fs.existsSync(file), false);
  assert.notEqual(off.error, '');

  const c = codec();
  new DeviceStore(file, c).add({ role: 'host', name: 'X', secret: SECRET });
  c.on = false;
  const locked = new DeviceStore(file, c);
  assert.deepEqual(locked.list(), []);
  assert.notEqual(locked.error, '');
});

test('an unreadable file is reported and never overwritten', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'garbage');
  const store = new DeviceStore(file, { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: () => { throw new Error('bad'); } });
  assert.deepEqual(store.list(), []);
  assert.notEqual(store.error, '');
  assert.throws(() => store.add({ role: 'host', name: 'X', secret: SECRET }));
  assert.equal(fs.readFileSync(file, 'utf8'), 'garbage');
});

test('ignores malformed ids', () => {
  const store = new DeviceStore(tmpFile(), codec());
  assert.equal(store.get('../x', 'host'), undefined);
  assert.equal(store.forget({}), false);
});

test('Mac home leaves Keychain alone until requested and preserves locked pairings', t => {
  const file = tmpFile();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  new DeviceStore(file, codec()).add({ role: 'helper', name: 'PC', secret: SECRET });
  const original = fs.readFileSync(file);
  let attempts = 0;
  const key = codec(false);
  const restarted = new DeviceStore(file, { ...key, available: () => { attempts++; return key.on; } });
  assert.deepEqual(restarted.home(true, false), { locked: true, devices: [], warning: '' });
  assert.equal(attempts, 0);
  assert.equal(restarted.home(true, true).locked, true);
  assert.equal(restarted.home(true, false).locked, true);
  assert.equal(attempts, 1);
  key.on = true;
  assert.equal(restarted.home(true, true).devices[0]?.name, 'PC');
  assert.equal(restarted.home(true, false).locked, false);
  assert.equal(attempts, 2);
  assert.deepEqual(fs.readFileSync(file), original);
});
