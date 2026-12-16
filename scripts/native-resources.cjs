// Shared by the electron-builder hooks: which agent-desktop files a packaged app must
// contain, and the sha256 sidecar checks the app itself repeats at runtime.
//
// Rule: a sidecar is only ever rewritten after the file was proven to match the sidecar
// shipped in the npm package, and only because *we* just code-signed that file. A file
// that already mismatches fails the build; it is never "fixed" by rewriting its sidecar.
'use strict';

const { createHash } = require('node:crypto');
const { existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const SUPPORTED_ARCHES = new Set(['x64', 'arm64']);

/** Executable names (without .sha256) a packaged app ships for one platform/arch. */
function nativeNames(platform, arch) {
  if (!SUPPORTED_ARCHES.has(arch)) {
    throw new Error(`WindowHarbor packaging supports x64 and arm64 only (got ${arch}).`);
  }
  if (platform === 'darwin' || platform === 'mas') {
    return [`agent-desktop-darwin-${arch}`, `agent-desktop-macos-helper-darwin-${arch}`];
  }
  if (platform === 'win32') return [`agent-desktop-win32-${arch}.exe`];
  throw new Error(`WindowHarbor packaging does not support ${platform} yet.`);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function readSidecar(file) {
  const sidecar = `${file}.sha256`;
  if (!existsSync(sidecar)) throw new Error(`Missing checksum sidecar ${sidecar}`);
  const token = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error(`Malformed checksum sidecar ${sidecar}`);
  return token;
}

/** Throws unless the file matches its sidecar. Returns the hash. */
function verifySidecar(file) {
  if (!existsSync(file)) throw new Error(`Missing native executable ${file}`);
  const expected = readSidecar(file);
  const actual = sha256(file);
  if (expected !== actual) {
    throw new Error(
      `${path.basename(file)} does not match its sha256 sidecar (expected ${expected}, got ${actual}). ` +
        'Reinstall node_modules (npm ci); the sidecar is never rewritten to hide a mismatch.',
    );
  }
  return actual;
}

/**
 * Rewrites a sidecar after we signed the file ourselves. `verifiedHash` must be the hash
 * verifySidecar returned for the unsigned file; the sidecar must still hold that value.
 */
function resealSidecar(file, verifiedHash) {
  if (readSidecar(file) !== verifiedHash) throw new Error(`Sidecar of ${path.basename(file)} changed unexpectedly.`);
  const signedHash = sha256(file);
  if (signedHash === verifiedHash) return false;
  const sidecar = `${file}.sha256`;
  const original = readFileSync(sidecar, 'utf8');
  writeFileSync(sidecar, original.replace(verifiedHash, signedHash).replace(verifiedHash.toUpperCase(), signedHash));
  if (readSidecar(file) !== signedHash) throw new Error(`Could not update sidecar of ${path.basename(file)}.`);
  return true;
}

/** Checks the folder holds exactly the expected executables plus their sidecars. */
function assertExactContents(dir, names) {
  if (!existsSync(dir)) throw new Error(`Native resources folder is missing: ${dir}`);
  const want = names.flatMap((n) => [n, `${n}.sha256`]).sort();
  const have = readdirSync(dir).filter((n) => n !== '.DS_Store').sort();
  if (JSON.stringify(want) !== JSON.stringify(have)) {
    throw new Error(`Unexpected native resources in ${dir}.\n  expected: ${want.join(', ')}\n  found:    ${have.join(', ')}`);
  }
}

module.exports = { nativeNames, verifySidecar, resealSidecar, assertExactContents, sha256 };
