import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Activity, type Engine, HostSession } from './hostSession';

function setup(run: (request: unknown) => Promise<unknown> = async (r) => ({ ok: true, echo: r })) {
  const calls: unknown[] = [];
  const activity: Activity[] = [];
  let closed = 0;
  const engine: Engine = {
    run: async (request) => {
      calls.push(request);
      return run(request);
    },
    close: () => void closed++,
  };
  const session = new HostSession({ createEngine: () => engine, onActivity: (a) => activity.push(a) });
  return { session, calls, activity, closed: () => closed };
}

test('nothing reaches the engine without an active session', async () => {
  const { session, calls } = setup();
  const res = await session.handle({ op: 'status' });
  assert.equal(res.ok, false);
  assert.equal(calls.length, 0);
});

test('grants are enforced per operation before the engine', async () => {
  const { session, calls, activity } = setup();
  session.start('Sam', { view: true });
  assert.equal((await session.handle({ op: 'windows' })).ok, true);
  assert.equal((await session.handle({ op: 'click', ref: 'e1' })).ok, false);
  assert.equal((await session.handle({ op: 'terminal', command: 'ls' })).ok, false);
  assert.deepEqual(calls, [{ op: 'windows' }]);
  assert.deepEqual(activity.map((a) => a.outcome), ['done', 'refused', 'refused']);

  session.setGrants({ terminal: true });
  assert.equal((await session.handle({ op: 'terminal', command: 'ls' })).ok, true);
  assert.equal((await session.handle({ op: 'windows' })).ok, false, 'view was revoked');
});

test('invalid requests are rejected and only clean fields are forwarded', async () => {
  const { session, calls } = setup();
  session.start('Sam', { view: true, interact: true, terminal: true });
  assert.equal((await session.handle({ op: 'rm' })).ok, false);
  await session.handle({ op: 'click', ref: 'e2', sneaky: true });
  assert.deepEqual(calls, [{ op: 'click', ref: 'e2' }]);
});

test('engine failures are reported as errors', async () => {
  const { session } = setup(async () => ({ ok: false, error: { code: 'COMMAND_DENIED', message: 'Host declined' } }));
  session.start('Sam', { terminal: true });
  assert.deepEqual(await session.handle({ op: 'terminal', command: 'ls' }), { ok: false, error: 'Host declined (COMMAND_DENIED)' });
});

test('ending the session closes the engine and refuses in-flight results', async () => {
  let release!: () => void;
  const { session, closed } = setup(() => new Promise((resolve) => (release = () => resolve({ ok: true }))));
  session.start('Sam', { view: true });
  const pending = session.handle({ op: 'status' });
  await new Promise((r) => setTimeout(r, 0));
  session.end();
  release();
  assert.equal((await pending).ok, false);
  assert.equal(closed(), 1);
  assert.equal(session.isActive, false);
});

test('requests run one at a time', async () => {
  let running = 0;
  let maxRunning = 0;
  const { session } = setup(async () => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return { ok: true };
  });
  session.start('Sam', { view: true });
  await Promise.all([session.handle({ op: 'status' }), session.handle({ op: 'windows' }), session.handle({ op: 'status' })]);
  assert.equal(maxRunning, 1);
});
