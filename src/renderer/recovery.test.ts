import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Grants, RESYNC_WAIT_MS } from '../shared/protocol';
import type { Timers } from './joinFlow';
import { Recovery, lostNotice, pausedCopy } from './recovery';

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  let now = 0;
  const timers: Timers = {
    set: (fn, ms) => {
      const id = next++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id) => void pending.delete(id as number),
  };
  const tick = (ms: number) => {
    now += ms;
    for (const [id, t] of [...pending]) if (t.at <= now) {
      pending.delete(id);
      t.fn();
    }
  };
  return { timers, tick, count: () => pending.size };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(role: 'host' | 'helper', resume: (g?: Grants) => Promise<Grants | undefined> = async (g) => g ?? { view: true, interact: false, terminal: false }) {
  const log: string[] = [];
  const sent: unknown[] = [];
  const t = fakeTimers();
  const recovery = new Recovery(
    {
      role,
      send: (m) => sent.push(m),
      pause: () => log.push('pause'),
      resume: async (g) => {
        log.push(`resume:${JSON.stringify(g ?? null)}`);
        return resume(g);
      },
      giveUp: () => log.push('giveUp'),
      render: (s) => log.push(`render:${s}`),
    },
    t.timers,
  );
  return { recovery, log, sent, ...t };
}

test('host: pause on interruption, resync when live, resume and resend current grants on sync', async () => {
  const { recovery, log, sent } = setup('host');
  recovery.linkState('reconnecting');
  recovery.linkState('reconnecting');
  assert.deepEqual(log, ['pause', 'render:reconnecting']);
  recovery.linkState('live');
  assert.deepEqual(sent, [{ t: 'resync' }]);
  assert.equal(recovery.state, 'reconnecting', 'live only after the handshake');
  assert.equal(recovery.message({ t: 'sync' }), true);
  await flush();
  assert.deepEqual(sent.at(-1), { t: 'grants', grants: { view: true, interact: false, terminal: false }, sync: true });
  assert.deepEqual(log.slice(2), ['resume:null', 'render:live']);
  assert.equal(recovery.state, 'live');
  assert.equal(recovery.message({ t: 'req', id: 1 }), false);
});

test('helper: pauses, sends sync when live, resumes only on the host grants answer', async () => {
  const { recovery, log, sent } = setup('helper');
  recovery.linkState('reconnecting');
  recovery.linkState('live');
  assert.deepEqual(sent, [{ t: 'sync' }]);
  // An ordinary grants message is left to the session; it does not resume.
  assert.equal(recovery.message({ t: 'grants', grants: { view: true } }), false);
  assert.equal(recovery.state, 'reconnecting');
  assert.equal(recovery.message({ t: 'grants', grants: { interact: true }, sync: true }), true);
  await flush();
  assert.deepEqual(log, ['pause', 'render:reconnecting', 'resume:{"view":true,"interact":true,"terminal":false}', 'render:live']);
});

test('helper: a host-side interruption (resync) pauses the helper too and is answered once', () => {
  const { recovery, log, sent } = setup('helper');
  assert.equal(recovery.message({ t: 'resync' }), true);
  assert.equal(recovery.message({ t: 'resync' }), true);
  assert.deepEqual(log, ['pause', 'render:reconnecting']);
  assert.deepEqual(sent, [{ t: 'sync' }]);
});

test('a handshake that never finishes gives up once (path death), then ignores everything', () => {
  const { recovery, log, tick } = setup('helper');
  recovery.linkState('reconnecting');
  recovery.linkState('live');
  tick(RESYNC_WAIT_MS - 1);
  assert.ok(!log.includes('giveUp'));
  tick(1);
  assert.deepEqual(log.filter((l) => l === 'giveUp'), ['giveUp']);
  assert.equal(recovery.message({ t: 'grants', grants: {}, sync: true }), false);
});

test('a new interruption during resume keeps the session paused', async () => {
  let release!: (g: Grants) => void;
  const { recovery, log, sent } = setup('host', () => new Promise((r) => (release = r)));
  recovery.linkState('reconnecting');
  recovery.linkState('live');
  recovery.message({ t: 'sync' });
  await flush();
  recovery.linkState('reconnecting');
  release({ view: true, interact: false, terminal: false });
  await flush();
  assert.equal(recovery.state, 'reconnecting');
  assert.ok(!log.includes('render:live'));
  assert.deepEqual(sent, [{ t: 'resync' }], 'no grants sent for a stale resume');
});

test('a failed resume gives up instead of going live', async () => {
  const { recovery, log } = setup('host', async () => undefined);
  recovery.linkState('reconnecting');
  recovery.linkState('live');
  recovery.message({ t: 'sync' });
  await flush();
  assert.ok(log.includes('giveUp'));
  assert.equal(recovery.state, 'reconnecting');
});

test('ending stops timers and handling', () => {
  const { recovery, log, count } = setup('host');
  recovery.linkState('reconnecting');
  recovery.linkState('live');
  recovery.end();
  assert.equal(count(), 0);
  assert.equal(recovery.message({ t: 'sync' }), false);
  recovery.linkState('reconnecting');
  assert.deepEqual(log, ['pause', 'render:reconnecting']);
});

test('paused copy says Paused and reconnecting, never connected or undone', () => {
  for (const role of ['host', 'helper'] as const) {
    const copy = pausedCopy(role, 'reconnecting');
    assert.equal(copy.label, 'Paused');
    assert.match(copy.heading, /^Reconnecting|reconnecting/);
    const all = `${copy.label} ${copy.heading} ${copy.line}`;
    assert.doesNotMatch(all, /\bconnected\b|undo|undone|cancel|reverted/i);
  }
  assert.match(pausedCopy('host', 'reconnecting').line, /End still works/);
  assert.deepEqual(pausedCopy('host', 'live'), { label: 'Live', heading: 'is connected', line: '' });
  assert.deepEqual(pausedCopy('helper', 'live'), { label: 'Connected', heading: 'Helping', line: '' });
});

test('lost notices: the host chooses Reconnect first, and both sides say so', () => {
  assert.match(lostNotice('host', 'Mira', true).text, /Choose Reconnect first, then Mira reconnects/);
  assert.match(lostNotice('helper', 'Studio Mac', true).text, /Studio Mac chooses Reconnect first, then tap Reconnect here/);
});

test('a lost session is never shown as a success', () => {
  for (const role of ['host', 'helper'] as const) {
    for (const saved of [true, false]) {
      const lost = lostNotice(role, 'Sam', saved);
      assert.notEqual(lost.mark, 'done', `${role} saved=${saved}`);
      assert.doesNotMatch(lost.text, /undo|undone|reverted|cancel/i);
    }
  }
  assert.equal(lostNotice('helper', 'Mac', false).mark, 'alert');
});

test('lost notices: saved pairs offer Reconnect with a fresh approval; unsaved point to a new invite', () => {
  assert.equal(lostNotice('host', 'Sam', true).retryLabel, 'Reconnect');
  assert.match(lostNotice('host', 'Sam', true).text, /approve again/);
  assert.equal(lostNotice('host', 'Sam', false).retryLabel, 'Create new invite');
  assert.equal(lostNotice('helper', 'Mac', true).retryLabel, 'Reconnect');
  assert.equal(lostNotice('helper', 'Mac', false).retryLabel, undefined);
  assert.match(lostNotice('helper', 'Mac', false).text, /new invite/);
});
