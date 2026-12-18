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

test('agent handoff requires a supported host and a confirmed private turn, never resumes remotely', async (t) => {
  const legacy=fixture(t);
  legacy.send(legacy.welcome);
  const request={kind:'session',handoff:true} as const;
  await assert.rejects(legacy.peer.handle(request),/Take control/);
  assert.equal(legacy.sent.length,1);
  const {peer,send,welcome,sent}=fixture(t);
  send({...welcome,handoff:1});
  const pending=peer.handle(request);
  assert.equal(sent.at(-1)?.t,'handoff');
  const turn=crypto.randomUUID();
  send({t:'control',turn,local:true});
  assert.equal(((await pending) as any).stage,'owner-control');
  assert.equal(((await peer.handle(request)) as any).stage,'owner-control');
  await assert.rejects(peer.handle({kind:'engine',request:{op:'windows'}}));
  assert.equal(sent.length,2);
  const returned=crypto.randomUUID();
  send({t:'control',turn:returned,local:false});
  const second=peer.handle(request);
  assert.deepEqual(sent.at(-1),{t:'handoff',turn:returned});
  peer.stop();
  await assert.rejects(second,/unconfirmed/);
});
test('one repair request pauses work and accepts one matching result without storing the reason',async t=>{
  const {peer,send,welcome,sent,history}=fixture(t);
  send({...welcome,handoff:1,grants:{terminal:true}});
  const request={kind:'session',handoff:true,repair:'flush-dns',reason:'Private reason'} as const;
  await assert.rejects(peer.handle({...request,repair:'other'}));
  const pending=peer.handle(request);
  const turn=crypto.randomUUID(),ticket=sent.at(-1)?.ticket;
  send({t:'control',turn,local:true});
  assert.equal((await pending as any).repair.result,'requested');
  send({t:'repair',turn,ticket:'bad',repair:'flush-dns',result:'done'});
  assert.equal((await peer.handle({kind:'session'}) as any).repair.result,'requested');
  send({t:'repair',turn,ticket,repair:'flush-dns',result:'declined'});
  send({t:'repair',turn,ticket,repair:'flush-dns',result:'done'});
  assert.equal((await peer.handle({kind:'session'}) as any).repair.result,'declined');
  const log=JSON.stringify(history.read(history.current!));
  assert.match(log,/flush-dns/);
  assert.doesNotMatch(log,/Private reason/);
});

test('the repair receipt uses a known exit summary and never logs arbitrary peer text',async t=>{
  const {peer,send,welcome,sent,history}=fixture(t);
  send({...welcome,handoff:1,grants:{terminal:true}});
  const pending=peer.handle({kind:'session',handoff:true,repair:'check-disk',reason:'Check volume'});
  const turn=crypto.randomUUID(),ticket=sent.at(-1)?.ticket;
  send({t:'control',turn,local:true});
  await pending;
  send({t:'repair',turn,ticket,repair:'check-disk',result:'done',output:'untrusted text'});
  const status=(await peer.handle({kind:'session'}) as any).repair;
  assert.equal(status.exitCode,0);
  assert.match(status.output,/disk verification/);
  const log=JSON.stringify(history.read(history.current!));
  assert.match(log,/disk verification/);
  assert.doesNotMatch(log,/untrusted text/);
});

test('an admin command reaches the owner verbatim and its real result comes back once',async t=>{
  const {peer,send,welcome}=fixture(t);
  const request={kind:'session',handoff:true,repair:'command',command:'Restart-Service -Name Spooler',reason:'Print queue stuck'} as const;
  send({...welcome,handoff:1,grants:{terminal:true}});
  await assert.rejects(peer.handle(request),/0\.6\.5/);
  await assert.rejects(peer.handle({...request,command:undefined}));
  await assert.rejects(peer.handle({...request,repair:'flush-dns'}));
  peer.stop();
  const next=fixture(t);
  next.send({...next.welcome,handoff:1,admin:1,grants:{terminal:true}});
  const pending=next.peer.handle(request);
  const handoff=next.sent.at(-1)!,turn=crypto.randomUUID();
  assert.equal(handoff.command,'Restart-Service -Name Spooler');
  next.send({t:'control',turn,local:true});
  await pending;
  await assert.rejects(next.peer.handle(request));
  next.send({t:'repair',turn,ticket:handoff.ticket,repair:'command',result:'done',exitCode:1,output:'Access denied\r\n'});
  next.send({t:'repair',turn,ticket:handoff.ticket,repair:'command',result:'done',exitCode:0,output:'replayed'});
  const status=(await next.peer.handle({kind:'session'}) as any).repair;
  assert.deepEqual([status.result,status.exitCode,status.output,status.command],['done',1,'Access denied\n','Restart-Service -Name Spooler']);
  const log=JSON.stringify(next.history.read(next.history.current!));
  assert.match(log,/Admin command · owner approved · exit 1 · Restart-Service/);
  assert.doesNotMatch(log,/replayed|Print queue stuck/);
});

test('a late handoff acknowledgement still records the owner decision once',async t=>{
  const {peer,send,welcome,sent}=fixture(t);
  send({...welcome,handoff:1,admin:1,grants:{terminal:true}});
  const request={kind:'session',handoff:true,repair:'command',command:'whoami',reason:'Check account'} as const;
  await assert.rejects(peer.handle(request),/not confirmed yet/);
  const ticket=sent.at(-1)!.ticket,turn=crypto.randomUUID();
  assert.equal((await peer.handle({kind:'session'}) as any).repair.result,'unconfirmed');
  await assert.rejects(peer.handle(request),/still with the owner/);
  send({t:'control',turn,local:true});
  send({t:'repair',turn,ticket,repair:'command',result:'done',exitCode:0,output:'host\\owner'});
  const status=(await peer.handle({kind:'session'}) as any).repair;
  assert.deepEqual([status.result,status.output],['done','host\\owner']);
});
