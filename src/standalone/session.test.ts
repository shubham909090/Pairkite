import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { InviteKey } from '../main/auth';
import { History } from '../main/history';
import { createMcpHandler } from '../agent/mcpServer';
import type { Link } from '../renderer/link';
import { PeerSession } from './session';

function fixture(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'zoop-peer-'));
  const history = new History(dir);
  const { key } = InviteKey.generate();
  const events = new EventEmitter();
  const sent: Record<string, unknown>[] = [];
  const link = {
    conn: events,
    transcript: () => 'fixture',
    deadline: () => () => {},
    prioritizeCommand() {},
    send: (m: Record<string, unknown>) => sent.push(m),
    onClose: (cb: () => void) => events.on('close', cb),
    onMessage: (cb: () => void) => events.on('message', cb),
    onState: (cb: () => void) => events.on('state', cb),
    close() {
      events.emit('close');
    },
  };
  const peer = new PeerSession(link as unknown as Link, key, history, () => {});
  t.after(() => {
    peer.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  events.emit('open');
  const send = (m: object) => events.emit('message', m);
  const welcome = {
    t: 'welcome',
    name: 'Demo',
    grants: { view: true },
    screen: 'sharing',
    liveView: 1,
    proof: key.proof('host', 'fixture'),
  };
  return { peer, events, sent, history, send, welcome };
}
test('a bad host proof cannot expose an endpoint to remote actions or create history', async (t) => {
  const { peer, history, send, welcome, sent } = fixture(t);
  await assert.rejects(peer.handle({ kind: 'engine', request: { op: 'windows' } }));
  send({ ...welcome, proof: 'bad' });
  assert.equal(peer.approved, false);
  assert.equal(history.list().length, 0);
  assert.equal(sent.length, 1);
});
test('takeover discards in-flight work and resumes only with the new turn', async (t) => {
  const { peer, send, sent, welcome } = fixture(t);
  send(welcome);
  const work = peer.handle({ kind: 'engine', request: { op: 'status' } });
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.at(-1)?.t, 'req');
  send({ t: 'control', turn: crypto.randomUUID(), local: true });
  await assert.rejects(work, /changed/);
  const wait = peer.handle({ kind: 'session', waitMs: 2500 });
  const turn = crypto.randomUUID();
  send({ t: 'control', local: false, turn, screen: 'sharing' });
  assert.equal(((await wait) as any).stage, 'ready');
  const again = peer.handle({ kind: 'engine', request: { op: 'status' } });
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.at(-1)?.turn, turn);
  send({ t: 'res', id: sent.at(-1)?.id, response: { ok: true, result: 'ready' } });
  assert.equal(await again, 'ready');
  assert.equal(sent.filter((x) => x.t === 'req').length, 2);
});
test('watch refuses legacy hosts, drops revoked frames and never writes to history', async (t) => {
  const { peer, send, welcome, history } = fixture(t);
  send(welcome);
  const frame = peer.handle({ kind: 'watch' });
  send({ t: 'screen', state: 'off' });
  await assert.rejects(frame, /stopped/);
  await assert.rejects(peer.handle({ kind: 'watch' }), /Share screens/);
  assert.equal(history.read(history.current!).media.length, 0);
  const other = fixture(t);
  other.send({ ...other.welcome, liveView: undefined });
  await assert.rejects(other.peer.handle({ kind: 'watch' }), /Update/);
});
test('the local-only MCP bridge lists distinct names and refuses remote or terminal verbs', async () => {
  const handle = createMcpHandler(async () => ({ target: 'local' }), 'test', 'here');
  const response = (await handle({ method: 'tools/list', id: 1 })) as any;
  const names = response.result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(names.includes('here_session') && names.includes('here_batch'));
  assert.ok(names.every((s: string) => s.startsWith('here_')));
  for (const name of ['remote_click', 'here_terminal', 'here_shell', 'here_visual']) {
    const denied = (await handle({ method: 'tools/call', id: 2, params: { name } })) as any;
    assert.equal(denied.error.code, -32602);
  }
});
test('CLI watch requests audio only with negotiated support and a listener', async t=>{
  for(const supported of [false,true]){
    const {peer,send,welcome,sent,history}=fixture(t);
    send({...welcome,liveAudio:supported?1:undefined});
    for(const listen of [false,true,false]){
      const frame=peer.handle({kind:'watch',listen});
      const request=sent.at(-1)!;
      assert.equal(request.t,'watch');
      assert.equal(request.listen,listen&&supported?true:undefined);
      send({t:'watched',id:request.id,error:'busy'});
      assert.deepEqual(await frame,{error:'busy'});
    }
    assert.equal(history.read(history.current!).media.length,0);
  }
});
