import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { binaryNames, locateNativeBinary } from './nativeBinary';

const npmBin = path.resolve('node_modules/agent-desktop/bin');

test('the installed agent-desktop executable for this machine verifies', () => {
  const found = locateNativeBinary({ platform: process.platform, arch: process.arch, binDir: npmBin });
  assert.ok(path.isAbsolute(found.binary));
  if (process.platform === 'darwin') assert.ok(found.env.AGENT_DESKTOP_MACOS_HELPER_PATH);
});

test('names per platform', () => {
  assert.deepEqual(binaryNames('win32', 'x64'), { binary: 'agent-desktop-win32-x64.exe' });
  assert.equal(binaryNames('darwin', 'arm64').helper, 'agent-desktop-macos-helper-darwin-arm64');
  assert.throws(() => binaryNames('freebsd', 'x64'));
});

test('a tampered executable is refused', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'td-bin-'));
  try {
    const names = binaryNames('win32', 'x64');
    copyFileSync(path.join(npmBin, `${names.binary}.sha256`), path.join(dir, `${names.binary}.sha256`));
    writeFileSync(path.join(dir, names.binary), 'not the real thing');
    assert.throws(() => locateNativeBinary({ platform: 'win32', arch: 'x64', binDir: dir }), /checksum/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
