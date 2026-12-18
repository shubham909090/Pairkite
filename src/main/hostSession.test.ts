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

test('only one terminal command runs at a time', async () => {
  let running = 0;
  let maxRunning = 0;
  const { session } = setup(async () => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return { ok: true };
  });
  session.start('Sam', { terminal: true });
  await Promise.all(['a','b','c'].map(command => session.handle({ op: 'terminal', command })));
  assert.equal(maxRunning, 1);
});

test('dropping terminalSession is a reduction: in-flight and queued work is cancelled', async () => {
  for (const next of [{ terminal: true }, { terminal: true, terminalSession: false }, { terminal: true, terminalSession: 'yes' }]) {
    let release!: () => void;
    const { session, calls, closed } = setup(
      () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
    );
    assert.deepEqual(session.start('Sam', { terminal: true, terminalSession: true }), {
      view: false,
      interact: false,
      terminal: true,
      terminalSession: true,
    });
    const running = session.handle({ op: 'terminal', command: 'sleep 9' });
    const queued = session.handle({ op: 'terminal', command: 'ls' });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(session.setGrants(next), { view: false, interact: false, terminal: true });
    release();
    const [a, b] = await Promise.all([running, queued]);
    assert.equal(a.ok, false);
    assert.match((a as { error: string }).error, /changed permissions/);
    assert.equal(b.ok, false);
    assert.equal(calls.length, 1, 'the queued command never reached the engine');
    assert.equal(closed(), 1, 'the engine was closed');
    assert.equal(session.isActive, true);
    // Terminal itself is still allowed for new work.
    const after = session.handle({ op: 'terminal', command: 'pwd' });
    await new Promise((r) => setTimeout(r, 0));
    release();
    assert.equal((await after).ok, true);
  }
});

test('adding or keeping terminalSession does not cancel work', async () => {
  let release!: () => void;
  const { session, closed } = setup(() => new Promise((resolve) => (release = () => resolve({ ok: true }))));
  session.start('Sam', { terminal: true });
  const running = session.handle({ op: 'terminal', command: 'ls' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(session.setGrants({ terminal: true, terminalSession: true }).terminalSession, true);
  session.setGrants({ terminal: true, terminalSession: true });
  release();
  assert.equal((await running).ok, true);
  assert.equal(closed(), 0);
});

test('terminalSession without terminal is ignored', () => {
  const { session } = setup();
  assert.deepEqual(session.start('Sam', { view: true, terminalSession: true }), { view: true, interact: false, terminal: false });
});

test('pausing for a connection drop stops running work, refuses new work, keeps grants; resume runs again', async () => {
  let release!: () => void;
  let block = true;
  const { session, calls, closed } = setup(() =>
    block ? new Promise((resolve) => (release = () => resolve({ ok: true }))) : Promise.resolve({ ok: true }),
  );
  session.start('Sam', { view: true, terminal: true, terminalSession: true });
  const running = session.handle({ op: 'terminal', command: 'make' });
  const concurrent = session.handle({ op: 'windows' });
  const queued = session.handle({ op: 'terminal', command: 'later' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(session.pause(), true);
  assert.equal(session.pause(), false, 'already paused');
  assert.equal(closed(), 1, 'engine closed at once');
  assert.match((await running as { error: string }).error, /interrupted while this was running/);
  assert.equal((await concurrent).ok, false);
  assert.equal((await queued).ok, false);
  release();
  assert.equal(session.isActive, true);
  assert.equal(session.isPaused, true);
  assert.deepEqual(session.currentGrants, { view: true, interact: false, terminal: true, terminalSession: true });
  const refused = await session.handle({ op: 'windows' });
  assert.deepEqual(refused, { ok: false, error: 'The connection was interrupted. Nothing was done.' });
  assert.equal(calls.length, 2, 'only the first terminal and the concurrent desktop request started');

  block = false;
  assert.deepEqual(session.resume(), { view: true, interact: false, terminal: true, terminalSession: true });
  assert.equal(session.isPaused, false);
  assert.equal((await session.handle({ op: 'windows' })).ok, true);
});

test('a paused session can still be narrowed or ended; resume after end throws', () => {
  const { session } = setup();
  session.start('Sam', { view: true, interact: true });
  session.pause();
  assert.deepEqual(session.setGrants({ view: true }), { view: true, interact: false, terminal: false });
  session.end();
  assert.equal(session.isPaused, false);
  assert.equal(session.pause(), false);
  assert.throws(() => session.resume(), /No active session/);
});

test('a pending shell prompt cannot stall Windows or Mac desktop reads', async () => {
  let finish!: () => void;
  const { session } = setup(async req => {
    if ((req as {op: string}).op === 'terminal') await new Promise<void>(resolve => { finish = resolve; });
    return { ok: true };
  });
  session.start('Sam', { view: true, terminal: true });
  const command = session.handle({op: 'terminal', command: 'echo test'});
  await new Promise(resolve => setImmediate(resolve));
  const completed: boolean[] = [];
  const reads = ['one','two'].map(windowId =>
    session.handle({op: 'snapshot', windowId}).then(r => completed.push(r.ok)));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(completed, [true, true]);
  finish();
  await Promise.all([command, ...reads]);
});

test('all navigation requires app control, even with session terminal access', async () => {
  const {session,calls}=setup();
  session.start('Sam',{view:true,terminal:true,terminalSession:true});
  for (const request of [{op:'press',windowId:'w1',key:'escape'},{op:'scroll',direction:'up',ref:'r'},{op:'rightClick',ref:'r'},{op:'launch',app:'Calculator'},{op:'surface',surface:'taskbar'}]) {
    assert.equal((await session.handle(request)).ok,false);
  }
  assert.equal(calls.length,0);
});

test('a sequence validates before dispatch, obeys the input queue and stops immediately on error', async () => {
  const {session,calls}=setup(async req=>(req as {op:string}).op==='click'
    ? {ok:false,error:{code:'STALE_REF',message:'Stale'}}
    : {ok:true});
  const press={op:'press',windowId:'w-1',key:'enter'};
  session.start('Sam',{view:true});
  assert.equal((await session.handle({op:'batch',steps:[press]})).ok,false);
  session.setGrants({interact:true,terminal:true});
  for(const steps of [[],Array(13).fill(press),[press,{op:'batch',steps:[press]}],
    [press,{op:'terminal',command:'pwd'}],[press,{op:'press'}],[{op:'windows'},press]]) {
    assert.equal((await session.handle({op:'batch',steps})).ok,false);
  }
  assert.equal(calls.length,0);
  const stopped=await session.handle({op:'batch',steps:[press,{op:'click',ref:'@abc:e3'},press]});
  assert.ok(!stopped.ok && stopped.error.includes('Step 2'));
  assert.deepEqual(calls,[{...press,key:'return'},{op:'click',ref:'@abc:e3'}]);
});

test('owner takeover cancels the in-flight sequence and does not replay it on handback',async()=>{
  const {session,calls}=setup(async()=>new Promise(()=>{}));
  session.start('Sam',{interact:true});
  const press={op:'press',windowId:'w-1',key:'tab'};
  const reply=session.handle({op:'batch',steps:[press,press]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  session.takeControl(true);
  session.takeControl(false);
  assert.equal((await reply).ok,false);
  assert.equal(calls.length,1);
});

test('waitFor retries the observation only and stops on first match',async()=>{
  let reads=0;
  const {session,calls}=setup(async r=>(r as {op:string}).op==='snapshot' ?
    {ok:true,controls:++reads===2?[{name:'Reviewed'}]:[]} : {ok:true});
  session.start('Pat',{interact:true});
  const click={op:'click',ref:'@abc:e1'};
  const read={op:'snapshot',windowId:'w-1'};
  assert.equal((await session.handle({op:'batch',steps:[click],waitFor:'Reviewed'})).ok,false);
  assert.equal(calls.length,0);
  const reply=await session.handle({op:'batch',steps:[click,read],waitFor:'Reviewed'});
  assert.ok(reply.ok && (reply.result as {observed:boolean}).observed);
  assert.deepEqual(calls,[click,{...read,query:'Reviewed'},{...read,query:'Reviewed'}]);
});

for (const delivery of ['unknown','delivery_uncertain']) test(delivery+' prevents any later step',async()=>{
  const {session,calls}=setup(async()=>({ok:true,delivery}));
  session.start('Pat',{interact:true});
  const click={op:'click',ref:'@abc:e1'};
  const reply=await session.handle({op:'batch',steps:[click,click]});
  assert.equal(reply.ok,false);
  assert.deepEqual(calls,[click]);
});

test('only owner handoffs retain capture, and removing view while held revokes it',()=>{
  let sharing=false;
  const session=new HostSession({
    onActivity:()=>{},createEngine:()=>{throw Error('unexpected input')},
    resetExtra:reason=>{if(reason===undefined)sharing=false;},
  });
  session.start('Sam',{view:true,terminal:true});
  sharing=true;
  session.takeControl(true);
  session.setGrants({view:true,terminal:false});
  session.takeControl(false);
  assert.ok(sharing);
  assert.equal(session.currentGrants.terminal,false);
  session.takeControl(true);
  session.setGrants({view:false});
  session.setGrants({view:true});
  session.takeControl(false);
  assert.equal(sharing,false);
  sharing=true;
  session.takeControl(true);
  session.pause();
  session.resume();
  session.takeControl(false);
  assert.equal(sharing,false);
  sharing=true;
  session.end();
  assert.equal(sharing,false);
});

test('an older helper cannot trigger a targeted photo after a private read',async()=>{
  let photos=0;
  let read:Record<string,unknown>={ok:true,ownerInputRequired:true,complete:true};
  const session=new HostSession({
    createEngine:()=>({run:async()=>read,close(){}}),
    extra:async()=>{photos++;return {ok:true};},onActivity:()=>{},
  });
  session.start('Sam',{view:true});
  const snapshot={op:'snapshot',windowId:'w-1'};
  const photo={op:'visual',action:'photo',windowId:'w-1'};
  await session.handle(snapshot);
  assert.equal((await session.handle(photo)).ok,false);
  read={ok:true,complete:false};
  await session.handle(snapshot);
  assert.equal((await session.handle(photo)).ok,false);
  session.takeControl(true);
  session.takeControl(false);
  assert.equal((await session.handle(photo)).ok,false,'handback cannot clear a protected window');
  session.pause();
  session.resume();
  assert.equal((await session.handle(photo)).ok,false,'recovery cannot clear a protected window');
  session.setGrants({view:false});
  session.setGrants({view:true});
  assert.equal((await session.handle(photo)).ok,false,'grant changes cannot clear a protected window');
  assert.equal(photos,0);
  assert.equal((await session.handle({...photo,windowId:'w-2'})).ok,true);
  assert.equal((await session.handle({op:'visual',action:'photo'})).ok,true);
  for(const incomplete of [{controls:[]},{identityUnproven:true},{omittedControls:1}]){
    read={ok:true,complete:true,controls:[{role:'button'}],...incomplete};
    await session.handle(snapshot);
    assert.equal((await session.handle(photo)).ok,false);
  }
  read={ok:true,complete:true,controls:[{role:'button'}]};
  await session.handle(snapshot);
  assert.equal((await session.handle(photo)).ok,true);
  await session.handle({...snapshot,query:'verification code'});
  assert.equal((await session.handle(photo)).ok,false);
  assert.equal(photos,3);
  session.end();
  session.start('Sam',{view:true});
  assert.equal((await session.handle(photo)).ok,true);
  session.end();
});

test('host preflights keyboard and focus batches even for older helpers',async()=>{
  const calls:unknown[]=[];
  const session=new HostSession({
    createEngine:()=>({
      run:async req=>{calls.push(req);return {ok:true};},
      windowForRef:ref=>ref==='@snap:e1'?'w-1':undefined,
      close(){},
    }),
    onActivity:()=>{},
  });
  session.start('Sam',{view:true,interact:true});
  await session.handle({op:'snapshot',windowId:'w-1'});
  const click={op:'click',ref:'@snap:e1'};
  for(const step of [{op:'press',key:'ctrl+2'},{op:'window',action:'focus'}]){
    const res=await session.handle({op:'batch',steps:[{...step,windowId:'w-1'},click]});
    assert.equal(res.ok,false);
    assert.match(!res.ok?res.error:'',/Nothing was sent/);
  }
  assert.equal(calls.length,1);
  assert.equal((await session.handle({op:'batch',steps:[{op:'press',key:'ctrl+2',windowId:'w-2'},click]})).ok,true);
  assert.equal(calls.length,3);
  session.end();
});
