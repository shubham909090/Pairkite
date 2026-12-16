// Cut traffic at our test relay only. Keep the UDP socket bound and drop
// packets instead of queueing them. The real WebRTC stack decides what survives.
import assert from 'node:assert/strict';

export function isolateRelay(turn) {
  const [socket] = turn.network.sockets;
  const [forward] = socket.listeners('message');
  assert.equal(typeof forward, 'function');
  let dropped = 0;
  const discard = () => { ++dropped; };
  socket.off('message', forward);
  socket.on('message', discard);
  return () => {
    socket.off('message', discard);
    socket.on('message', forward);
    assert.ok(dropped > 0, 'Outage never dropped a packet');
  };
}
