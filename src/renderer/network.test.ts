import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_ICE_SERVERS, noConnectionText, peerOptions, usesRelay } from './network';

test('default uses only Google STUN, never the PeerJS TURN relays', () => {
  const options = peerOptions({});
  assert.deepEqual(options, { debug: 1, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } });
  assert.equal(JSON.stringify(options).includes('turn'), false);
  // An empty list is not a custom list.
  assert.deepEqual(peerOptions({ iceServers: [] }).config, { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
});

test('default list cannot be changed through returned options', () => {
  const options = peerOptions({});
  (options.config!.iceServers as RTCIceServer[]).push({ urls: 'turn:x.example' });
  (options.config!.iceServers![0] as { urls: string }).urls = 'stun:x.example';
  assert.deepEqual(DEFAULT_ICE_SERVERS, [{ urls: 'stun:stun.l.google.com:19302' }]);
  assert.deepEqual(peerOptions({}).config!.iceServers, [{ urls: 'stun:stun.l.google.com:19302' }]);
});

test('custom ICE list is used exactly, with no public servers added', () => {
  const iceServers = [{ urls: ['turns:turn.example.com:5349'], username: 'u', credential: 'c' }];
  const options = peerOptions({ iceServers });
  assert.equal(options.config!.iceServers, iceServers);
  assert.deepEqual(options.config!.iceServers, [{ urls: ['turns:turn.example.com:5349'], username: 'u', credential: 'c' }]);
  assert.equal(JSON.stringify(options).includes('google'), false);
});

test('custom PeerServer settings are kept as given', () => {
  const peerServer = { host: 'peers.example.com', port: 9000, path: '/app', secure: true, key: 'k' };
  assert.deepEqual(peerOptions({ peerServer }), { debug: 1, ...peerServer, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } });
  const iceServers = [{ urls: 'stun:stun.example.com:3478' }];
  assert.deepEqual(peerOptions({ peerServer, iceServers }), { debug: 1, ...peerServer, config: { iceServers } });
});

test('relay detection looks only for turn: and turns: URLs', () => {
  assert.equal(usesRelay({}), false);
  assert.equal(usesRelay({ iceServers: [{ urls: 'stun:stun.example.com' }] }), false);
  assert.equal(usesRelay({ iceServers: [{ urls: 'TURN:t.example:3478' }] }), true);
  assert.equal(usesRelay({ iceServers: [{ urls: ['stun:s.example', 'turns:t.example:5349'] }] }), true);
});

test('failure text is plain and never echoes servers or credentials', () => {
  const plain = noConnectionText({});
  assert.equal(plain.title, 'Could not connect');
  assert.match(plain.text, /both computers are online/i);
  assert.match(plain.text, /direct connection couldn't be established/);
  assert.match(plain.text, /another network or a phone hotspot/);
  assert.match(plain.text, /relay if needed/);
  assert.doesNotMatch(plain.text, /Wi-Fi|TURN|README|firewall|router|NAT/i);

  const relay = noConnectionText({ iceServers: [{ urls: 'turn:secret-host.example:3478', username: 'user1', credential: 'pass1' }] });
  assert.match(relay.text, /Check that the relay is working/);
  assert.doesNotMatch(JSON.stringify(relay), /secret-host|user1|pass1/);
  assert.equal(noConnectionText({ iceServers: [{ urls: 'stun:only.example' }] }).text, plain.text);
});
