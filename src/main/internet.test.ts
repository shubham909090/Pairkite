import {test} from 'node:test';
import assert from 'node:assert/strict';
import {InviteKey,HostInvite} from './auth';
import {keys} from './internet';
test('fallback pins opposite endpoints and separates attempts, roles and invites',()=>{
  const {key,invite}=InviteKey.generate();
  const host=new HostInvite(key);
  const helper=InviteKey.fromInvite(invite);
  const nonce='fe'.repeat(16);
  const a=keys(host.internetSeed(nonce)!,'host'),b=keys(helper.internetSeed(nonce),'helper');
  assert.deepEqual(a.local,b.remote);
  assert.deepEqual(b.local,a.remote);
  assert.notDeepEqual(a.remote,a.local);
  assert.notDeepEqual(a.local,keys(key.internetSeed('aa'.repeat(16)),'host').local);
  assert.notDeepEqual(a.local,keys(InviteKey.generate().key.internetSeed(nonce),'host').local);
  assert.throws(()=>key.internetSeed('bad'));
  host.cancel();
  assert.equal(host.internetSeed(nonce),undefined);
});
