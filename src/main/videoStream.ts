function base64(bytes:Uint8Array){
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
import type { VisualRequest } from '../shared/extra';

// Consent lasts only for the current screen share. No disk writes on the shared computer.
// One outstanding pull bounds both traffic and the host's memory on slow links.
const CHUNK = 192 * 1024;
const MAX_QUEUED = 3 * 1024 * 1024;
type Stream = {
  id: string; queue: Uint8Array[]; bytes: number; index: number;
  epoch:number; held?:boolean; retry?:boolean;
  last?:{index:number;data:string;done:boolean};
  started: boolean; stopping: boolean; ended: boolean; requestedStop?: boolean;
  wake?: () => void; watchdog?: NodeJS.Timeout; limit?: NodeJS.Timeout;
};

export class VideoStream {
  private armed = false;
  private stream?: Stream;
  constructor(private signal: (action: 'start' | 'start-mp4' | 'stop' | 'reset' | 'finished', id: string) => void,
              private changed: () => void) {}
  get allowed() { return this.armed; }
  // Keep the indicator until the final bytes have drained. This also avoids
  // briefly telling the helper that recording permission has been revoked.
  get recording() { return !!this.stream; }

  // Keep the same encoder and one-hour limit. The helper may have lost the
  // response to its last pull when control changed, so keep just that chunk.
  handoff(held:boolean) {
    const s=this.stream;
    if(!s)return;
    if(!s.started || s.ended || s.stopping){this.reset();return;}
    s.held=held;
    if(held){
      s.epoch++;
      clearTimeout(s.watchdog);
      s.wake?.();
    } else {
      s.retry=true;
      this.watch(s);
    }
  }
  allow(on: boolean) {
    if (!on) return this.reset();
    if (this.stream) throw Error('Already recording.');
    this.armed = true;
  }
  reset() { this.release(false); }
  private release(keepConsent: boolean) {
    this.armed = keepConsent;
    const s = this.stream;
    this.stream = undefined;
    if (!s) return;
    clearTimeout(s.limit);
    clearTimeout(s.watchdog);
    s.wake?.();
    this.signal(keepConsent ? 'finished' : 'reset', s.id);
    this.changed();
  }
  private watch(s: Stream, ms=15000) {
    clearTimeout(s.watchdog);
    s.watchdog = setTimeout(() => { if (s === this.stream) this.reset(); }, ms);
  }
  private finish(s: Stream) {
    if (s.stopping || s.ended) return;
    if (s.held) { this.reset(); return; }
    s.stopping = true;
    this.signal('stop', s.id);
  }
  // Only the local screen renderer can produce data or acknowledge startup.
  push(id: string, data: unknown) {
    const s = this.stream;
    if (!s || id !== s.id || s.ended) return false;
    if (data === 'started' && !s.started) s.started = true;
    else if (data === 'done' && s.started) {
      s.ended = true;
      clearTimeout(s.limit);
      this.changed();
    } else if (s.started && data instanceof Uint8Array && data.length && data.length+s.bytes <= MAX_QUEUED) {
      s.bytes += data.length;
      for (let i=0; i<data.length; i+=CHUNK) s.queue.push(new Uint8Array(data.subarray(i,i+CHUNK)));
    } else { this.reset(); return false; }
    s.wake?.();
    return true;
  }
  private async wait(s: Stream) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => s.wake?.(), 4000);
      s.wake = () => { clearTimeout(timer); s.wake = undefined; resolve(); };
    });
    if (s !== this.stream) throw Error('Recording stopped or interrupted.');
  }
  async run(req: VisualRequest) {
    if (req.action === 'beginVideo') {
      if (this.stream) throw Error('A recording is already active.');
      if (!this.armed) throw Error('Ask the owner to turn on Allow recording under Share screens.');
      this.armed = false;
      const s: Stream = { id:crypto.randomUUID().replaceAll('-',''), queue:[], bytes:0, index:0, epoch:0,
        started:false, stopping:false, ended:false };
      this.stream = s;
      this.watch(s);
      s.limit = setTimeout(() => this.finish(s), 3600_000);
      this.changed();
      this.signal(req.format==='mp4'?'start-mp4':'start', s.id);
      if (!s.started) await this.wait(s);
      if (!s.started || s !== this.stream) { if (s === this.stream) this.reset(); throw Error('Could not start recording.'); }
      return {frame:s.id};
    }
    const s = this.stream;
    if (!s || req.frame !== s.id || !s.started || s.held) throw Error('Recording stopped or interrupted.');
    if (req.action === 'endVideo') {
      // A timeout or failed encoder must never be mistaken for a normal stop.
      if (!s.ended && !s.stopping) s.requestedStop = true;
      this.finish(s);
      return {ok:true};
    }
    if (req.action !== 'readVideo' || s.wake) throw Error('Out of order video request.');
    if (s.retry && s.last && req.index===s.last.index) {
      s.retry=false;
      return s.last;
    }
    if (s.index !== req.index) throw Error('Out of order video request.');
    s.retry=false;
    this.watch(s);
    const epoch=s.epoch;
    if (!s.queue.length && !s.ended) await this.wait(s);
    if (s.held || epoch!==s.epoch || s!==this.stream) throw Error('Recording paused.');
    s.index++;
    const bytes = s.queue.shift();
    s.bytes -= bytes?.length ?? 0;
    const done = s.ended && !s.queue.length;
    // Only retain permission after draining a clean, explicitly stopped stream.
    // Revocation clears this.stream and invalidates all in-flight reads.
    if (done) this.release(s.requestedStop === true);
    return s.last={index:s.index-1, done, data:bytes?base64(bytes):''};
  }
}
