// Session-generation, revocation and local-IPC hardening tests.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { AgentIpcServer, IpcUnavailableError, callAgentIpc, readEndpoint, sameToken } from './agentIpc';
import { HostInvite, INVITE_TTL_MS, InviteKey } from './auth';
import { type Activity, type Engine, HostSession } from './hostSession';

interface Call {
  request: { op: string };
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** An engine whose calls stay pending until the test settles them. */
function fakeEngines() {
  const engines: { calls: Call[]; closed: boolean }[] = [];
  const createEngine = (): Engine => {
    const state = { calls: [] as Call[], closed: false };
    engines.push(state);
    return {
      run: (request) =>
        new Promise((resolve, reject) => state.calls.push({ request: request as { op: string }, resolve, reject })),
      close: () => {
        state.closed = true;
      },
    };
  };
  return { engines, createEngine };
}

function session() {
  const fake = fakeEngines();
  const activity: Activity[] = [];
  const host = new HostSession({ createEngine: fake.createEngine, onActivity: (a) => activity.push(a) });
  return { host, activity, ...fake };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const ALL = { view: true, interact: true, terminal: true };

describe('HostSession generations', () => {
  it('never runs a request queued in an ended session inside the next one', async () => {
    const { host, engines } = session();
    host.start('A', ALL);
    const first = host.handle({ op: 'terminal', command: 'sleep 100' });
    const second = host.handle({ op: 'terminal', command: 'rm -rf ~/x' });
    await tick();
    assert.equal(engines[0].calls.length, 1);

    host.end();
    host.start('B', ALL);
    assert.equal(engines[0].closed, true);

    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.ok, false);
    assert.equal(r2.ok, false);
    // The old engine eventually answers; nothing is delivered and the queued command never ran anywhere.
    engines[0].calls[0].resolve({ ok: true, exitCode: 0 });
    await tick();
    assert.equal(engines.length, 1, 'no engine was created for the stale request');

    const fresh = host.handle({ op: 'status' });
    await tick();
    assert.equal(engines.length, 2);
    assert.deepEqual(engines[1].calls.map((c) => c.request.op), ['status']);
    engines[1].calls[0].resolve({ ok: true, platform: 'test' });
    assert.deepEqual(await fresh, { ok: true, result: { ok: true, platform: 'test' } });
  });

  it('settles in-flight work immediately on end, even when the engine never answers (open dialog)', async () => {
    const { host } = session();
    host.start('A', ALL);
    const pending = host.handle({ op: 'terminal', command: 'ls' });
    await tick();
    host.end();
    const result = await pending;
    assert.equal(result.ok, false);
  });

  it('a new session request does not wait behind a hung old request', async () => {
    const { host, engines } = session();
    host.start('A', ALL);
    void host.handle({ op: 'terminal', command: 'ls' });
    await tick();
    host.start('B', ALL);
    const next = host.handle({ op: 'windows' });
    await tick();
    engines[1].calls[0].resolve({ ok: true, windows: [] });
    assert.equal((await next).ok, true);
  });
});

describe('HostSession grant reductions', () => {
  it('cancels in-flight work, closes the engine and does not deliver the result', async () => {
    const { host, engines, activity } = session();
    host.start('A', ALL);
    const running = host.handle({ op: 'terminal', command: 'make' });
    const concurrent = host.handle({ op: 'snapshot', windowId: 'w1' });
    const queued = host.handle({ op: 'terminal', command: 'echo never' });
    await tick();
    host.setGrants({ view: true, interact: true, terminal: false });
    assert.equal(engines[0].closed, true, 'closing the engine kills running processes and forgets refs');

    const r = await running;
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /permissions/);
    engines[0].calls[0].resolve({ ok: true, stdout: 'secret' });
    assert.equal((await concurrent).ok, false);
    const q = await queued;
    assert.equal(q.ok, false, 'queued requests from before the reduction are dropped');
    assert.equal(engines[0].calls.length, 2);
    assert.ok(activity.every((a) => a.outcome !== 'done'));
  });

  it('cancels when a view-dependent grant is withdrawn (refs invalidated)', async () => {
    const { host, engines } = session();
    host.start('A', ALL);
    const click = host.handle({ op: 'click', ref: '@abc:e1' });
    await tick();
    host.setGrants({ view: false, interact: false, terminal: true });
    assert.equal((await click).ok, false);
    assert.equal(engines[0].closed, true);

    // Re-granting later uses a fresh engine: old refs cannot resolve there.
    host.setGrants(ALL);
    const again = host.handle({ op: 'click', ref: '@abc:e1' });
    await tick();
    assert.equal(engines.length, 2);
    engines[1].calls[0].resolve({ ok: false, error: { code: 'STALE_REF', message: 'Take a snapshot.' } });
    assert.equal((await again).ok, false);
  });

  it('refuses a result if the grant vanished even without a reduction notice', async () => {
    const { host, engines } = session();
    host.start('A', { view: true });
    const status = host.handle({ op: 'status' });
    await tick();
    host.end();
    engines[0].calls[0].resolve({ ok: true });
    assert.equal((await status).ok, false);
  });

  it('adding a permission does not disturb running work', async () => {
    const { host, engines } = session();
    host.start('A', { view: true });
    const status = host.handle({ op: 'status' });
    await tick();
    host.setGrants(ALL);
    assert.equal(engines[0].closed, false);
    engines[0].calls[0].resolve({ ok: true, platform: 'x' });
    assert.equal((await status).ok, true);
  });
});

describe('HostSession engine errors', () => {
  it('reports engine {ok:false} envelopes as failures, keeping code and message', async () => {
    const { host, engines, activity } = session();
    host.start('A', ALL);
    const r = host.handle({ op: 'terminal', command: 'ls' });
    await tick();
    engines[0].calls[0].resolve({ ok: false, error: { code: 'COMMAND_DENIED', message: 'The person did not approve.' } });
    const result = await r;
    assert.deepEqual(result, { ok: false, error: 'The person did not approve. (COMMAND_DENIED)' });
    assert.equal(activity.at(-1)?.outcome, 'failed');
  });

  it('handles malformed error envelopes without leaking odd values', async () => {
    const { host, engines } = session();
    host.start('A', ALL);
    const r = host.handle({ op: 'status' });
    await tick();
    engines[0].calls[0].resolve({ ok: false, error: { code: 'bad code\n', message: 42 } });
    assert.deepEqual(await r, { ok: false, error: 'The request failed.' });
  });

  it('a thrown engine error is a failure, not a success', async () => {
    const { host, engines } = session();
    host.start('A', ALL);
    const r = host.handle({ op: 'status' });
    await tick();
    engines[0].calls[0].reject(new Error('boom'));
    assert.deepEqual(await r, { ok: false, error: 'boom' });
  });
});

describe('HostInvite expiry', () => {
  it('refuses approval after expiry even when checkHelper passed earlier', () => {
    const { key, invite } = InviteKey.generate();
    const now = 1_000_000;
    const host = new HostInvite(key, now);
    const helper = InviteKey.fromInvite(invite);
    const transcript = 't';
    assert.equal(host.checkHelper(transcript, helper.proof('helper', transcript), now + 1).ok, true);
    assert.throws(() => host.approve(transcript, now + INVITE_TTL_MS + 1), /expired/);
    assert.equal(host.usable, false);
    assert.throws(() => host.approve(transcript, now + 2), /No verified helper/);
  });

  it('still approves inside the window', () => {
    const { key, invite } = InviteKey.generate();
    const host = new HostInvite(key, 0);
    const helper = InviteKey.fromInvite(invite);
    assert.equal(host.checkHelper('t', helper.proof('helper', 't'), 10).ok, true);
    assert.equal(typeof host.approve('t', 20), 'string');
    assert.equal(host.usable, false);
  });
});

describe('agent IPC hardening', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'td-ipc-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  function rawExchange(socketPath: string, payload: string): Promise<string> {
    return new Promise((resolve) => {
      const socket = net.connect(socketPath);
      let data = '';
      socket.on('connect', () => socket.write(payload));
      socket.on('data', (chunk) => {
        data += chunk.toString('utf8');
      });
      socket.on('error', () => resolve(data));
      socket.on('close', () => resolve(data));
      setTimeout(() => {
        socket.destroy();
        resolve(data);
      }, 500);
    });
  }

  it('sameToken rejects non-strings and Unicode of equal UTF-16 length without throwing', () => {
    assert.equal(sameToken(undefined, 'abcd'), false);
    assert.equal(sameToken('abéd', 'abcd'), false);
    assert.equal(sameToken('\u{1F600}cd', 'abcd'), false);
    assert.equal(sameToken('abcd', 'abcd'), true);
  });

  it('survives non-object JSON, bad tokens and unserialisable results', async () => {
    const seen: unknown[] = [];
    const server = new AgentIpcServer(dir, async (request) => {
      seen.push(request);
      if ((request as { big?: boolean })?.big) return { n: 1n };
      return { echoed: request };
    });
    const endpoint = await server.start();
    try {
      for (const line of ['123', 'null', '"x"', '[]', 'true', '{bad json']) {
        await rawExchange(endpoint.path, `${line}\n`);
      }
      const unicodeToken = `é${endpoint.token.slice(1)}`;
      assert.equal(unicodeToken.length, endpoint.token.length);
      const unauthorized = await rawExchange(endpoint.path, `${JSON.stringify({ id: { evil: 1 }, token: unicodeToken, request: {} })}\n`);
      const reply = JSON.parse(unauthorized.trim());
      assert.deepEqual(reply, { id: null, ok: false, error: 'Unauthorized' });
      assert.ok(!unauthorized.includes(endpoint.token));
      assert.deepEqual(seen, [], 'no unauthenticated request reached the handler');

      await assert.rejects(callAgentIpc(endpoint, { big: true }), /could not encode/);
      assert.deepEqual(await callAgentIpc(endpoint, { kind: 'session' }), { echoed: { kind: 'session' } });
    } finally {
      server.stop();
    }
  });

  it('reports a stalled local session lookup without claiming a disconnect or replaying a command', async () => {
    const server = new AgentIpcServer(dir, async () => new Promise<never>(() => {}));
    const endpoint = await server.start();
    try {
      await assert.rejects(callAgentIpc(endpoint, { kind: 'session' }, 40), /system prompt.*status is unknown/);
      await assert.rejects(callAgentIpc(endpoint, { kind: 'engine' }, 40), /Timed out waiting for Pairkite/);
    } finally {
      server.stop();
    }
  });

  it('a missing endpoint is an IpcUnavailableError, catchable by an async caller', async () => {
    const empty = mkdtempSync(path.join(dir, 'none-'));
    assert.throws(() => readEndpoint(empty), IpcUnavailableError);
    const call = async (request: unknown) => callAgentIpc(readEndpoint(empty), request);
    await assert.rejects(call({ kind: 'session' }), IpcUnavailableError);
  });
});
