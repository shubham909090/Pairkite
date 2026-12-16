// Timed waits and plain-language text for joining (helper) and inviting (host).
// Each wait before a person is asked to choose has a limit. The wait for a person's
// approval has none: the other side may take as long as they need to read and decide.
import { type NetworkSettings, noConnectionText } from './network';

/** Reaching the connection service, before this side's peer is open. */
export const SIGNAL_WAIT_MS = 20_000;
/** From asking for the other computer until the direct channel opens. */
export const DIRECT_WAIT_MS = 30_000;
/** From the channel opening until the comparison code is ready and hello is sent. */
export const PROOF_WAIT_MS = 15_000;

export type WaitStage = 'signal' | 'direct' | 'proof';
export type WaitRole = 'host' | 'helper';

const LIMITS: Readonly<Record<WaitStage, number>> = Object.freeze({ signal: SIGNAL_WAIT_MS, direct: DIRECT_WAIT_MS, proof: PROOF_WAIT_MS });

/**
 * Shown when a wait runs out. Plain, says what to do next, and never names servers,
 * credentials or the invite.
 */
export function waitTimeoutText(role: WaitRole, stage: WaitStage, network: NetworkSettings): { title: string; text: string } {
  if (stage === 'signal') {
    return role === 'host'
      ? { title: 'Could not start sharing', text: 'The connection service did not answer. Check your internet, then create a new invite.' }
      : { title: 'Could not connect', text: 'The connection service did not answer. Check your internet, then join again.' };
  }
  if (stage === 'direct') return noConnectionText(network);
  return { title: 'Could not connect', text: 'The computers reached each other, but the secure check did not finish. Join again.' };
}

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * One join or invite, from its first step until it is torn down. At most one timed wait
 * runs at a time; starting the next stage replaces it. Once ended, its timer is gone and
 * every callback wrapped with `guard` does nothing, so events from an old attempt can
 * never act on a newer one.
 */
export class Attempt {
  private timer: unknown;
  private ended = false;
  private current: WaitStage | undefined;

  constructor(
    private readonly onTimeout: (stage: WaitStage) => void,
    private readonly timers: Timers = realTimers,
    private readonly limits: Readonly<Record<WaitStage, number>> = LIMITS,
  ) {}

  get active(): boolean {
    return !this.ended;
  }

  /** The stage being timed, if any. */
  get stage(): WaitStage | undefined {
    return this.current;
  }

  /** Starts timing `stage`, replacing any earlier wait. */
  wait(stage: WaitStage): void {
    this.clearTimer();
    if (this.ended) return;
    this.current = stage;
    const timer = this.timers.set(() => {
      if (this.ended || this.timer !== timer) return;
      this.timer = undefined;
      this.current = undefined;
      this.onTimeout(stage);
    }, this.limits[stage]);
    this.timer = timer;
  }

  /** Stops timing without ending: e.g. while a person decides, or once connected. */
  settle(): void {
    this.clearTimer();
  }

  /** Ends the attempt for good. Safe to call more than once. */
  end(): void {
    this.ended = true;
    this.clearTimer();
  }

  /** Wraps an event handler so it runs only while this attempt is live. */
  guard<A extends unknown[]>(handler: (...args: A) => void): (...args: A) => void {
    return (...args: A) => {
      if (!this.ended) handler(...args);
    };
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.current = undefined;
  }
}

/** The Join control under the invite field. Only the local shape of the code is checked. */
export function joinControl(state: { valid: boolean; empty: boolean; busy: boolean; blocked: boolean }): {
  disabled: boolean;
  label: string;
  hint: string;
  tone: 'ok' | 'warn' | '';
} {
  if (state.busy) return { disabled: true, label: 'Joining…', hint: 'Joining…', tone: '' };
  if (state.valid) return { disabled: state.blocked, label: 'Join', hint: state.blocked ? '' : 'Ready. Press Join or Enter.', tone: state.blocked ? '' : 'ok' };
  if (state.empty) return { disabled: true, label: 'Join', hint: '', tone: '' };
  return { disabled: true, label: 'Join', hint: 'Incomplete code. Copy the whole invite, starting with WH.', tone: 'warn' };
}

/** Shown when main refuses an invite. Never echoes the invite or main's error text. */
export const JOIN_REFUSED_TEXT = 'That invite could not be used. Copy the whole code again, or ask for a new one.';
