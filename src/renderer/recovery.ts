// Recovery of an approved session over the same channel after a brief interruption.
//
// Either side's Link turns 'reconnecting' on its own (silence, ICE disconnected, offline):
// that side pauses at once (main stops and fails work and prompts). When the channel shows
// life again, the handshake must finish within RESYNC_WAIT_MS:
//   host   --resync-->  helper     (the host's side is live again)
//   helper --sync----->  host      (the helper's side is live again, or it was asked)
//   host   --grants{sync:true}-->  (the host's current grants; main resumes the host first)
// Only that answer resumes the helper, with exactly the grants the host holds now. Nothing
// pending is replayed: both sides already failed it. A handshake that never finishes gives
// up, which closes the link: a dead path never reconnects without a fresh approval.
import { type Grants, type PeerMessage, RESYNC_WAIT_MS, parseGrants } from '../shared/protocol';
import type { LinkState } from './link';
import type { Timers } from './joinFlow';

export interface RecoveryDeps {
  role: 'host' | 'helper';
  send(message: PeerMessage): void;
  /** Pause local work now (main IPC). */
  pause(): void;
  /** Host: resume in main and return the current grants. Helper: resume with the host's grants. */
  resume(grants?: Grants): Promise<Grants | undefined>;
  /** The handshake did not finish in time: close the link. */
  giveUp(): void;
  render(state: LinkState): void;
}

const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class Recovery {
  private current: LinkState = 'live';
  private timer: unknown;
  private seq = 0;
  private ended = false;

  constructor(
    private readonly deps: RecoveryDeps,
    private readonly timers: Timers = realTimers,
  ) {}

  get state(): LinkState {
    return this.current;
  }

  /** Feed every Link state change of the approved session here. */
  linkState(state: LinkState): void {
    if (this.ended) return;
    if (state === 'reconnecting') {
      this.clearTimer();
      this.seq += 1; // a resume still in flight must not report live
      this.enterPaused();
      return;
    }
    this.deps.send({ t: this.deps.role === 'host' ? 'resync' : 'sync' });
    this.armTimer();
  }

  /** Returns true when the message belonged to recovery and needs no further handling. */
  message(message: Record<string, unknown>): boolean {
    if (this.ended) return false;
    if (this.deps.role === 'host' && message.t === 'sync') {
      void this.finish();
      return true;
    }
    if (this.deps.role === 'helper' && message.t === 'resync') {
      // The host's side was interrupted, so its work was stopped: pause here too, then answer
      // (once: a sync of our own may already be on its way).
      this.enterPaused();
      if (this.timer !== undefined) return true;
      this.deps.send({ t: 'sync' });
      this.armTimer();
      return true;
    }
    if (this.deps.role === 'helper' && message.t === 'grants' && message.sync === true) {
      void this.finish(parseGrants(message.grants));
      return true;
    }
    return false;
  }

  end(): void {
    this.ended = true;
    this.clearTimer();
  }

  private enterPaused(): void {
    if (this.current === 'reconnecting') return;
    this.current = 'reconnecting';
    this.deps.pause();
    this.deps.render('reconnecting');
  }

  private async finish(grants?: Grants): Promise<void> {
    this.clearTimer();
    const seq = ++this.seq;
    let resumed: Grants | undefined;
    try {
      resumed = await this.deps.resume(grants);
    } catch {
      resumed = undefined;
    }
    if (this.ended || seq !== this.seq) return;
    if (!resumed) {
      this.giveUp();
      return;
    }
    if (this.deps.role === 'host') this.deps.send({ t: 'grants', grants: resumed, sync: true });
    this.current = 'live';
    this.deps.render('live');
  }

  private armTimer(): void {
    this.clearTimer();
    const timer = this.timers.set(() => {
      if (this.timer !== timer) return;
      this.timer = undefined;
      this.giveUp();
    }, RESYNC_WAIT_MS);
    this.timer = timer;
  }

  private giveUp(): void {
    if (this.ended) return;
    this.end();
    this.deps.giveUp();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
  }
}

/** The notice's mark: a check only for a clean finish, never for a failure. */
export type NoticeMark = 'done' | 'retry' | 'alert';

/**
 * What an approved session's active view says while its connection is interrupted. Paused
 * never claims the other side is connected, and never promises a sent action was undone.
 */
export function pausedCopy(role: 'host' | 'helper', state: 'live' | 'reconnecting'): { label: string; heading: string; line: string } {
  if (state === 'live') return role === 'host' ? { label: 'Live', heading: 'is connected', line: '' } : { label: 'Connected', heading: 'Helping', line: '' };
  return role === 'host'
    ? { label: 'Paused', heading: 'is reconnecting…', line: 'Work is paused. End still works.' }
    : { label: 'Paused', heading: 'Reconnecting to', line: 'Your agent is paused.' };
}

/**
 * What to show when an approved session's connection is gone for good. A saved pairing
 * offers Reconnect (a fresh connection that the host must Allow again); an unsaved one
 * points to a fresh invite. The host always chooses Reconnect first, and both sides say so.
 * A lost session is never shown as a success. Never offered after an explicit End or a denial.
 */
export function lostNotice(role: 'host' | 'helper', name: string, saved: boolean): { title: string; text: string; retryLabel?: string; mark: NoticeMark } {
  const title = 'Connection lost';
  const lost = `Lost the connection to ${name}.`;
  if (role === 'host') {
    return saved
      ? { title, text: `${lost} Nothing is shared. Choose Reconnect first, then ${name} reconnects. You approve again.`, retryLabel: 'Reconnect', mark: 'retry' }
      : { title, text: `${lost} Nothing is shared. ${name} wasn’t saved, so create a new invite.`, retryLabel: 'Create new invite', mark: 'retry' };
  }
  return saved
    ? { title, text: `${lost} ${name} chooses Reconnect first, then tap Reconnect here. They approve again.`, retryLabel: 'Reconnect', mark: 'retry' }
    : { title, text: `${lost} It wasn’t saved, so ask them for a new invite.`, mark: 'alert' };
}
