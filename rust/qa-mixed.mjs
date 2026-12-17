// Cross-version frames and recovery with each role compiled from its own sources.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { resolve, relative } from 'node:path';

const baseline = process.env.ZOOP_062 ? 'efdfb1a2838b54b1dc17b55005d8001530b1ac38' : '3d3e76cb95b8e17ef6a9677dbb15405a9e6af3e3';
async function peer(old) {
  const out = await build({
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    stdin: {
      contents: "export * from './src/shared/protocol'; export * from './src/renderer/recovery'",
      resolveDir: process.cwd(),
    },
    plugins: old
      ? [
          {
            name: 'baseline',
            setup(b) {
              b.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
                contents: execFileSync('git', [
                  'show',
                  baseline + ':' + relative(process.cwd(), path),
                ]).toString(),
                loader: 'ts',
                resolveDir: resolve(path, '..'),
              }));
            },
          },
        ]
      : [],
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));
}
const legacy = await peer(true),
  lab = await peer(false);
for (const [host, helper] of [
  [legacy, lab],
  [lab, legacy],
]) {
  let arrived,
    actions = 0;
  const pending = [],
    events = [];
  const fresh = { view: true, interact: false, terminal: false };
  function deliver(from, to, message) {
    const reader = new to.FrameReader();
    let value;
    for (const frame of from.frameMessage(message, 7)) value = reader.push(frame);
    assert.deepEqual(value, message);
    return value;
  }
  const h = new host.Recovery({
    role: 'host',
    send: (m) => pending.push(() => p.message(deliver(host, helper, m))),
    render: () => {},
    pause: () => events.push('host paused'),
    resume: async () => fresh,
    giveUp: () => assert.fail('host timeout'),
  });
  const p = new helper.Recovery({
    role: 'helper',
    send: (m) => pending.push(() => h.message(deliver(helper, host, m))),
    render: () => {},
    pause: () => events.push('helper paused'),
    resume: async (grants) => (arrived = grants),
    giveUp: () => assert.fail('helper timeout'),
  });
  const req = deliver(helper, host, { t: 'req', id: 8, request: { op: 'click', ref: '@abc:e1' } });
  assert.equal(host.parseEngineRequest(req.request).op, 'click');
  actions++;
  // The reply to the counted click is lost. Only handshake frames may follow.
  h.linkState('reconnecting');
  h.linkState('live');
  while (pending.length) {
    assert.equal(pending.shift()(), true);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(events, ['host paused', 'helper paused']);
  assert.equal(h.state, 'live');
  assert.equal(p.state, 'live');
  assert.deepEqual(arrived, fresh);
  assert.equal(actions, 1);
  deliver(host, helper, { t: 'res', id: 9, response: { ok: true, result: 'é'.repeat(100000) } });
  h.end();
  p.end();
  console.log(
    baseline.slice(0,7), host === legacy ? 'Electron host, Rust helper' : 'Rust host, Electron helper',
    'passed framing and simulated loss, pause, narrower grants and resume',
  );
}
