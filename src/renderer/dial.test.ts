import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import type {DataConnection} from 'peerjs';
import type {HarborApi} from '../preload/preload';
import {dial} from './dial';

function setup(role:'host'|'helper'){
  const conn=Object.assign(new EventEmitter(),{
    send:(s:string)=>direct.push(s),close:()=>{conn.emit('close')}
  });
  const direct:string[]=[],alt:string[]=[],received:string[]=[];
  const id='a'.repeat(32);
  let closed=0,started=0;
  let signal!: Parameters<HarborApi['internet']['listen']>[0];
  const channel=dial(conn as unknown as DataConnection,role,id,{
    start:async()=>{started++;return true},
    close:async()=>{closed++},write:async(_,data)=>{alt.push(data)},
    listen:fn=>{signal=fn;return ()=>{signal=()=>{}}}
  });
  channel.on('data',s=>received.push(s));
  return {channel,conn,alt,direct,received,started:()=>started,closed:()=>closed,
    ready:()=>signal({id,transcript:'verified'}),receive:(data:string)=>signal({id,data})};
}
test('a direct dial uses no fallback endpoint and never switches on later loss',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const a=setup('helper');
  a.conn.emit('open');
  t.mock.timers.tick(6000);
  a.channel.send('frame');
  a.conn.emit('close');
  assert.deepEqual(a.direct,['frame']);
  assert.equal(a.started(),0);
  assert.equal(a.channel.open,false);
});
test('a stalled helper chooses the ready alternate exactly once',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const a=setup('helper');
  t.mock.timers.tick(3800);
  assert.equal(a.started(),1);
  a.ready();
  a.conn.emit('open');
  a.conn.emit('data','stale');
  a.channel.send('hello');
  a.receive('welcome');
  assert.deepEqual(a.received,['welcome']);
  assert.deepEqual(a.alt,['hello']);
  assert.deepEqual(a.direct,[]);
  a.channel.close();a.channel.close();
  assert.equal(a.closed(),1);
});
test('host follows first application frame when both paths are ready',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const a=setup('host');
  t.mock.timers.tick(2600);
  a.ready();
  a.conn.emit('open');
  assert.equal(a.channel.open,false);
  a.conn.emit('data','hello');
  a.receive('late');
  a.channel.send('welcome');
  assert.deepEqual(a.received,['hello']);
  assert.deepEqual(a.direct,['welcome']);
  assert.equal(a.closed(),1);
  a.channel.close();
});
