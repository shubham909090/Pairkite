import assert from 'node:assert/strict';
import test from 'node:test';
import { Attempt, DIRECT_WAIT_MS, JOIN_REFUSED_TEXT, PROOF_WAIT_MS, SIGNAL_WAIT_MS, type Timers, type WaitStage, joinControl, waitTimeoutText } from './joinFlow';

/** Manual clock: timers fire only when advanced. */
function fakeTimers(): Timers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let nextId = 1;
  const queue = new Map<number, { at: number; callback: () => void }>();
  return {
    set(callback, ms) {
      const id = nextId++;
      queue.set(id, { at: now + ms, callback });
      return id;
    },
    clear(handle) {
      queue.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, entry] of [...queue].sort((a, b) => a[1].at - b[1].at)) {
        if (entry.at <= now && queue.delete(id)) entry.callback();
      }
    },
    pending: () => queue.size,
  };
}

function setup() {
  const timers = fakeTimers();
  const fired: WaitStage[] = [];
  const attempt = new Attempt((stage) => fired.push(stage), timers);
  return { timers, fired, attempt };
}

test('each stage times out after its own limit', () => {
  for (const [stage, ms] of [['signal', SIGNAL_WAIT_MS], ['direct', DIRECT_WAIT_MS], ['proof', PROOF_WAIT_MS]] as const) {
    const { timers, fired, attempt } = setup();
    attempt.wait(stage);
    assert.equal(attempt.stage, stage);
    timers.advance(ms - 1);
    assert.deepEqual(fired, []);
    timers.advance(1);
    assert.deepEqual(fired, [stage]);
    assert.equal(attempt.stage, undefined);
    assert.equal(timers.pending(), 0);
  }
});

test('a new stage replaces the old timer and restarts the clock', () => {
  const { timers, fired, attempt } = setup();
  attempt.wait('signal');
  timers.advance(SIGNAL_WAIT_MS - 1);
  attempt.wait('direct');
  assert.equal(timers.pending(), 1);
  timers.advance(SIGNAL_WAIT_MS);
  assert.deepEqual(fired, []);
  timers.advance(DIRECT_WAIT_MS - SIGNAL_WAIT_MS);
  assert.deepEqual(fired, ['direct']);
});

test('settle stops timing, so the approval wait never times out', () => {
  const { timers, fired, attempt } = setup();
  attempt.wait('proof');
  attempt.settle();
  assert.equal(timers.pending(), 0);
  timers.advance(60 * 60_000);
  assert.deepEqual(fired, []);
  assert.equal(attempt.active, true);
});

test('end clears the timer, is idempotent, and blocks later waits and events', () => {
  const { timers, fired, attempt } = setup();
  attempt.wait('signal');
  const calls: number[] = [];
  const handler = attempt.guard((n: number) => calls.push(n));
  handler(1);
  attempt.end();
  attempt.end();
  assert.equal(attempt.active, false);
  assert.equal(timers.pending(), 0);
  attempt.wait('direct');
  assert.equal(timers.pending(), 0);
  timers.advance(DIRECT_WAIT_MS * 2);
  handler(2);
  assert.deepEqual(fired, []);
  assert.deepEqual(calls, [1]);
});

test('an old attempt cannot act on a new one', () => {
  const timers = fakeTimers();
  const fired: string[] = [];
  const old = new Attempt((s) => fired.push(`old:${s}`), timers);
  old.wait('signal');
  const lateOpen = old.guard(() => fired.push('old:open'));
  old.end(); // cancel or second join tears the first down
  const next = new Attempt((s) => fired.push(`new:${s}`), timers);
  next.wait('signal');
  lateOpen();
  timers.advance(SIGNAL_WAIT_MS);
  assert.deepEqual(fired, ['new:signal']);
});

test('a timer cleared by a stage change cannot fire late', () => {
  // A timer whose clear arrives too late (already queued) must still be ignored.
  const queued: (() => void)[] = [];
  const leaky: Timers = { set: (cb) => (queued.push(cb), queued.length), clear: () => {} };
  const fired: WaitStage[] = [];
  const attempt = new Attempt((s) => fired.push(s), leaky);
  attempt.wait('signal');
  attempt.wait('direct');
  queued[0](); // stale signal timer
  assert.deepEqual(fired, []);
  queued[1]();
  assert.deepEqual(fired, ['direct']);
  attempt.end();
  queued[1]();
  assert.deepEqual(fired, ['direct']);
});

test('timeout messages are distinct, actionable and leak nothing', () => {
  const network = { iceServers: [{ urls: 'turn:secret-host.example:3478', username: 'user1', credential: 'pass1' }], peerServer: { host: 'peers.secret.example', key: 'k3y' } };
  const texts = [
    waitTimeoutText('host', 'signal', network),
    waitTimeoutText('helper', 'signal', network),
    waitTimeoutText('helper', 'direct', network),
    waitTimeoutText('helper', 'proof', network),
  ];
  assert.equal(new Set(texts.map((t) => t.text)).size, texts.length);
  for (const t of texts) {
    assert.ok(t.title && t.text);
    assert.match(t.text, /try again|join again|create a new invite|check that/i);
    assert.doesNotMatch(JSON.stringify(t), /secret|user1|pass1|k3y|WH1-|turn:/i);
  }
  assert.match(texts[0].text, /create a new invite/);
  assert.match(waitTimeoutText('helper', 'direct', {}).text, /direct connection couldn't be established/);
});

test('join control: obvious label, Enter hint only when ready, busy blocks double join', () => {
  assert.deepEqual(joinControl({ valid: false, empty: true, busy: false, blocked: false }), { disabled: true, label: 'Join', hint: '', tone: '' });
  const bad = joinControl({ valid: false, empty: false, busy: false, blocked: false });
  assert.equal(bad.disabled, true);
  assert.equal(bad.tone, 'warn');
  assert.match(bad.hint, /whole invite/);
  assert.doesNotMatch(bad.hint, /WH1/, 'the hint must fit WH1 and WH2 codes');
  const ready = joinControl({ valid: true, empty: false, busy: false, blocked: false });
  assert.deepEqual(ready, { disabled: false, label: 'Join', hint: 'Ready. Press Join or Enter.', tone: 'ok' });
  assert.equal(joinControl({ valid: true, empty: false, busy: false, blocked: true }).disabled, true);
  const busy = joinControl({ valid: true, empty: false, busy: true, blocked: false });
  assert.equal(busy.disabled, true);
  assert.equal(busy.label, 'Joining…');
  assert.doesNotMatch(JOIN_REFUSED_TEXT, /WH1-|Error/);
});
