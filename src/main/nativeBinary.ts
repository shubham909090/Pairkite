// Finds the agent-desktop native executable that ships inside the app.
//
// Packaged builds copy exactly one platform's executable (plus the macOS helper)
// from node_modules/agent-desktop/bin into <resources>/agent-desktop via
// electron-builder extraResources. Development runs use node_modules directly.
// Every executable is checked against the sha256 sidecar the npm package ships.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface NativeBinary {
  binary: string;
  /** Extra environment the binary needs (the macOS helper location). */
  env: Record<string, string>;
}

export interface LocateOptions {
  platform: NodeJS.Platform;
  arch: string;
  /** Directory holding the executables: <resources>/agent-desktop or node_modules/agent-desktop/bin. */
  binDir: string;
  verify?: boolean;
}

const SUPPORTED = new Set(['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64', 'linux-arm64', 'linux-x64']);

export function binaryNames(platform: string, arch: string): { binary: string; helper?: string } {
  const key = `${platform}-${arch}`;
  if (!SUPPORTED.has(key)) throw new Error(`WindowHarbor does not support ${key} yet.`);
  if (platform === 'win32') return { binary: `agent-desktop-${key}.exe` };
  if (platform === 'darwin') return { binary: `agent-desktop-${key}`, helper: `agent-desktop-macos-helper-${key}` };
  return { binary: `agent-desktop-${key}` };
}

function verifySidecar(file: string): void {
  const sidecar = `${file}.sha256`;
  if (!existsSync(sidecar)) throw new Error(`Missing checksum for ${path.basename(file)}`);
  const expected = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (expected !== actual) throw new Error(`${path.basename(file)} failed its checksum; reinstall WindowHarbor.`);
}

export function locateNativeBinary(options: LocateOptions): NativeBinary {
  const names = binaryNames(options.platform, options.arch);
  const binary = path.join(options.binDir, names.binary);
  if (!existsSync(binary)) throw new Error(`The desktop helper is missing at ${binary}; reinstall WindowHarbor.`);
  const env: Record<string, string> = {};
  const files = [binary];
  if (names.helper) {
    const helper = path.join(options.binDir, names.helper);
    if (!existsSync(helper)) throw new Error(`The macOS helper is missing at ${helper}; reinstall WindowHarbor.`);
    env.AGENT_DESKTOP_MACOS_HELPER_PATH = helper;
    files.push(helper);
  }
  if (options.verify !== false) files.forEach(verifySidecar);
  return { binary, env };
}

/** Directory of the bundled executables for this run of the app. */
export function nativeBinDir(packaged: boolean, resourcesPath: string, appPath: string): string {
  return packaged
    ? path.join(resourcesPath, 'agent-desktop')
    : path.join(appPath, 'node_modules', 'agent-desktop', 'bin');
}
