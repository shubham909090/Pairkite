// Observe Chromium's actual selected ICE pair. Do not print addresses, credentials or SDP.
import assert from 'node:assert/strict';

export async function observeRoute(page, forceRelay) {
  await page.evaluate(force => {
    const connections = [];
    window.__qaConnections = connections;
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(Target, args) {
        if (force) args[0] = { ...args[0], iceTransportPolicy: 'relay' };
        const pc = new Target(...args);
        // State only. Never include ICE addresses, SDP or invite data.
        pc.addEventListener('iceconnectionstatechange', () => console.info('[route] ICE ' + pc.iceConnectionState));
        // A host receives the channel from the peer. QA can close just this
        // channel to simulate a transport that cannot survive an IP change.
        pc.addEventListener('datachannel', e => { window.__qaHostChannel = e.channel; });
        connections.push(pc);
        return pc;
      },
    });
  }, forceRelay);
}

export async function verifyRoute(page, expected) {
  const path = await page.evaluate(async () => {
    for (const pc of window.__qaConnections) {
      if (pc.connectionState !== 'connected') continue;
      const stats = await pc.getStats();
      const transport = [...stats.values()].find(s => s.type === 'transport' && s.selectedCandidatePairId);
      const pair = transport && stats.get(transport.selectedCandidatePairId);
      if (!pair || pair.state !== 'succeeded') continue;
      const candidate = stats.get(pair.localCandidateId);
      const remote = stats.get(pair.remoteCandidateId);
      return { local: candidate?.candidateType, remote: remote?.candidateType, protocol: candidate?.relayProtocol };
    }
  });
  assert.ok(path?.local && path.remote, 'no selected ICE pair');
  if (expected === 'direct') {
    assert.notEqual(path.local, 'relay');
    assert.notEqual(path.remote, 'relay');
  } else if (expected) {
    assert.equal(path.local, 'relay', 'test must use an actual TURN allocation');
    if (expected !== 'relay') assert.equal(path.protocol, expected);
  }
  console.log('[route] selected', path.local, path.remote, path.protocol ?? '');
}
