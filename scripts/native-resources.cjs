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
const MANIFEST_PATH = path.join(__dirname, 'agent-desktop-checksums.json');
// agent-desktop's postinstall copies these into node_modules instead of the npm bytes.
const OVERRIDE_ENV = ['AGENT_DESKTOP_BINARY_PATH', 'AGENT_DESKTOP_MACOS_HELPER_PATH'];

function loadManifest(file = MANIFEST_PATH) {
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  if (manifest.package !== 'agent-desktop' || typeof manifest.version !== 'string') {
    throw new Error(`Malformed checksum manifest ${file}`);
  }
  if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(manifest.integrity || '')) throw new Error(`Manifest ${file} lacks a sha512 integrity`);
  for (const [name, hash] of Object.entries(manifest.sha256 || {})) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`Manifest ${file} has a malformed sha256 for ${name}`);
  }
  return manifest;
}

/** Fails packaging when an agent-desktop binary override is present in the environment. */
function assertNoBinaryOverride(env = process.env) {
  const set = OVERRIDE_ENV.filter((key) => env[key] !== undefined && env[key] !== '');
  if (set.length) {
    throw new Error(
      `${set.join(', ')} is set; packaging only ships the pinned agent-desktop binaries from the npm package. ` +
        'Unset it and reinstall node_modules (npm ci).',
    );
  }
}

/**
 * Checks package-lock.json and the installed agent-desktop package are exactly the
 * version and tarball the manifest was computed from.
 */
function assertLockedPackage(projectDir, manifest = loadManifest()) {
  const lock = JSON.parse(readFileSync(path.join(projectDir, 'package-lock.json'), 'utf8'));
  const entry = lock.packages && lock.packages['node_modules/agent-desktop'];
  if (!entry) throw new Error('agent-desktop is missing from package-lock.json');
  if (entry.version !== manifest.version || entry.integrity !== manifest.integrity) {
    throw new Error(
      `package-lock.json pins agent-desktop ${entry.version} (${entry.integrity}) but ` +
        `scripts/agent-desktop-checksums.json is for ${manifest.version} (${manifest.integrity}). ` +
        'Re-verify the binaries and update the manifest together with the lockfile.',
    );
  }
  const installed = path.join(projectDir, 'node_modules', 'agent-desktop', 'package.json');
  const version = existsSync(installed) ? JSON.parse(readFileSync(installed, 'utf8')).version : undefined;
  if (version !== manifest.version) {
    throw new Error(`Installed agent-desktop is ${version ?? 'missing'}, expected ${manifest.version}. Run npm ci.`);
  }
}

/** Throws unless the file's bytes are the pinned upstream bytes. Returns the hash. */
function verifyPinned(file, manifest = loadManifest()) {
  const name = path.basename(file);
  const expected = manifest.sha256[name];
  if (!expected) throw new Error(`${name} has no pinned sha256 in scripts/agent-desktop-checksums.json`);
  if (!existsSync(file)) throw new Error(`Missing native executable ${file}`);
  const actual = sha256(file);
  if (actual !== expected) {
    throw new Error(
      `${name} is not the pinned agent-desktop ${manifest.version} binary (expected ${expected}, got ${actual}). ` +
        'Reinstall node_modules (npm ci); never update the manifest to match an unexplained binary.',
    );
  }
  return actual;
}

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

/**
 * Throws unless the file matches its sidecar AND the pinned upstream hash. Call it on
 * unsigned bytes only (before signing). Returns the hash.
 */
function verifySidecar(file, manifest = loadManifest()) {
  if (!existsSync(file)) throw new Error(`Missing native executable ${file}`);
  const expected = readSidecar(file);
  const actual = sha256(file);
  if (expected !== actual) {
    throw new Error(
      `${path.basename(file)} does not match its sha256 sidecar (expected ${expected}, got ${actual}). ` +
        'Reinstall node_modules (npm ci); the sidecar is never rewritten to hide a mismatch.',
    );
  }
  verifyPinned(file, manifest);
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

module.exports = {
  nativeNames,
  verifySidecar,
  verifyPinned,
  resealSidecar,
  assertExactContents,
  assertNoBinaryOverride,
  assertLockedPackage,
  loadManifest,
  sha256,
  MANIFEST_PATH,
};
