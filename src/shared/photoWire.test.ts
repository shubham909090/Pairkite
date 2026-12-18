import test from 'node:test';
import assert from 'node:assert/strict';
import { PhotoWire } from './photoWire';
import type { PeerMessage } from './protocol';
const request: PeerMessage = { t: 'req', id: 1, request: { op: 'visual', action: 'photo' } };
const response: PeerMessage = {
  t: 'res',
  id: 1,
  response: { ok: true, result: { data: 'abcde'.repeat(40000), width: 800 } },
};
test('photos yield to command replies without mixing bytes', async () => {
  const frames: PeerMessage[] = [];
  const host = new PhotoWire((m) => frames.push(m), assert.fail);
  const client = new PhotoWire((m) => host.receive(m), assert.fail);
  // Simulate a preceding slow photo without actually waiting on a network.
  (client as any).paceUntil = Infinity;
  client.send(request);
  host.send(response);
  assert.equal(frames.length, 1);
  assert.equal(client.receive(frames.shift()), undefined);
  host.send({ t: 'pong' });
  assert.deepEqual(client.receive(frames.shift()), { t: 'pong' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  let reply: any;
  for (const frame of frames) reply = client.receive(frame);
  assert.deepEqual(reply.response, response.response);
});
test('revoke discards a partial photo, and old clients still get a normal response', async () => {
  const frames: PeerMessage[] = [];
  const host = new PhotoWire((m) => frames.push(m), assert.fail);
  const client = new PhotoWire((m) => host.receive(m), assert.fail);
  // Simulate a preceding slow photo without actually waiting on a network.
  (client as any).paceUntil = Infinity;
  client.send(request);
  host.send(response);
  host.send({ t: 'control', turn: 'test', local: true });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(frames.length, 3);
  assert.equal(client.receive(frames[0]), undefined);
  assert.equal((client.receive(frames[1]) as any).response.ok, false);
  client.receive(frames[2]);
  host.receive(request);
  host.send(response);
  assert.equal(frames.at(-1), response);
});
