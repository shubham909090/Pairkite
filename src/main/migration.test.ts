import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Dialog, SafeStorage } from 'electron';
import { migrateForOwner } from './migration';

test('migration needs owner approval, unlocked storage and a new destination', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'zoop-export-'));
  try {
    const file = join(tmp, 'devices.bin');
    const out = join(tmp, 'test.enc');
    writeFileSync(file, 'original');
    let approved = false,
      unlocked = false,
      reads = 0,
      codes = 0;
    const storage = {
      isEncryptionAvailable: () => unlocked,
      decryptString: () => {
        reads++;
        return '[{"secret":"sensitive-test-value"}]';
      },
    } as unknown as SafeStorage;
    const dialog = {
      showMessageBox: async ({ detail }: { detail: string }) => {
        if (/\n\n[0-9a-f]{64}$/.test(detail)) codes++;
        return { response: Number(approved) };
      },
      showSaveDialog: async () => ({ filePath: out, canceled: false }),
    } as unknown as Dialog;
    const run = () => migrateForOwner(file, storage, dialog, async () => ({ sounds: false, remember: true }));
    await run();
    approved = true;
    await assert.rejects(run(), /Locked/);
    assert.equal(reads, 0);
    unlocked = true;
    await run();
    const encrypted = readFileSync(out);
    assert.equal(encrypted.includes('sensitive-test-value'), false);
    await assert.rejects(run(), /EEXIST/);
    assert.deepEqual(readFileSync(out), encrypted);
    assert.equal(codes, 1);
    assert.equal(readFileSync(file, 'utf8'), 'original');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the owner can defer the switch, cancel export or choose a fresh profile without unlocking devices', async () => {
  let response = 0;
  const dialog = {
    showMessageBox: async () => ({response}),
    showSaveDialog: async () => ({canceled:true}),
  } as unknown as Dialog;
  const run=()=>migrateForOwner('',{} as SafeStorage,dialog,async()=>assert.fail('Unexpected read'),true);
  assert.equal(await run(),false);
  response=1;
  assert.equal(await run(),false);
  response=2;
  assert.equal(await run(),true);
});
