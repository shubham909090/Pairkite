// Both WebKit and Chromium run this with their own build of the wire protocol.
// SDP travels through files in a private fixture directory. No public signaling or ICE servers.
import { FrameReader, frameMessage, sdpFingerprint, transcriptFor } from '../src/shared/protocol';
import { Recovery } from '../src/renderer/recovery';

const host = window.isHost;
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
  let started = false;
  function opened() {
    if (started) return;
    started = true;
    if (!host) write({ t: 'req', id: 1, request: { op: 'click', ref: '@abc:e1' } });
  }
  channel.onopen = opened;
  if (channel.readyState === 'open') opened();
  channel.onmessage = ({ data }) => {
    const msg = reader.push(data);
    if (!msg) return;
    if (msg.t === 'grants' && (msg.grants.interact || !msg.grants.view)) return fail('escalation');
    if (recovery.message(msg)) return;
    if (host && msg.t === 'req' && ++actions === 1) {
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
      send({ done: true, transcript, pauses, actions });
    } else if (host && msg.t === 'pong') {
      send({ done: true, transcript, pauses, actions });
    } else fail('unexpected message');
  };
}
if (host) {
  wire(pc.createDataChannel('zoop-test'));
  pc.createOffer().then(local).catch(fail);
} else pc.ondatachannel = ({ channel }) => wire(channel);
