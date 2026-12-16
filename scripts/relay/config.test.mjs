import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRelay } from './config.mjs';

// Test values are used only in memory. No sockets are opened.
const address = '99.1.2.3';

test('fresh private credentials, no plaintext client password in server config', () => {
  const { config, network } = makeRelay({ address });
  const turn = network.iceServers[1];
  assert.notEqual(turn.credential, makeRelay({address}).network.iceServers[1].credential);
  assert.equal(config.includes(turn.credential), false);
  assert.ok(config.includes('user=' + turn.username + ':0x'));
  assert.deepEqual(turn.urls, ['turn:99.1.2.3:3478?transport=udp', 'turn:99.1.2.3:3478?transport=tcp']);
  for (const line of ['lt-cred-mech','no-tcp-relay','no-multicast-peers','no-cli','denied-peer-ip=' + address,
    'denied-peer-ip=169.254.0.0-169.254.255.255', 'denied-peer-ip=10.0.0.0-10.255.255.255', 'total-quota=32']) {
    assert.ok(config.split('\n').includes(line));
  }
  assert.doesNotMatch(config, /no-auth|allow-loopback-peers/);
});

test('NAT mapping, explicit port and private listener are separate from advertised address', () => {
  const { config, network } = makeRelay({ address, bind:'10.0.0.1', port:3520 });
  assert.match(config,/external-ip=99\.1\.2\.3\/10\.0\.0\.1\n/);
  assert.match(config,/listening-ip=10\.0\.0\.1\n/);
  assert.match(network.iceServers[1].urls[1],/:3520\?transport=tcp$/);
});

test('reject private and malformed public addresses and invalid ports', () => {
  for (const ip of ['127.0.0.1','100.64.3.5','10.0.0.1','192.168.0.1','172.20.1.1','0.0.0.0','169.254.169.254',
    '224.0.0.1','::1','host.invalid','99.1.2.3\nno-auth']) assert.throws(() => makeRelay({address:ip}));
  for (const port of [443,49160,65536,NaN]) assert.throws(() => makeRelay({address,port}));
  assert.throws(() => makeRelay({address,bind:'0.0.0.0'}));
});

test('only a loopback listener can use test permissions', () => {
  assert.throws(() => makeRelay({ address, localTest:true }));
  assert.throws(() => makeRelay({ address:'127.0.0.1',bind:'0.0.0.0',localTest:true }));
  const test = makeRelay({address:'127.0.0.1', localTest:true});
  assert.match(test.config,/allow-loopback-peers/);
  assert.ok(test.network.iceServers.every(s => s.urls.every(u => u.startsWith('turn:127.0.0.1:'))));
});
