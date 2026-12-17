// Both WebKit and Chromium run this with their own build of the wire protocol.
// SDP travels through files in a private fixture directory. No public signaling or ICE servers.
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { parseEngineRequest, FrameReader, frameMessage, sdpFingerprint, transcriptFor } from '../src/shared/protocol';
import { Recovery } from '../src/renderer/recovery';

import { WatchHost, watchJPEG } from '../src/shared/watch';
const host = window.isHost;
// Test-only key in the isolated harness. Real keys stay in their native process.
const proof=role=>bytesToHex(hmac(sha256,hexToBytes(window.fixtureKey),'proof:'+role+'\n'+transcript));
const ownerTurn='cef30c19-1240-4d9e-bd63-0635668283ce';
const nextTurn='c810e253-b52d-433e-93cb-41c636aa5075';
const pc = new RTCPeerConnection(window.rtcConfig);
const send = (value) => window.webkit.messageHandlers.result.postMessage(JSON.stringify(value));
const fail = (error) => send({ error: String(error?.name || error).slice(0, 60) });
window.onunhandledrejection = (e) => fail(e.reason);
window.onerror = () => fail('exception');
let transcript,
  actions = 0,
  pauses = 0,
  seq = 0;
async function local(description) {
  const complete = new Promise((resolve) => {
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') resolve();
    };
  });
  await pc.setLocalDescription(description);
  await Promise.race([complete, new Promise((resolve) => setTimeout(resolve, 3500))]);
  send({ description: pc.localDescription.toJSON() });
}
window.accept = async (description) => {
  await pc.setRemoteDescription(description);
  if (!host) await local(await pc.createAnswer());
  const own = sdpFingerprint(pc.localDescription.sdp);
  const peer = sdpFingerprint(pc.remoteDescription.sdp);
  transcript = host ? transcriptFor(own, peer) : transcriptFor(peer, own);
};
function wire(channel) {
  const reader = new FrameReader();
  const write = (m) => {
    for (const frame of frameMessage(m, ++seq)) channel.send(frame);
  };
  const recovery = new Recovery({
    role: host ? 'host' : 'helper',
    send: write,
    pause: () => pauses++,
    resume: async (grants) => (host ? { view: true, interact: false, terminal: false } : grants),
    giveUp: () => fail('timeout'),
    render: (state) => {
      if (!host && state === 'live') write({ t: 'ping' });
    },
  });
  let frames = 0, negotiated = false;
  // Two synthetic samples. The first pull is muted even on an audio-capable connection.
  const pcm = 'AQACAA==';
  const sound = window.canListen ? async listen => ({ sound: true, pcm: listen ? pcm : undefined }) : undefined;
  const source = new WatchHost(async width => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = 320;
    c.getContext('2d').fillRect(0, 0, width, 320);
    return c.toDataURL('image/jpeg').split(',')[1];
  }, () => false, sound);
  const inspect = () => write({ t: 'req', id: 3, request: { op: 'windows' } });
  let approved = false, started = false, held = false, inspected = false;
  function opened() {
    if (started) return;
    started = true;
    if (!host) write({ t:'hello', v:1, liveAudio:window.canListen?1:undefined, liveView:window.canWatch?1:undefined, proof:proof('helper'), name:'Fixture' });
  }
  channel.onopen = opened;
  if (channel.readyState === 'open') opened();
  channel.onmessage = ({ data }) => {
    const msg = reader.push(data);
    if (!msg) return;
    if (!approved) {
      if (host && msg.t === 'hello' && msg.v === 1 && msg.proof === proof('helper')) {
        approved=true;
        negotiated = window.canWatch && msg.liveView === 1;
        write({t:'welcome', liveAudio:negotiated && window.canListen && msg.liveAudio===1?1:undefined, liveView:negotiated?1:undefined, proof:proof('host'),name:'Fixture',grants:{view:true,interact:true,terminal:false}});
      } else if (!host && msg.t === 'welcome' && msg.proof === proof('host') && msg.grants.view && !msg.grants.terminal) {
        approved=true;
        negotiated = window.canWatch && msg.liveView === 1;
        if (window.canListen && msg.liveAudio !== 1) return fail('Audio negotiation failed');
        if (negotiated) write({ t: 'watch', id: 1, width: 960 });
        else inspect();
      } else fail('unapproved');
      return;
    }
    if (negotiated && !held && host && msg.t === 'watch') {
      if (msg.id !== frames + 1 || !!msg.listen !== (window.canListen && frames === 1)) return fail('Unexpected pull');
      frames++;
      source.answer(msg).then(write);
      return;
    }
    if (negotiated && !held && !host && msg.t === 'watched') {
      if (msg.id !== frames + 1 || !watchJPEG(msg.jpeg)) return fail('Missing JPEG');
      if (!!msg.sound !== window.canListen || msg.pcm !== (frames === 1 ? pcm : undefined)) return fail('Unexpected audio');
      frames++;
      if (window.canListen && frames === 1) {
        // Stay outside the host's 100 ms per-frame limit.
        setTimeout(() => write({ t: 'watch', id: 2, width: 960, listen: true }), 150);
      } else inspect();
      return;
    }
    if (host && msg.t === 'req') {
      if (held || (inspected && msg.turn !== nextTurn)) return fail('stale turn');
      msg.request=parseEngineRequest(msg.request);
    }
    if (msg.t === 'grants' && (msg.grants.interact || !msg.grants.view)) return fail('escalation');
    if (recovery.message(msg)) return;
    if (host && msg.t === 'req' && msg.id === 3 && msg.request.op === 'windows') {
      write({ t: 'res', id: 3, response: { ok: true, result: [{ windowId: 'w-1' }] } });
      write({ t: 'control', local: true, turn: ownerTurn, screen:'off' });
      held = true;
    } else if (!host && msg.t === 'res' && msg.id === 3 && msg.response.result[0].windowId === 'w-1') {
      inspected = true;
    } else if (!host && msg.t === 'control' && msg.local && msg.turn === ownerTurn && inspected) {
      held = true;
      write({ t: 'ping' });
    } else if (host && msg.t === 'ping' && held) {
      held = false;
      write({ t: 'control', local: false, turn: nextTurn });
    } else if (!host && msg.t === 'control' && !msg.local && held && msg.turn === nextTurn) {
      held = false;
      write({ t: 'req', id: 4, turn: msg.turn, request: { op: 'snapshot', windowId: 'w-1' } });
    } else if (host && !held && msg.t === 'req' && msg.id === 4 && msg.turn === nextTurn && msg.request.op === 'snapshot') {
      write({ t: 'res', id: 4, response: { ok: true, result: { ref: '@abc:e1' } } });
      inspected = true;
    } else if (!host && msg.t === 'res' && msg.id === 4 && !held) {
      write({ t: 'req', id: 1, turn: nextTurn, request: { op: 'click', ref: msg.response.result.ref } });
    } else if (host && inspected && !held && msg.t === 'req' && msg.turn === nextTurn && msg.request.ref === '@abc:e1' && ++actions === 1) {
      // Suppress the response and force resync over the actual DTLS channel.
      recovery.linkState('reconnecting');
      if (window.rtcConfig.iceTransportPolicy === 'relay') {
        send({ suspend: true });
        // Schedule the resync while the local relay is suspended. SCTP should
        // carry it once the relay returns, without replay at application level.
        setTimeout(() => recovery.linkState('live'), 650);
      } else recovery.linkState('live');
    } else if (host && msg.t === 'ping' && actions === 1 && recovery.state === 'live') {
      write({ t: 'res', id: 2, response: { ok: true, result: 'é'.repeat(100000) } });
    } else if (!host && msg.t === 'res' && msg.id === 2 && msg.response.result === 'é'.repeat(100000)) {
      write({ t: 'pong' });
      send({ done: true, transcript, pauses, actions, frames });
    } else if (host && msg.t === 'pong') {
      send({ done: true, transcript, pauses, actions, frames });
    } else fail('unexpected message');
  };
}
if (host) {
  wire(pc.createDataChannel('zoop-test'));
  pc.createOffer().then(local).catch(fail);
} else pc.ondatachannel = ({ channel }) => wire(channel);
