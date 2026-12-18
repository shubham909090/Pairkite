// Opt-in on each read. A single previous tree per direction bounds memory.
// Only transport bytes are reused. Every read still runs against live controls.
import type { PeerMessage } from './protocol';
type Row = Record<string, unknown>;
type Tree = { windowId: string; snapshotId: string; controls: Row[] };
type Cached = { seq: number; tree: Tree };
const obj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const scoped = (r: unknown, id: string) =>
  typeof r === 'string' && r.startsWith('@' + id + ':e') && /^:e\d{1,7}$/.test(r.slice(id.length + 1));
function same(c: Row, b: Row, id: string, old: string) {
  return (
    Object.keys(c).length === Object.keys(b).length &&
    Object.keys(c).every((k) =>
      k === 'ref'
        ? scoped(b.ref, old) && c.ref === '@' + id + (b.ref as string).slice(old.length + 1)
        : Object.hasOwn(b, k) && c[k] === b[k],
    )
  );
}
function unpack(m: Row) {
  if (!obj(m.response) || m.response.ok !== true) return;
  const r = m.response.result;
  if (!obj(r)) return;
  const v = Array.isArray(r.results) ? r.results.at(-1) : r;
  if (
    !obj(v) ||
    v.ok !== true ||
    v.ownerInputRequired ||
    v.identityUnproven ||
    typeof v.windowId !== 'string' ||
    typeof v.snapshotId !== 'string' ||
    !/^[a-zA-Z0-9_-]{3,64}$/.test(v.snapshotId) ||
    !Array.isArray(v.controls) ||
    v.controls.length < 16 ||
    v.controls.length > 600
  )
    return;
  return {
    tree: v as Tree,
    replace: (controls: unknown[]) => {
      const last = { ...v, controls };
      const result = Array.isArray(r.results) ? { ...r, results: [...r.results.slice(0, -1), last] } : last;
      return { ...m, response: { ...(m.response as Row), result } };
    },
  };
}
export class SnapshotWire {
  private seq = 0;
  private tx?: Cached;
  private rx?: Cached;
  private incoming = new Map<number, number>();
  private outgoing = new Set<number>();
  clear() {
    this.tx = this.rx = undefined;
    this.incoming.clear();
    this.outgoing.clear();
  }
  private boundary(m: Row) {
    if (['control', 'grants', 'resync', 'sync', 'handoff', 'end', 'bye', 'welcome'].includes(String(m.t)))
      this.clear();
  }
  send(m: PeerMessage): PeerMessage {
    this.boundary(m);
    if (
      m.t === 'req' &&
      (m.request?.op === 'snapshot' ||
        (m.request?.op === 'batch' && m.request.steps.at(-1)?.op === 'snapshot')) &&
      this.outgoing.size < 32
    ) {
      this.outgoing.add(m.id);
      return Object.assign({}, m, { treeBase: this.rx?.seq ?? 0 });
    }
    if (m.t !== 'res' || !this.incoming.has(m.id)) return m;
    const base = this.incoming.get(m.id);
    this.incoming.delete(m.id);
    const packet = unpack(m),
      prev = this.tx;
    this.tx = undefined;
    if (!packet || !packet.tree.controls.every(obj) || JSON.stringify(packet.tree.controls).length > 262144)
      return m;
    const { tree } = packet;
    const seq = ++this.seq;
    this.tx = { tree: { ...tree, controls: tree.controls.map((c) => ({ ...c })) }, seq };
    if (prev && prev.seq === base && tree.windowId === prev.tree.windowId) {
      const rows = tree.controls.map((c, i) =>
        prev.tree.controls[i] && same(c, prev.tree.controls[i], tree.snapshotId, prev.tree.snapshotId) ? null : c,
      );
      if (rows.includes(null))
        return Object.assign(packet.replace(rows), { treeSeq: seq, treeBase: base }) as unknown as PeerMessage;
    }
    return Object.assign({}, m, { treeSeq: seq, treeBase: 0 });
  }
  receive(m: unknown): unknown {
    if (!obj(m)) return m;
    this.boundary(m);
    if (typeof m.id !== 'number') return m;
    if (
      m.t === 'req' &&
      typeof m.treeBase === 'number' &&
      Number.isSafeInteger(m.treeBase) &&
      this.incoming.size < 32
    ) {
      this.incoming.set(m.id, m.treeBase);
    }
    if (m.t !== 'res') return m;
    const fail = {
      t: 'res',
      id: m.id,
      response: { ok: false, error: 'Snapshot base changed. Read again. Do not replay input.' },
    };
    if (!this.outgoing.delete(m.id)) return m.treeSeq === undefined ? m : fail;
    const packet = unpack(m),
      prev = this.rx;
    this.rx = undefined;
    if (m.treeSeq === undefined) return m;
    if (!packet || typeof m.treeSeq !== 'number' || !Number.isSafeInteger(m.treeSeq) || m.treeSeq <= 0)
      return fail;
    const { tree } = packet;
    if (m.treeBase !== 0 && (!prev || prev.seq !== m.treeBase || prev.tree.windowId !== tree.windowId))
      return fail;
    const controls: Row[] = [];
    for (const row of tree.controls) {
      if (obj(row)) {
        controls.push(row);
        continue;
      }
      const c = prev?.tree.controls[controls.length];
      if (row !== null || !prev || !m.treeBase || !c || ('ref' in c && !scoped(c.ref, prev.tree.snapshotId)))
        return fail;
      controls.push(
        'ref' in c
          ? { ...c, ref: '@' + tree.snapshotId + (c.ref as string).slice(prev.tree.snapshotId.length + 1) }
          : { ...c },
      );
    }
    if (JSON.stringify(controls).length > 262144) return fail;
    this.rx = { seq: m.treeSeq, tree: { ...tree, controls: controls.map((c) => ({ ...c })) } };
    return packet.replace(controls);
  }
}
