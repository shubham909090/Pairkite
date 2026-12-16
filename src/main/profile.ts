// Profile continuity across the WindowHarbor → Pairkite rename.
//
// Electron names the user-data folder after productName, so after the rename an upgraded
// install would otherwise start with an empty profile under "Pairkite" and lose what the old
// "WindowHarbor" folder holds: network.json, the agent endpoint, the single-instance lock and
// Chromium storage. The rule, applied before anything reads userData:
//   - an explicit --user-data-dir always wins (tests and QA isolate profiles that way);
//   - a Pairkite folder already in use (Chromium wrote its "Local State" there) is used as is;
//   - otherwise an existing legacy WindowHarbor folder keeps being used, in place;
//   - otherwise (a fresh install) the default Pairkite folder is used.
// Nothing is copied, moved or deleted, so an older WindowHarbor build still installed next to
// Pairkite (macOS keeps both apps) shares the same profile and lock instead of splitting them.
// The window and the --cli/--mcp entry evaluate the same rule, so they always agree on the
// folder that holds the agent endpoint.

import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';

/** Folder name used by every WindowHarbor release before the rename. Do not change. */
export const LEGACY_PROFILE_NAME = 'WindowHarbor';

export interface ProfileFacts {
  platform: NodeJS.Platform;
  /** app.getPath('appData'). */
  appData: string;
  /** app.getPath('userData') before any change: the default Pairkite folder, or --user-data-dir. */
  userData: string;
  /** True when --user-data-dir was given. */
  explicit: boolean;
  isDirectory(dir: string): boolean;
  isFile(file: string): boolean;
}

/** The legacy folder to use instead of the default, or undefined to keep userData as it is. */
export function legacyProfileDir(facts: ProfileFacts): string | undefined {
  if (facts.explicit) return undefined;
  const p = facts.platform === 'win32' ? path.win32 : path.posix;
  const legacy = p.join(facts.appData, LEGACY_PROFILE_NAME);
  const same = facts.platform === 'win32' || facts.platform === 'darwin' ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : (a: string, b: string) => a === b;
  if (same(p.resolve(facts.userData), p.resolve(legacy))) return undefined;
  // An empty folder created early is not "in use"; Chromium writes Local State on every run.
  if (facts.isFile(p.join(facts.userData, 'Local State'))) return undefined;
  return facts.isDirectory(legacy) ? legacy : undefined;
}

function isRealDirectory(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

interface ProfileApp {
  getPath(name: 'appData' | 'userData'): string;
  setPath(name: 'userData', value: string): void;
  commandLine: { hasSwitch(name: string): boolean };
}

/**
 * Call once at module load, before ready and before anything reads userData.
 * Returns the legacy folder when it was selected.
 */
export function keepLegacyProfile(
  app: ProfileApp,
  fs: Pick<ProfileFacts, 'isDirectory' | 'isFile'> = { isDirectory: isRealDirectory, isFile },
): string | undefined {
  // An explicitly isolated process must never need the user's roaming profile.
  if (app.commandLine.hasSwitch('user-data-dir')) return undefined;
  const legacy = legacyProfileDir({
    platform: process.platform,
    appData: app.getPath('appData'),
    userData: app.getPath('userData'),
    explicit: false,
    ...fs,
  });
  if (legacy) app.setPath('userData', legacy);
  return legacy;
}
