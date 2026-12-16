import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forbiddenSwitches, launchRefusal } from './launchGuard';

const packaged = (argv: string[], platform: NodeJS.Platform = 'darwin', switches: string[] = []) =>
  launchRefusal({ isPackaged: true, argv, platform, hasSwitch: (name) => switches.includes(name) });

test('remote debugging switches are found in every spelling Chromium accepts', () => {
  assert.deepEqual(forbiddenSwitches(['--remote-debugging-port=9222'], 'darwin'), ['remote-debugging-port']);
  assert.deepEqual(forbiddenSwitches(['--remote-debugging-port', '9222'], 'linux'), ['remote-debugging-port']);
  assert.deepEqual(forbiddenSwitches(['-remote-debugging-pipe'], 'linux'), ['remote-debugging-pipe']);
  assert.deepEqual(forbiddenSwitches(['--REMOTE-ALLOW-ORIGINS=*'], 'darwin'), ['remote-allow-origins']);
  assert.deepEqual(forbiddenSwitches(['/remote-debugging-port=1'], 'win32'), ['remote-debugging-port']);
  assert.deepEqual(forbiddenSwitches(['/remote-debugging-port=1'], 'darwin'), [], 'a path is not a switch outside Windows');
  assert.deepEqual(forbiddenSwitches(['--', '--remote-debugging-pipe'], 'darwin'), ['remote-debugging-pipe']);
});

test('ordinary launches and look-alike switches pass', () => {
  assert.deepEqual(forbiddenSwitches(['--mcp', '--cli', 'status', '--remote-debugging-portal', 'remote-debugging-port'], 'darwin'), []);
  assert.equal(packaged(['--mcp']), undefined);
  assert.equal(packaged([]), undefined);
});

test('the installed app refuses them, from argv or from Chromium itself', () => {
  assert.match(packaged(['--remote-debugging-port=0']) ?? '', /--remote-debugging-port/);
  assert.match(packaged(['--cli', 'status', '--remote-allow-origins=*']) ?? '', /remote debugging is not allowed/);
  assert.match(packaged([], 'darwin', ['remote-debugging-pipe']) ?? '', /--remote-debugging-pipe/);
  const throwing = launchRefusal({ isPackaged: true, argv: ['--remote-debugging-pipe'], platform: 'linux', hasSwitch: () => { throw new Error('x'); } });
  assert.match(throwing ?? '', /--remote-debugging-pipe/);
});

test('dev Electron still starts with them', () => {
  assert.equal(launchRefusal({ isPackaged: false, argv: ['--remote-debugging-port=9222'], platform: 'darwin', hasSwitch: () => true }), undefined);
});
