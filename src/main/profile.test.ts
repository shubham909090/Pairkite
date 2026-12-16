import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ProfileFacts, keepLegacyProfile, legacyProfileDir } from './profile';

const MAC = '/Users/me/Library/Application Support';
const facts = (dirs: string[], over: Partial<ProfileFacts> = {}, files: string[] = []): ProfileFacts => ({
  platform: 'darwin',
  appData: MAC,
  userData: `${MAC}/Pairkite`,
  explicit: false,
  isDirectory: (dir) => dirs.includes(dir),
  isFile: (file) => files.includes(file),
  ...over,
});

test('an upgraded install keeps using its WindowHarbor profile in place', () => {
  assert.equal(legacyProfileDir(facts([`${MAC}/WindowHarbor`])), `${MAC}/WindowHarbor`);
});

test('a fresh install, or one whose Pairkite profile is in use, uses the Pairkite folder', () => {
  assert.equal(legacyProfileDir(facts([])), undefined);
  const both = [`${MAC}/Pairkite`, `${MAC}/WindowHarbor`];
  assert.equal(legacyProfileDir(facts(both, {}, [`${MAC}/Pairkite/Local State`])), undefined);
  // An empty Pairkite folder created early does not hide the old profile.
  assert.equal(legacyProfileDir(facts(both)), `${MAC}/WindowHarbor`);
});

test('--user-data-dir always wins', () => {
  assert.equal(legacyProfileDir(facts([`${MAC}/WindowHarbor`], { explicit: true, userData: '/tmp/qa' })), undefined);
});

test('Windows paths, and a default that already is the legacy folder', () => {
  const appData = 'C:\\Users\\me\\AppData\\Roaming';
  const win = { platform: 'win32' as const, appData, userData: `${appData}\\Pairkite` };
  assert.equal(legacyProfileDir(facts([`${appData}\\WindowHarbor`], win)), `${appData}\\WindowHarbor`);
  assert.equal(legacyProfileDir(facts([`${appData}\\WindowHarbor`], { ...win, userData: `${appData}\\windowharbor` })), undefined);
});

test('keepLegacyProfile sets userData only when the legacy folder is selected', () => {
  const calls: string[] = [];
  const app = (explicit: boolean) => ({
    getPath: (name: 'appData' | 'userData') => (name === 'appData' ? MAC : `${MAC}/Pairkite`),
    setPath: (_name: 'userData', value: string) => void calls.push(value),
    commandLine: { hasSwitch: (name: string) => explicit && name === 'user-data-dir' },
  });
  const old = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const legacyOnly = { isDirectory: (d: string) => d === `${MAC}/WindowHarbor`, isFile: () => false };
    assert.equal(keepLegacyProfile(app(false), legacyOnly), `${MAC}/WindowHarbor`);
    assert.equal(keepLegacyProfile(app(true), legacyOnly), undefined);
    assert.equal(keepLegacyProfile(app(false), { isDirectory: () => false, isFile: () => false }), undefined);
  } finally {
    Object.defineProperty(process, 'platform', old);
  }
  assert.deepEqual(calls, [`${MAC}/WindowHarbor`]);
});

test('an isolated agent never queries the system profile paths', () => {
  const result = keepLegacyProfile({
    getPath: () => assert.fail('explicit profile must not resolve appData or userData'),
    setPath: () => assert.fail('explicit profile must not be changed'),
    commandLine: { hasSwitch: (name) => name === 'user-data-dir' },
  });
  assert.equal(result, undefined);
});
