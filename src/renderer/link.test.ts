import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import type { DataConnection } from 'peerjs';
import { frameMessage } from '../shared/protocol';
import { WatchHost } from '../shared/watch';
import { HEARTBEAT_INTERVAL_MS, Link, type LinkState, RECOVERY_WAIT_MS, STALL_MISSES } from './link';

class FakeConn extends EventEmitter {
  open = true;
  sent: unknown[] = [];
  closes = 0;
  send(frame: string): void {
    this.sent.push(JSON.parse(frame.slice(1)));
  }
  close(): void {
    this.closes++;
  }
  receive(message: object): void {
    for (const frame of frameMessage(message as never, 1)) this.emit('data', frame);
  }
}

function setup(open = true) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const conn = new FakeConn();
  conn.open = open;
  const link = new Link(conn as unknown as DataConnection);
  const messages: unknown[] = [];
  const states: LinkState[] = [];
  let closed = 0;
  link.onMessage((m) => messages.push(m));
  link.onClose(() => closed++);
  link.onState((s) => states.push(s));
  return { conn, link, messages, states, closed: () => closed };
}

test('Watch gives commands bounded priority while review and execution remain pending', async (t) => {
  t.after(() => mock.timers.reset());
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { conn, link } = setup();
  const channel = { bufferedAmount: 0 };
  Object.assign(conn, { dataChannel: channel });
  let captures = 0;
  const host = new WatchHost(async () => String(++captures), () => link.deferWatch);
  const pull = (id: number) => host.answer({ t: 'watch', id, width: 640 });
  link.prioritizeCommand();
  assert.deepEqual(await pull(1), { t: 'watched', id: 1, error: 'busy' });
  assert.equal(captures, 0);
  now = 75;
  link.prioritizeCommand(); // More requests cannot extend the first 80 ms.
  now = 80;
  assert.deepEqual(await pull(2), { t: 'watched', id: 2, jpeg: '1' });
  now = 15_000; // No completion notification is needed during review.
  assert.deepEqual(await pull(3), { t: 'watched', id: 3, jpeg: '2' });
  now = 30_000;
  const pending = pull(4);
  link.prioritizeCommand();
  assert.deepEqual(await pending, { t: 'watched', id: 4, error: 'busy' });
  now += 250;
  channel.bufferedAmount = 65537;
  assert.deepEqual(await pull(5), { t: 'watched', id: 5, error: 'busy' });
  channel.bufferedAmount = 0;
  assert.deepEqual(await pull(6), { t: 'watched', id: 6, jpeg: '4' });
  link.close();
});

test('a silent peer turns the link reconnecting, then closes it once after the recovery wait', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, link, states, closed } = setup();
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * (STALL_MISSES - 1));
  assert.deepEqual(states, []);
  mock.timers.tick(HEARTBEAT_INTERVAL_MS);
  assert.deepEqual(states, ['reconnecting']);
  assert.equal(link.state, 'reconnecting');
  assert.equal(closed(), 0);
  assert.ok(conn.sent.every((m) => (m as { t: string }).t === 'ping'));
  mock.timers.tick(RECOVERY_WAIT_MS - 1);
  assert.equal(closed(), 0);
  mock.timers.tick(1);
  assert.equal(closed(), 1);
  assert.equal(conn.closes, 1);
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * 10);
  assert.equal(closed(), 1);
  assert.deepEqual(states, ['reconnecting']);
});

test('any data from the peer is liveness proof: the same link recovers and keeps working', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, link, messages, states, closed } = setup();
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * STALL_MISSES);
  assert.equal(link.state, 'reconnecting');
  conn.receive({ t: 'pong' });
  assert.deepEqual(states, ['reconnecting', 'live']);
  assert.equal(link.state, 'live');
  // The recovery deadline is gone and the heartbeat counts afresh.
  mock.timers.tick(RECOVERY_WAIT_MS);
  conn.receive({ t: 'pong' });
  assert.equal(closed(), 0);
  conn.receive({ t: 'grants', grants: {} });
  assert.deepEqual(messages, [{ t: 'grants', grants: {} }]);
});

test('ICE disconnected or offline pause at once; ICE back probes; failed closes', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, link, states, closed } = setup();
  conn.emit('iceStateChanged', 'disconnected');
  assert.deepEqual(states, ['reconnecting']);
  link.suspect(); // already reconnecting: no second event
  assert.deepEqual(states, ['reconnecting']);
  conn.sent.length = 0;
  conn.emit('iceStateChanged', 'connected');
  assert.deepEqual(conn.sent, [{ t: 'ping' }]);
  assert.equal(link.state, 'reconnecting'); // ICE alone is not proof
  conn.receive({ t: 'pong' });
  assert.equal(link.state, 'live');
  conn.emit('iceStateChanged', 'failed');
  assert.equal(closed(), 1);
});

test('suspect before the channel opens does nothing', (t) => {
  t.after(() => mock.timers.reset());
  const { link, states } = setup(false);
  link.suspect();
  assert.deepEqual(states, []);
  assert.equal(link.state, 'live');
});

test('pongs keep the link open; ping and pong never reach the session', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, messages, closed } = setup();
  for (let i = 0; i < STALL_MISSES * 6; i++) {
    mock.timers.tick(HEARTBEAT_INTERVAL_MS);
    conn.receive({ t: 'pong' });
  }
  assert.equal(closed(), 0);
  conn.sent.length = 0;
  conn.receive({ t: 'ping' });
  conn.receive({ t: 'bye', reason: 'x' });
  assert.deepEqual(conn.sent, [{ t: 'pong' }]);
  assert.deepEqual(messages, [{ t: 'bye', reason: 'x' }]);
});

test('heartbeat waits for the channel to open and stops on close', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, closed } = setup(false);
  mock.timers.tick((HEARTBEAT_INTERVAL_MS * STALL_MISSES + RECOVERY_WAIT_MS) * 2);
  assert.equal(closed(), 0);
  assert.equal(conn.sent.length, 0);
  conn.emit('open');
  conn.emit('close');
  assert.equal(closed(), 1);
  mock.timers.tick((HEARTBEAT_INTERVAL_MS * STALL_MISSES + RECOVERY_WAIT_MS) * 2);
  assert.equal(conn.sent.length, 0);
});

test('a deadline closes the link unless cancelled in time', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, link, closed } = setup(false);
  link.deadline(15_000);
  mock.timers.tick(14_999);
  assert.equal(closed(), 0);
  mock.timers.tick(1);
  assert.equal(closed(), 1);
  assert.equal(conn.closes, 1);
  assert.equal(link.isClosed, true);
});

test('a cancelled deadline never closes the link', (t) => {
  t.after(() => mock.timers.reset());
  const { link, closed } = setup(false);
  const cancel = link.deadline(15_000);
  mock.timers.tick(10_000);
  cancel();
  mock.timers.tick(60_000);
  assert.equal(closed(), 0);
  assert.equal(link.isClosed, false);
});

test('closing the link clears pending deadlines', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, link, closed } = setup(false);
  link.deadline(1_000);
  conn.emit('close');
  mock.timers.tick(5_000);
  assert.equal(closed(), 1);
  assert.equal(conn.closes, 0);
  // A closed link accepts no new deadline.
  link.deadline(1)();
});
