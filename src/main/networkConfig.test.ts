import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadNetworkConfig } from './networkConfig';

const FILE = '/data/network.json';
const reader = (text: string) => () => text;
const missing = () => {
  throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
};

test('missing file keeps public defaults', () => {
  assert.deepEqual(loadNetworkConfig(FILE, missing), { config: {} });
});

test('full and intentionally partial configs are accepted', () => {
  const full = {
    peerServer: { host: 'peer.example.com', port: 443, path: '/', secure: true },
    iceServers: [{ urls: 'stun:turn.example.com:3478' }, { urls: ['turns:turn.example.com:5349'], username: 'u', credential: 'c' }],
  };
  assert.deepEqual(loadNetworkConfig(FILE, reader(JSON.stringify(full))), { config: full });
  assert.deepEqual(loadNetworkConfig(FILE, reader('{"iceServers":[{"urls":"turn:t.example:3478"}]}')).error, undefined);
  assert.deepEqual(loadNetworkConfig(FILE, reader('{"peerServer":{"host":"p.example"}}')).error, undefined);
});

test('malformed files report an error naming the file instead of falling back', () => {
  const cases: [string, RegExp][] = [
    ['{ "peerServer": ', /not valid JSON/],
    ['[]', /top level/],
    ['{"peerserver":{"host":"p"}}', /unknown setting "peerserver"/],
    ['{"peerServer":{"port":443}}', /peerServer\.host/],
    ['{"peerServer":{"host":"p","port":"443"}}', /peerServer\.port/],
    ['{"iceServers":[]}', /non-empty array/],
    ['{"iceServers":[{"urls":"https://turn.example"}]}', /iceServers\[0\]\.urls/],
  ];
  for (const [text, pattern] of cases) {
    const result = loadNetworkConfig(FILE, reader(text));
    assert.equal(result.config, undefined, text);
    assert.match(result.error!, pattern, text);
    assert.ok(result.error!.includes(FILE), text);
  }
  const denied = loadNetworkConfig(FILE, () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  });
  assert.match(denied.error!, /could not be read/);
});
