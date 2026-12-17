// Emits only the bytes to sign. The release key stays outside the packager.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [root, target, version] = process.argv.slice(2);
const exe = new Map([
  ['darwin-arm64', 'Zoop Lab.app/Contents/MacOS/zoop'],
  ['win32-x64', 'zoop.exe'],
]).get(target);
if (!exe || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version) || !lstatSync(root).isDirectory()) {
  throw Error('Usage: release-inventory.mjs TREE darwin-arm64|win32-x64 X.Y.Z');
}
const files = Object.create(null);
let entries = 0,
  bytes = 0;
function scan(dir) {
  for (const name of readdirSync(join(root, dir)).sort()) {
    const relative = dir + name;
    const path = join(root, relative);
    const meta = lstatSync(path);
    if (++entries > 1023 || relative === 'zoop-release.json' || /[\\:\x00-\x1f]/.test(name)) {
      throw Error('Invalid package tree');
    }
    if (meta.isDirectory()) {
      scan(relative + '/');
      continue;
    }
    if (!meta.isFile() || meta.size > 300_000_000 || (bytes += meta.size) > 600_000_000) {
      throw Error('Unexpected file type or size');
    }
    files[relative] = {
      size: meta.size,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    };
  }
}
scan('');
const payload = JSON.stringify({ schema: 1, product: 'com.pairkite.zoop.lab', target, version, files });
if (!files[exe] || Object.keys(files).length > 512 || Buffer.byteLength(JSON.stringify(payload)) > 130800) {
  throw Error('Missing executable or inventory too large');
}
process.stdout.write(payload);
