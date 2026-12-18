// On an ordered link, a burst of SCTP fragments can delay unrelated input.
// Send one photo at a time in independently framed slices. Other commands
// can pass between them. No previous image, media path or disk cache.
import type { PeerMessage } from './protocol';
const SIZE = 12000;
const cancelled = (id: number): PeerMessage => ({
  t: 'res',
  id,
  response: { ok: false, error: 'Photo interrupted. Recheck screen sharing.' },
});
const boundary = (t: unknown) =>
  ['control', 'grants', 'sync', 'resync', 'handoff', 'bye', 'welcome', 'screen'].includes(String(t));
export class PhotoWire {
  // Leave fast paths alone. Pace only after an unusually slow photo.
  private paceUntil = 0;
  private pending?: { id: number; data: string; started: number };
  private offered?: number;
  private sending?: { id: number; timer?: ReturnType<typeof setTimeout> };
  constructor(
    private write: (m: PeerMessage) => void,
    private failed: () => void,
  ) {}
  clear(notify = false) {
    const job = this.sending;
    clearTimeout(job?.timer);
    this.sending = undefined;
    this.pending = undefined;
    this.offered = undefined;
    if (job && notify) this.write(cancelled(job.id));
  }
  receive(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    const m = raw as Record<string, unknown>;
    if (boundary(m.t)) this.clear(true);
    if (typeof m.id !== 'number') return raw;
    const req = m.request as Record<string, unknown> | undefined;
    if (
      m.t === 'req' &&
      m.photoSlices === 1 &&
      req?.op === 'visual' &&
      req.action === 'photo' &&
      this.offered === undefined &&
      !this.sending
    )
      this.offered = m.id;
    if (m.t === 'photoSlice') {
      const p = this.pending;
      if (!p || p.id !== m.id) return;
      if (
        typeof m.data !== 'string' ||
        m.offset !== p.data.length ||
        m.data.length !== SIZE ||
        p.data.length + SIZE > 800000
      ) {
        this.pending = undefined;
        return cancelled(m.id);
      }
      p.data += m.data;
      return;
    }
    if (m.t !== 'res') return raw;
    const p = this.pending;
    if (p?.id === m.id) {
      this.pending = undefined;
      if (performance.now() - p.started >= 250) this.paceUntil = performance.now() + 60000;
    }
    if (m.photoBytes === undefined) return raw;
    const response = m.response as Record<string, unknown> | undefined;
    const result = response?.result as Record<string, unknown> | undefined;
    if (
      !p ||
      p.id !== m.id ||
      !p.data ||
      response?.ok !== true ||
      typeof result?.data !== 'string' ||
      result.data.length > SIZE ||
      m.photoBytes !== p.data.length + result.data.length ||
      m.photoBytes > 800000
    )
      return cancelled(m.id);
    return { ...m, response: { ...response, result: { ...result, data: p.data + result.data } } };
  }
  send(m: PeerMessage) {
    if (boundary(m.t)) this.clear(true);
    if (m.t === 'req' && m.request?.op === 'visual' && m.request.action === 'photo' && !this.pending) {
      this.pending = { id: m.id, data: '', started: performance.now() };
      this.write(performance.now() < this.paceUntil ? Object.assign({}, m, { photoSlices: 1 }) : m);
      return;
    }
    if (m.t !== 'res' || this.offered !== m.id) return this.write(m);
    this.offered = undefined;
    const result = m.response.ok ? (m.response.result as Record<string, unknown>) : undefined;
    const data = result?.data;
    if (typeof data !== 'string' || data.length < 60000 || data.length > 800000) return this.write(m);
    const job = { id: m.id, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.sending = job;
    let offset = 0;
    const next = () => {
      if (job !== this.sending) return;
      try {
        if (data.length - offset <= SIZE) {
          this.sending = undefined;
          this.write(
            Object.assign({}, m, {
              photoBytes: data.length,
              response: { ok: true as const, result: { ...result, data: data.slice(offset) } },
            }),
          );
          return;
        }
        this.write({ t: 'photoSlice', id: m.id, offset, data: data.slice(offset, offset + SIZE) });
        offset += SIZE;
        job.timer = setTimeout(next, 4);
      } catch {
        this.clear();
        this.failed();
      }
    };
    next();
  }
}
