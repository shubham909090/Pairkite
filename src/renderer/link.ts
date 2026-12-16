// A framed, JSON message link over a PeerJS data channel.
import type { DataConnection } from 'peerjs';
import { FrameReader, type PeerMessage, frameMessage, sdpFingerprint, transcriptFor } from '../shared/protocol';

/**
 * Heartbeat: every tick each side sends a ping, and the other side answers with
 * a pong straight from its data handler. A link that receives nothing for
 * HEARTBEAT_MISSES ticks in a row is closed, so a peer that vanished without
 * ICE noticing (screen lock, sleep, a half-open path) ends the session on this
 * side too. Misses are counted in our own ticks rather than wall-clock time, so
 * a throttled or suspended local timer never blames the peer, and the peer's
 * timers do not matter because it answers from its message handler.
 */
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_MISSES = 4;

export class Link {
  private reader = new FrameReader();
  private nextId = 1;
  private closed = false;
  private heard = false;
  private misses = 0;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private deadlines = new Set<ReturnType<typeof setTimeout>>();
  private messageHandler: (message: Record<string, unknown>) => void = () => {};
  private closeHandler: () => void = () => {};

  constructor(readonly conn: DataConnection) {
    conn.on('data', (data) => {
      if (this.closed || typeof data !== 'string') return;
      this.heard = true;
      try {
        const message = this.reader.push(data);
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
    });
    if (conn.open) this.startHeartbeat();
    else conn.on('open', () => this.startHeartbeat());
  }

  private startHeartbeat(): void {
    if (this.closed || this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.heard) this.misses = 0;
      else if (++this.misses >= HEARTBEAT_MISSES) {
        this.close();
        return;
      }
      this.heard = false;
      try {
        this.send({ t: 'ping' });
      } catch {
        this.close();
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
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
    for (const frame of frameMessage(message, this.nextId++)) this.conn.send(frame);
  }

  /** Transcript of this connection's DTLS certificates, from the given side's point of view. */
  transcript(role: 'host' | 'helper'): string {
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
