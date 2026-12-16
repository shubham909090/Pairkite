// Packaging-time checks for the bundled agent-desktop executables.
//   node --test qa/packaged/native-resources.test.cjs
'use strict';

const assert = require('node:assert/strict');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { Arch } = require('builder-util');

const REPO = path.resolve(__dirname, '..', '..');
const native = require(path.join(REPO, 'scripts', 'native-resources.cjs'));
const afterPack = require(path.join(REPO, 'scripts', 'after-pack.cjs'));
const NPM_BIN = path.join(REPO, 'node_modules', 'agent-desktop', 'bin');
const manifest = native.loadManifest();

const scratch = mkdtempSync(path.join(tmpdir(), 'harbor-native-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const freshDir = () => {
  const dir = path.join(scratch, String(counter++));
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A fake unpacked app whose resources/agent-desktop holds copies of the npm files. */
function fakeApp(names) {
  const appOutDir = freshDir();
  const dir = path.join(appOutDir, 'resources', 'agent-desktop');
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    copyFileSync(path.join(NPM_BIN, name), path.join(dir, name));
    copyFileSync(path.join(NPM_BIN, `${name}.sha256`), path.join(dir, `${name}.sha256`));
  }
  return { appOutDir, dir };
}

function context(appOutDir, platform, arch, projectDir = REPO) {
  return {
    appOutDir,
    electronPlatformName: platform,
    arch: Arch[arch],
    packager: {
      projectDir,
      getResourcesDir: (out) => path.join(out, 'resources'),
      // Unsigned Windows build: after-pack returns before signing.
      platformSpecificBuildOptions: { signExecutable: false },
    },
  };
}

/** Replace a binary and its sidecar with consistent attacker bytes. */
function replaceWithMatchingSidecar(file) {
  writeFileSync(file, Buffer.from('not the upstream agent-desktop binary'));
  writeFileSync(`${file}.sha256`, `${native.sha256(file)}\n`);
}

const TARGETS = [
  ['darwin', 'arm64'],
  ['darwin', 'x64'],
  ['win32', 'arm64'],
  ['win32', 'x64'],
];

test('manifest pins every packaged executable for mac and win, arm64 and x64', () => {
  const pinned = Object.keys(manifest.sha256).sort();
  const wanted = TARGETS.flatMap(([p, a]) => native.nativeNames(p, a)).sort();
  assert.deepEqual(pinned, wanted);
});

test('manifest matches package.json and the package-lock tarball integrity', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['agent-desktop'], manifest.version);
  native.assertLockedPackage(REPO, manifest);
});

test('installed npm binaries are the pinned bytes and match their sidecars', () => {
  for (const name of Object.keys(manifest.sha256)) {
    assert.equal(native.verifySidecar(path.join(NPM_BIN, name), manifest), manifest.sha256[name], name);
  }
});

for (const [platform, arch] of TARGETS) {
  test(`afterPack accepts the genuine ${platform}-${arch} executables`, async () => {
    const names = native.nativeNames(platform, arch);
    const { appOutDir } = fakeApp(names);
    await afterPack(context(appOutDir, platform, arch));
  });

  test(`afterPack rejects a replaced ${platform}-${arch} binary with a matching replaced sidecar`, async () => {
    const names = native.nativeNames(platform, arch);
    const { appOutDir, dir } = fakeApp(names);
    const victim = path.join(dir, names[0]);
    replaceWithMatchingSidecar(victim);
    // The sidecar alone is satisfied ...
    assert.equal(readFileSync(`${victim}.sha256`, 'utf8').trim(), native.sha256(victim));
    // ... but the pinned manifest is not.
    await assert.rejects(afterPack(context(appOutDir, platform, arch)), /not the pinned agent-desktop/);
  });
}

test('afterPack rejects a replaced macOS helper with a matching replaced sidecar', async () => {
  const names = native.nativeNames('darwin', 'arm64');
  const { appOutDir, dir } = fakeApp(names);
  replaceWithMatchingSidecar(path.join(dir, 'agent-desktop-macos-helper-darwin-arm64'));
  await assert.rejects(afterPack(context(appOutDir, 'darwin', 'arm64')), /macos-helper-darwin-arm64 is not the pinned/);
});

test('verifySidecar (used by mac-sign before signing) rejects a replaced binary with matching sidecar', () => {
  const dir = freshDir();
  const file = path.join(dir, 'agent-desktop-darwin-x64');
  replaceWithMatchingSidecar(file);
  assert.throws(() => native.verifySidecar(file, manifest), /not the pinned agent-desktop/);
});

test('afterPack fails when AGENT_DESKTOP_BINARY_PATH or the helper override is set', async () => {
  const names = native.nativeNames('darwin', 'arm64');
  const { appOutDir } = fakeApp(names);
  for (const key of ['AGENT_DESKTOP_BINARY_PATH', 'AGENT_DESKTOP_MACOS_HELPER_PATH']) {
    const before = process.env[key];
    process.env[key] = '/tmp/evil-agent-desktop';
    try {
      await assert.rejects(afterPack(context(appOutDir, 'darwin', 'arm64')), new RegExp(`${key} is set`));
    } finally {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  }
  assert.doesNotThrow(() => native.assertNoBinaryOverride({ AGENT_DESKTOP_BINARY_PATH: '' }));
});

test('afterPack fails when package-lock pins a different agent-desktop tarball', async () => {
  const projectDir = freshDir();
  const lock = JSON.parse(readFileSync(path.join(REPO, 'package-lock.json'), 'utf8'));
  lock.packages['node_modules/agent-desktop'].integrity = 'sha512-AAAA';
  writeFileSync(path.join(projectDir, 'package-lock.json'), JSON.stringify(lock));
  mkdirSync(path.join(projectDir, 'node_modules', 'agent-desktop'), { recursive: true });
  copyFileSync(path.join(NPM_BIN, '..', 'package.json'), path.join(projectDir, 'node_modules', 'agent-desktop', 'package.json'));
  const { appOutDir } = fakeApp(native.nativeNames('win32', 'x64'));
  await assert.rejects(afterPack(context(appOutDir, 'win32', 'x64', projectDir)), /package-lock\.json pins agent-desktop/);
});

test('signed bytes are allowed after verification: the sidecar is resealed, the runtime check passes', () => {
  const dir = freshDir();
  const name = 'agent-desktop-win32-arm64.exe';
  const file = path.join(dir, name);
  copyFileSync(path.join(NPM_BIN, name), file);
  copyFileSync(path.join(NPM_BIN, `${name}.sha256`), `${file}.sha256`);
  const verified = native.verifySidecar(file, manifest);
  appendFileSync(file, Buffer.from('fake-signature')); // stands in for codesign/signtool
  assert.equal(native.resealSidecar(file, verified), true);
  // Runtime (src/main/nativeBinary.ts) compares the file with its sidecar only.
  assert.equal(readFileSync(`${file}.sha256`, 'utf8').trim().split(/\s+/)[0], native.sha256(file));
  // The pinned check is a pre-signing gate and intentionally rejects signed bytes.
  assert.throws(() => native.verifyPinned(file, manifest), /not the pinned/);
});
