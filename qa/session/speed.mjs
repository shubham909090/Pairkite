// node --import tsx qa/session/speed.mjs
// Disposable DOM controls stand in for OS accessibility. Measure the actual
// workspace, host queue, IPC, framing, JPEG capture and loopback TURN path.
// No user desktop, native settings, personal profiles or external sites.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { launch } from 'puppeteer-core';
import { localRelay } from './coturn.mjs';
import { AgentIpcServer, callAgentIpc } from '../../src/main/agentIpc.ts';
import { HostSession } from '../../src/main/hostSession.ts';
import { LocalDesktop } from '../../src/main/localDesktop.ts';
import { AgentWorkspace } from '../../src/agent/workspace.ts';
import { Link } from '../../src/renderer/link.ts';
import { receiveCapture } from '../../src/main/receive.ts';

const root = mkdtempSync(join(tmpdir(), 'zoop-bench-'));
const cleanup = [() => rmSync(root, { recursive: true, force: true })];
const N = Number(process.env.ZOOP_SAMPLES || 40);
assert(Number.isInteger(N) && N >= 20 && N <= 500);
const results = {};
let wire = 0;
const baseline = process.env.ZOOP_BASELINE === '1';
async function relay(browser, host) {
  const iceServers = await localRelay(root, randomInt(21000, 31000), 'udp', cleanup);
  const bridge = await browser.newPage();
  const ends = [0, 1].map((i) =>
    Object.assign(new EventEmitter(), {
      open: true,
      close() {},
      send(data) {
        wire += Buffer.byteLength(data);
        void bridge.evaluate((i, data) => window.channels[i].send(data), i, data);
      },
    }),
  );
  await bridge.exposeFunction('deliver', (i, message) => ends[i].emit('data', message));
  const path = await bridge.evaluate(async (iceServers) => {
    const pcs = [0, 1].map(() => new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' }));
    const [a, b] = pcs;
    window.channels = [a.createDataChannel('zoop')];
    b.ondatachannel = (e) => (window.channels[1] = e.channel);
    async function signal(pc, other, description) {
      const gathered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No TURN candidate')), 12000);
        pc.onicecandidate = (e) => {
          if (!e.candidate || e.candidate.type === 'relay') {
            clearTimeout(timer);
            resolve();
          }
        };
      });
      await pc.setLocalDescription(description);
      await gathered;
      await other.setRemoteDescription(pc.localDescription);
    }
    const ready = new Promise((resolve) => (window.channels[0].onopen = resolve));
    await signal(a, b, await a.createOffer());
    await signal(b, a, await b.createAnswer());
    await Promise.race([
      ready,
      new Promise((_, reject) => setTimeout(() => reject(Error('TURN timeout')), 15000)),
    ]);
    while (!window.channels[1]) await new Promise((resolve) => setTimeout(resolve, 5));
    window.channels.forEach((c, i) => (c.onmessage = (e) => window.deliver(i, e.data)));
    const stats = await a.getStats();
    const transport = [...stats.values()].find((s) => s.type === 'transport');
    const pair = stats.get(transport.selectedCandidatePairId);
    return [pair.localCandidateId, pair.remoteCandidateId].map((id) => stats.get(id).candidateType);
  }, iceServers);
  assert.deepEqual(path, ['relay', 'relay']);
  const [client, server] = ends.map((e) => new Link(e));
  // Simulate a legacy helper which never advertises tree support.
  if (baseline) {
    client.wire.send = (m) => m;
    client.photos.send = (m) => client.write(m);
  }
  cleanup.push(() => {
    client.close();
    server.close();
  });
  let seq = 0;
  const pending = new Map();
  server.onMessage(async (m) => server.send({ t: 'res', id: m.id, response: await host.handle(m.request) }));
  client.onMessage((m) => pending.get(m.id)?.(m.response));
  const send = async (request) => {
    const id = ++seq;
    try {
      const reply = await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(Error('relay timeout')), 5000);
        pending.set(id, (v) => {
          clearTimeout(deadline);
          resolve(v);
        });
        client.send({ t: 'req', id, request });
      });
      assert(reply.ok, reply.error);
      return reply.result;
    } finally {
      pending.delete(id);
    }
  };
  const ws = new AgentWorkspace();
  return (req) =>
    req.request.op === 'visual'
      ? ws.visual(req.request, async (r) => receiveCapture(r, await send(r), root, send))
      : ws.run(req, send);
}

async function fixtures(browser) {
  const windows = new Map();
  const initial = new Map();
  const refs = new Map();
  let serial = 0;
  for (const [id, html] of [
    [
      'w-form',
      '<input aria-label=Customer><button onclick="this.textContent=this.previousSibling.value">Apply</button>',
    ],
    [
      'w-menu',
      '<button onclick="this.nextSibling.hidden=false">Menu</button><button hidden onclick="this.textContent=123">Open</button>',
    ],
    [
      'w-files',
      '<button onclick="this.nextSibling.hidden=false">Reports</button><button hidden>April.csv</button>',
    ],
    ['w-settings', '<input aria-label=Notifications type=checkbox>'],
    ['w-browser', '<a href="#article" onclick="this.textContent=456">Read</a>'],
    [
      'w-large',
      '<button onclick="this.textContent=Number(this.textContent)+1">0</button>' +
        '<input aria-label=Draft>' +
        Array.from({ length: 270 }, (_, i) => '<button>Row ' + i + '</button>').join(''),
    ],
  ]) {
    const page = await browser.newPage();
    await page.setContent(html);
    initial.set(id, html);
    windows.set(id, page);
  }
  const run = async (r) => {
    if (r.op === 'snapshot') {
      const page = windows.get(r.windowId);
      const snapshotId = 's' + String(++serial).padStart(8, '0');
      const controls = await page.evaluate(
        (id) =>
          [...document.querySelectorAll('button,input,a')].flatMap((el, i) =>
            el.hidden
              ? []
              : [
                  {
                    name: el.ariaLabel || el.textContent,
                    role: el.tagName,
                    value: el.type === 'checkbox' ? String(el.checked) : el.value,
                    ref: '@' + id + ':e' + (i + 1),
                  },
                ],
          ),
        snapshotId,
      );
      refs.set(r.windowId, snapshotId);
      return { ok: true, windowId: r.windowId, snapshotId, complete: true, batchVerify: true, controls };
    }
    if (r.op === 'visual')
      return {
        ok: true,
        frame: 'a'.repeat(32),
        width: 800,
        height: 600,
        data: await windows.get('w-large').screenshot({ type: 'jpeg', quality: 70, encoding: 'base64' }),
      };
    const [sid, n] = r.ref.slice(1).split(':e');
    const windowId = [...refs].find(([, v]) => v === sid)?.[0];
    assert(windowId, 'stale ref');
    await windows.get(windowId).evaluate(
      (i, r) => {
        const el = document.querySelectorAll('button,input,a')[i];
        if (r.op === 'click') el.click();
        else if (r.op === 'setValue') el.value = r.text;
        else throw Error('Unknown action');
      },
      Number(n) - 1,
      r,
    );
    return { ok: true, delivery: 'delivered_verified' };
  };
  const host = new HostSession({ createEngine: () => ({ run, close() {} }), extra: run, onActivity() {} });
  host.start('fixture', { view: true, interact: true });
  cleanup.push(() => host.end());
  host.resetFixture = () =>
    Promise.all(
      [...windows].slice(0, 5).map(([id, page]) =>
        page.evaluate((html) => {
          document.body.innerHTML = html;
        }, initial.get(id)),
      ),
    );
  return host;
}

async function exercise(route, dispatch, host) {
  const ipc = new AgentIpcServer(join(root, route), dispatch);
  const endpoint = await ipc.start();
  cleanup.push(() => ipc.stop());
  if (baseline) delete endpoint.reuse;
  let calls = 0;
  const run = (request) => {
    calls++;
    return callAgentIpc(endpoint, { kind: 'engine', request });
  };
  const read = (windowId) => run({ op: 'snapshot', windowId });
  const click = ({ ref }) => run({ op: 'click', ref });
  const tasks = {};
  const plans = {
    form: [
      { op: 'setValue', name: 'Customer', value: 'Ada' },
      { op: 'click', name: 'Apply' },
      { op: 'waitFor', name: 'Ada' },
    ],
    menu: [
      { op: 'click', name: 'Menu' },
      { op: 'click', name: 'Open', timeoutMs: 500 },
      { op: 'waitFor', name: '123' },
    ],
    files: [
      { op: 'click', name: 'Reports' },
      { op: 'waitFor', name: 'April.csv' },
    ],
    toggle: [
      { op: 'click', name: 'Notifications', expect: { value: 'false' } },
      { op: 'waitFor', text: 'true' },
    ],
    browser: [
      { op: 'click', name: 'Read' },
      { op: 'waitFor', name: '456' },
    ],
  };
  for (let iteration = -1; iteration < 12; iteration++) {
    await host.resetFixture();
    for (const [name, test] of Object.entries({
      form: async () => {
        const {
          controls: [input, save],
        } = await read('w-form');
        await run({ op: 'setValue', ref: input.ref, text: 'Ada' });
        await click(save);
        assert.equal((await read('w-form')).controls[1].name, 'Ada');
      },
      menu: async () => {
        await click((await read('w-menu')).controls[0]);
        await click((await read('w-menu')).controls[1]);
        assert.equal((await read('w-menu')).controls[1].name, '123');
      },
      multi: async () => {
        const { snapshots } = await run({ op: 'snapshot', windowIds: ['w-menu', 'w-form', 'w-files'] });
        assert.deepEqual(
          snapshots.map((s) => s.windowId),
          ['w-menu', 'w-form', 'w-files'],
        );
      },
      files: async () => {
        await click((await read('w-files')).controls[0]);
        assert.equal((await read('w-files')).controls[1].name, 'April.csv');
      },
      toggle: async () => {
        const c = (await read('w-settings')).controls[0];
        await click(c);
        assert.notEqual((await read('w-settings')).controls[0].value, c.value);
      },
      browser: async () => {
        await click((await read('w-browser')).controls[0]);
        assert.equal((await read('w-browser')).controls[0].name, '456');
      },
    })) {
      const first = calls,
        start = performance.now();
      if (baseline || name === 'multi') await test();
      else {
        const steps = plans[name].map((s) => ({
          ...s,
          windowId: name === 'toggle' ? 'w-settings' : 'w-' + name,
        }));
        const result = await run({ op: 'flow', steps });
        assert.equal(result.completed, steps.length);
        assert.equal(result.ok, true);
        const last = steps.at(-1);
        assert(result.snapshot.controls.some((c) => (last.name ? last.name === c.name : last.text === c.value)));
      }
      if (iteration >= 0)
        (tasks[name] ??= { ms: [], calls: calls - first, failures: 0 }).ms.push(performance.now() - start);
    }
  }
  for (const task of Object.values(tasks)) {
    task.p50 = +task.ms.sort((a, b) => a - b)[5].toFixed(2);
    delete task.ms;
  }
  let snapshot = await read('w-large');
  const stats = {};
  for (const op of ['read', 'click', 'type', 'batch', 'screenshot']) {
    const times = [];
    let size = 0;
    for (let i = -3; i < N; i++) {
      const [a, b] = snapshot.controls;
      const start = performance.now(),
        bytes = wire;
      if (op === 'read') snapshot = await read('w-large');
      if (op === 'click') await click(a);
      if (op === 'type') await run({ op: 'setValue', ref: b.ref, text: 'Test ' + i });
      if (op === 'batch') {
        const reply = await run({
          op: 'batch',
          steps: [
            { op: 'click', ref: a.ref },
            { op: 'snapshot', windowId: 'w-large' },
          ],
        });
        snapshot = reply.results.at(-1);
        assert.equal(snapshot.controls[0].name, String(N + 3 + i + 4));
      }
      if (op === 'screenshot') assert((await run({ op: 'visual', action: 'photo' })).jpeg?.length);
      if (i >= 0) {
        times.push(performance.now() - start);
        size += wire - bytes;
      }
    }
    times.sort((a, b) => a - b);
    const p = (n) => +times[Math.ceil(n * N) - 1].toFixed(2);
    stats[op] = { p50: p(0.5), p95: p(0.95), bytes: Math.round(size / N) };
    console.error(route, op, stats[op]);
  }
  results[route] = { tasks, stats };
}

try {
  const browser = await launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    pipe: true,
    timeout: 12000,
  });
  cleanup.push(() => browser.close());
  const host = await fixtures(browser);
  const local = new LocalDesktop(host, root);
  await exercise('local', (req) => local.run(req), host);
  const remote = await fixtures(browser);
  await exercise('turn', await relay(browser, remote), remote);
  console.log(JSON.stringify({ N, results }, null, 2));
} finally {
  for (const stop of cleanup.reverse()) await stop();
}
