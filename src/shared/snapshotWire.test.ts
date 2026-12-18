import test from 'node:test';
import assert from 'node:assert/strict';
import { SnapshotWire } from './snapshotWire';
import type { PeerMessage } from './protocol';
const request = (id: number): PeerMessage => ({ t: 'req', id, request: { op: 'snapshot', windowId: 'w-a' } });
const response = (id: number, ownerInputRequired = false): PeerMessage => ({
  t: 'res',
  id,
  response: {
    ok: true,
    result: {
      ok: true,
      windowId: 'w-a',
      snapshotId: 'snap' + id,
      ownerInputRequired,
      controls: Array.from({ length: 50 }, (_, i) => ({
        name: i === 2 ? String(id) : 'button',
        ref: '@snap' + id + ':e' + i,
      })),
    },
  },
});
test('delta reconstructs new ids exactly. Old peers and revocation always get full reads', () => {
  const client = new SnapshotWire(),
    host = new SnapshotWire();
  const round = (id: number, privateInput = false) => {
    host.receive(client.send(request(id)));
    const out = host.send(response(id, privateInput));
    const decoded = client.receive(out) as any;
    assert.deepEqual(decoded.response, (response(id, privateInput) as any).response);
    return JSON.stringify(out).length;
  };
  const full = round(1);
  assert(round(2) < full / 2);
  client.receive(host.send({ t: 'control', local: true, turn: 't' }));
  assert.equal(round(3), full);
  round(4, true);
  assert.equal(round(5), full);
  host.receive(request(6));
  assert.deepEqual(host.send(response(6)), response(6));
});
test('crossed reads use full snapshots. Invalid bases fail closed', () => {
  const h = new SnapshotWire(),
    c = new SnapshotWire();
  h.receive(c.send(request(1)));
  c.receive(h.send(response(1)));
  h.receive(c.send(request(2)));
  h.receive(c.send(request(3)));
  const broken = { ...h.send(response(3)), treeBase: 77 };
  assert.equal((c.receive(broken) as any).response.ok, false);
  const out = h.send(response(2));
  assert.equal((out as any).treeBase, 0);
  assert.deepEqual((c.receive(out) as any).response, (response(2) as any).response);
});
test('late compressed replies after an interruption never leak null rows', () => {
  const h = new SnapshotWire(),
    c = new SnapshotWire();
  h.receive(c.send(request(1)));
  c.receive(h.send(response(1)));
  h.receive(c.send(request(2)));
  const late = h.send(response(2));
  c.clear();
  assert.equal((c.receive(late) as any).response.ok, false);
});
