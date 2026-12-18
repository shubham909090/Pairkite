import type {dial} from './dial';
// A framed, JSON message link over a PeerJS data channel.
import type { DataConnection } from 'peerjs';
import {PhotoWire} from '../shared/photoWire';
import { SnapshotWire } from '../shared/snapshotWire';
import { FrameReader, type PeerMessage, frameMessage, sdpFingerprint, transcriptFor } from '../shared/protocol';

/**
 * Heartbeat: every tick each side sends a ping, and the other side answers with
 * a pong straight from its data handler. Misses are counted in our own ticks
 * rather than wall-clock time, so a throttled local timer never blames the peer.
 *
 * Recovery: after STALL_MISSES silent ticks, an ICE 'disconnected', or `suspect()`
 * (the OS reports offline) the link turns 'reconnecting' at once, so the session can
 * pause work. The same channel comes back only on liveness proof: any data from the
 * peer. Without it within RECOVERY_WAIT_MS the link closes for good (path death).
 * ICE 'failed' or 'closed' closes it immediately: PeerJS cannot restart ICE, so a
 * network switch that kills the path always needs a fresh connection and approval.
 */
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const STALL_MISSES = 2;
export const RECOVERY_WAIT_MS = 45_000;

export type LinkState = 'live' | 'reconnecting';

export class Link {
  private wire=new SnapshotWire();
  private photos=new PhotoWire(m=>this.write(m),()=>this.close());
  private reader = new FrameReader();
  private nextId = 1;
  private closed = false;
  private heard = false;
  private misses = 0;
  private stalled = false;
  private recovery: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private deadlines = new Set<ReturnType<typeof setTimeout>>();
  private messageHandler: (message: Record<string, unknown>) => void = () => {};
  private closeHandler: () => void = () => {};
  private stateHandler: (state: LinkState) => void = () => {};

  constructor(readonly conn: DataConnection | ReturnType<typeof dial>) {
    conn.on('data', (data) => {
      if (this.closed || typeof data !== 'string') return;
      this.heard = true;
      // Liveness proof: the peer reached us again over the same authenticated channel.
      if (this.stalled) this.resume();
      if (this.closed) return;
      try {
        const message = this.wire.receive(this.photos.receive(this.reader.push(data)));
        if (!message || typeof message !== 'object') return;
        const t = (message as { t?: unknown }).t;
        if (t === 'ping') this.send({ t: 'pong' });
        else if (t !== 'pong') this.messageHandler(message as Record<string, unknown>);
      } catch {
        this.close();
      }
    });
    const onGone = () => {
      if (this.closed) return;
      this.closed = true;
      this.stopHeartbeat();
      this.closeHandler();
    };
    conn.on('close', onGone);
    conn.on('error', onGone);
    conn.on('iceStateChanged', (state) => {
      // 'disconnected' can recover on its own; 'failed' and 'closed' cannot.
      if (state === 'failed' || state === 'closed') onGone();
      else if (state === 'disconnected') this.suspect();
      // ICE is back: ask for proof right away instead of waiting for the next tick.
      else if (state === 'connected' || state === 'completed') this.probe();
    });
    if (conn.open) this.startHeartbeat();
    else conn.on('open', () => this.startHeartbeat());
  }

  private startHeartbeat(): void {
    if (this.closed || this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.heard) this.misses = 0;
      else if (++this.misses >= STALL_MISSES) this.suspect();
      this.heard = false;
      this.probe();
    }, HEARTBEAT_INTERVAL_MS);
  }

  /** Marks the path as interrupted (no-op before the channel opened or once closed). */
  suspect(): void {
    this.wire.clear();
    this.photos.clear();
    if (this.closed || !this.heartbeat || this.stalled) return;
    this.stalled = true;
    this.heard = false;
    this.recovery = setTimeout(() => this.close(), RECOVERY_WAIT_MS);
    this.stateHandler('reconnecting');
  }

  /** Sends a ping now; the answer is the liveness proof. */
  probe(): void {
    if (this.closed || !this.heartbeat) return;
    try {
      this.send({ t: 'ping' });
    } catch {
      // A send that fails while the path is down is retried on the next tick.
      this.suspect();
    }
  }

  private resume(): void {
    this.stalled = false;
    this.misses = 0;
    clearTimeout(this.recovery);
    this.recovery = undefined;
    this.stateHandler('live');
  }

  get state(): LinkState {
    return this.stalled ? 'reconnecting' : 'live';
  }

  onState(handler: (state: LinkState) => void): void {
    this.stateHandler = handler;
  }

  private stopHeartbeat(): void {
    this.wire.clear();
    this.photos.clear();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.recovery);
    this.recovery = undefined;
    for (const timer of this.deadlines) clearTimeout(timer);
    this.deadlines.clear();
  }

  /**
   * Closes the link after `ms` unless the returned function is called first,
   * e.g. to drop a peer that connects but never introduces itself.
   */
  deadline(ms: number): () => void {
    if (this.closed) return () => {};
    const timer = setTimeout(() => {
      this.deadlines.delete(timer);
      this.close();
    }, ms);
    this.deadlines.add(timer);
    return () => {
      clearTimeout(timer);
      this.deadlines.delete(timer);
    };
  }

  // Give short commands a head start. Neither a pending review nor a burst
  // of commands may extend one reservation indefinitely.
  private priorityStart = -Infinity;

  prioritizeCommand(): void {
    const now = performance.now();
    if (now - this.priorityStart >= 500) this.priorityStart = now;
  }

  get deferWatch(): boolean {
    const bytes='bufferedAmount' in this.conn ? this.conn.bufferedAmount : this.conn.dataChannel?.bufferedAmount;
    return (bytes ?? 0) > 65536 || performance.now() - this.priorityStart < 80;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  onMessage(handler: (message: Record<string, unknown>) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  send(message: PeerMessage): void {
    if (this.closed) return;
    this.photos.send(this.wire.send(message));
  }

  private write(message:PeerMessage){
    for (const frame of frameMessage(message, this.nextId++)) this.conn.send(frame);
  }

  /** Transcript of this connection's DTLS certificates, from the given side's point of view. */
  transcript(role: 'host' | 'helper'): string {
    if('internetTranscript' in this.conn && this.conn.internetTranscript)return this.conn.internetTranscript;
    const pc = this.conn.peerConnection;
    const local = sdpFingerprint(pc.localDescription?.sdp);
    const remote = sdpFingerprint(pc.remoteDescription?.sdp);
    return role === 'host' ? transcriptFor(local, remote) : transcriptFor(remote, local);
  }

  close(flush = false): void {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat();
    try {
      this.conn.close({ flush });
    } catch {
      // already closed
    }
    this.closeHandler();
  }
}
