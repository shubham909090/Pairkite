import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importRelay} from './relay';
import {peerOptions} from './network';

test('private relay file becomes ICE options without altering signaling',()=>{
  const servers=[{urls:['turn:relay.example:3478?transport=udp','turns:relay.example:443?transport=tcp'],username:'trial',credential:'example'}];
  for(const input of [servers,{iceServers:servers}]){
    assert.deepEqual(peerOptions({iceServers:importRelay(JSON.stringify(input))}).config?.iceServers,servers);
  }
  for(const input of [null,{}, {peerServer:{host:'bad'},iceServers:servers}, [{urls:'turn:relay'}], [{urls:'stun:relay'}],
    [{...servers[0],urls:'turn:bad@example.org'}],Array(9).fill(servers[0])]){
    assert.throws(()=>importRelay(JSON.stringify(input)));
  }
});
