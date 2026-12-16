// electron-builder mac.sign hook. Only called when a signing identity was found; local
// builds without one are left unsigned (electron-builder never calls this).
//
// @electron/osx-sign would re-sign every Mach-O in the bundle, including the
// agent-desktop executables, changing their bytes after their sha256 sidecars were sealed
// into the bundle. So, before the app is signed:
//   1. verify each executable against the sidecar from the npm package (fail on mismatch),
//   2. sign it ourselves (hardened runtime, secure timestamp, no entitlements),
//   3. reseal its sidecar to the signed bytes,
// then let osx-sign sign everything else, ignoring those files, so the app signature
// covers the final executables and sidecars.
'use strict';

const { execFileSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const { sign } = require('app-builder-lib/out/codeSign/macCodeSign');
const { resealSidecar, verifySidecar } = require('./native-resources.cjs');

async function macSign(opts, packager) {
  if (!opts.identity) return; // defensive: nothing to sign with
  const dir = path.join(opts.app, 'Contents', 'Resources', 'agent-desktop');
  const files = readdirSync(dir)
    .filter((name) => name.startsWith('agent-desktop-') && !name.endsWith('.sha256'))
    .map((name) => path.join(dir, name));
  if (files.length === 0) throw new Error(`No agent-desktop executables found in ${dir}`);

  const hashes = new Map(files.map((file) => [file, verifySidecar(file)]));
  for (const file of files) {
    const args = ['--force', '--sign', opts.identity, '--options', 'runtime'];
    args.push(opts.identity === '-' ? '--timestamp=none' : '--timestamp');
    if (opts.keychain) args.push('--keychain', opts.keychain);
    execFileSync('/usr/bin/codesign', [...args, file], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', file], { stdio: 'inherit' });
    resealSidecar(file, hashes.get(file));
    console.log(`  • signed ${path.basename(file)} and resealed its sha256 sidecar`);
  }

  const native = new Set(files.map((file) => path.resolve(file)));
  const isNative = (file) => native.has(path.resolve(file));
  // One function, not an array: @electron/osx-sign 1.3.x drops array-valued `ignore`.
  const matchers = opts.ignore == null ? [] : Array.isArray(opts.ignore) ? opts.ignore : [opts.ignore];
  const ignore = (file) =>
    isNative(file) || matchers.some((m) => (typeof m === 'function' ? m(file) : new RegExp(m).test(file)));
  await sign({ ...opts, ignore });
}

module.exports = macSign;
module.exports.default = macSign;
