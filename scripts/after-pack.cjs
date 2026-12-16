// electron-builder afterPack hook (runs before fuses are flipped and before signing).
//  - all platforms: no AGENT_DESKTOP_BINARY_PATH / _MACOS_HELPER_PATH override is set,
//    package-lock.json and node_modules hold exactly the agent-desktop tarball the pinned
//    manifest (scripts/agent-desktop-checksums.json) was computed from, and
//    <resources>/agent-desktop holds exactly this target's executables, each matching both
//    its sha256 sidecar and its pinned upstream sha256 (else the build fails).
//  - Windows: electron-builder's own copy-time signing is disabled for these executables
//    (win.signExts) so that, when a certificate is configured, they are signed here after
//    verification and their sidecars resealed to the signed bytes. Unsigned builds leave
//    the upstream bytes and sidecars untouched.
// macOS signing of the same files happens in scripts/mac-sign.cjs.
'use strict';

const path = require('node:path');
const { Arch } = require('builder-util');
const {
  assertExactContents,
  assertLockedPackage,
  assertNoBinaryOverride,
  loadManifest,
  nativeNames,
  resealSidecar,
  verifySidecar,
} = require('./native-resources.cjs');

async function afterPack(context) {
  const { packager, appOutDir, electronPlatformName: platform } = context;
  const arch = Arch[context.arch];
  const dir = path.join(packager.getResourcesDir(appOutDir), 'agent-desktop');
  const names = nativeNames(platform, arch);
  assertNoBinaryOverride(process.env);
  const manifest = loadManifest();
  assertLockedPackage(packager.projectDir || path.resolve(__dirname, '..'), manifest);
  assertExactContents(dir, names);
  const hashes = new Map(names.map((name) => [name, verifySidecar(path.join(dir, name), manifest)]));
  console.log(`  • agent-desktop executables verified (sidecar + pinned sha256)  platform=${platform} arch=${arch} files=${names.join(',')}`);

  if (platform !== 'win32') return;
  const options = packager.platformSpecificBuildOptions || {};
  if (options.signExecutable === false || options.signAndEditExecutable === false) return;
  if (typeof packager._sign !== 'function') {
    throw new Error('electron-builder changed its Windows signing API; update scripts/after-pack.cjs.');
  }
  for (const name of names) {
    const file = path.join(dir, name);
    const signed = await packager._sign(file); // false when no certificate is configured
    if (signed && resealSidecar(file, hashes.get(name))) {
      console.log(`  • signed ${name} and resealed its sha256 sidecar`);
    }
  }
}

module.exports = afterPack;
module.exports.default = afterPack;
