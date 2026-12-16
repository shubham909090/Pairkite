import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluationConfig } from './trial.mjs';

const udp = 'turn:test.c.rstream.io:3478?transport=udp';
const tls = 'turns:test.c.rstream.io:5349?transport=tcp';
const raw = { urls: [udp, tls], username: 'example', credential: 'example', ttl: 3600 };

test('trial keeps server credentials scoped to supported provider URLs', () => {
  const urls = [udp, 'turn:unrelated.invalid:3478?transport=udp', tls, tls.replace('tcp','udp')];
  assert.deepEqual(evaluationConfig({...raw, urls}, 30), {iceServers: [
    {urls:[udp, tls], username:'example', credential:'example'},
  ]});
});

test('trial rejects invalid, expired or redirected credentials', () => {
  for (const age of [-200, 3600, 4200, NaN]) assert.throws(() => evaluationConfig(raw, age));
  for (const change of [{credential:''}, {ttl:20}, {urls:[udp.replace('.io:', '.io.evil:')]}, {urls:['turn:localhost']}, {urls:[]}])
    assert.throws(() => evaluationConfig({...raw, ...change}, 45));
});
