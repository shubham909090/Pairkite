import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import type { DataConnection } from 'peerjs';
import { frameMessage } from '../shared/protocol';
import { HEARTBEAT_INTERVAL_MS, HEARTBEAT_MISSES, Link } from './link';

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
  let closed = 0;
  link.onMessage((m) => messages.push(m));
  link.onClose(() => closed++);
  return { conn, link, messages, closed: () => closed };
}

test('a silent peer is closed after the allowed misses, once', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, closed } = setup();
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * (HEARTBEAT_MISSES - 1));
  assert.equal(closed(), 0);
  assert.ok(conn.sent.every((m) => (m as { t: string }).t === 'ping'));
  mock.timers.tick(HEARTBEAT_INTERVAL_MS);
  assert.equal(closed(), 1);
  assert.equal(conn.closes, 1);
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * 10);
  assert.equal(closed(), 1);
});

test('pongs keep the link open; ping and pong never reach the session', (t) => {
  t.after(() => mock.timers.reset());
  const { conn, messages, closed } = setup();
  for (let i = 0; i < HEARTBEAT_MISSES * 3; i++) {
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
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * HEARTBEAT_MISSES * 2);
  assert.equal(closed(), 0);
  assert.equal(conn.sent.length, 0);
  conn.emit('open');
  conn.emit('close');
  assert.equal(closed(), 1);
  mock.timers.tick(HEARTBEAT_INTERVAL_MS * HEARTBEAT_MISSES * 2);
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
