// The paired rehearsal needs two different app processes. The native app has
// a single uniquely named window and emits a receipt for every real click.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export async function launchCompanion(root, nonce, env, children, withTimeout) {
  const fixture = fileURLToPath(new URL('./fixture/', import.meta.url));
  const windows = process.platform === 'win32';
  const bin = windows ? 'pwsh.exe' : join(root, 'PairkiteCompanion');
  if (!windows) {
    await promisify(execFile)('swiftc', [join(fixture, 'companion.swift'), '-o', bin], { timeout: 45_000 });
  }
  const args = windows ? ['-NoLogo', '-NoProfile', '-STA', '-File', join(fixture, 'companion.ps1'), nonce] : [nonce];
  const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  children.add(child);
  child.once('exit', () => children.delete(child));
  const receipts = [];
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => receipts.push(line));
  await withTimeout(new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error('Companion exited: ' + code)));
    lines.once('line', line => line === 'ready' ? resolve() : reject(new Error('Unexpected companion output')));
  }), 15_000, 'waiting for native companion');
  return {
    pid: child.pid, title: 'Pairkite Companion ' + nonce,
    assertClickedOnce() { assert.deepEqual(receipts, ['ready', 'applied 1']); },
    close() { lines.close(); child.kill(); },
  };
}
