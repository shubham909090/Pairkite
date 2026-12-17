// The complete invite is displayed to the host and pasted by the helper.
// This process computes proofs and verifies them without sending the secret to the peer.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { parseInvite } from '../shared/protocol';
import { createShortInvite, parseShortInvite } from './shortInvite';

export type Role = 'host' | 'helper';

export const INVITE_TTL_MS = 15 * 60 * 1000;
export const MAX_FAILED_ATTEMPTS = 5;
const PAIR_PEER_ID_LABEL = 'WindowHarbor/pair/peer-id';
const PAIR_SECRET_LABEL = 'WindowHarbor/pair/secret';

/** A fresh 256-bit pairing secret, created by the host after a first approval it opted to remember. */
export function newPairSecret(): string {
  return randomBytes(32).toString('hex');
}

export class InviteKey {
  private constructor(
    private readonly secret: Buffer,
    readonly peerId: string,
  ) {}

  static generate(): { key: InviteKey; invite: string } {
    const { invite, peerId, secret } = createShortInvite();
    return { key: new InviteKey(secret, peerId), invite };
  }

  /** Accepts a short WH2 invite or the older WH1 form. */
  static fromInvite(invite: string): InviteKey {
    const short = parseShortInvite(invite);
    if (short) return new InviteKey(short.secret, short.peerId);
    const parsed = parseInvite(invite);
    return new InviteKey(Buffer.from(parsed.secretHex, 'hex'), parsed.peerId);
  }

  /**
   * Reconnect key for a remembered device. Both sides derive the same rendezvous id and
   * proof key from the stored pairing secret under separate HMAC domains, so the id that
   * is visible to the signalling server reveals nothing about the proof key.
   */
  static fromPairSecret(pairSecretHex: string): InviteKey {
    if (!/^[0-9a-f]{64}$/.test(pairSecretHex)) throw new Error('Invalid pairing secret.');
    const root = Buffer.from(pairSecretHex, 'hex');
    const mac = (label: string) => createHmac('sha256', root).update(label).digest();
    return new InviteKey(mac(PAIR_SECRET_LABEL), `td${mac(PAIR_PEER_ID_LABEL).subarray(0, 16).toString('hex')}`);
  }

  internetSeed(nonce:string):Buffer {
    if(!/^[a-f0-9]{32}$/.test(nonce))throw Error('Invalid dial');
    return this.mac('Zoop/QUIC/1',nonce);
  }

  private mac(label: string, transcript: string): Buffer {
    return createHmac('sha256', this.secret).update(`${label}\n${transcript}`).digest();
  }

  proof(role: Role, transcript: string): string {
    return this.mac(`proof:${role}`, transcript).toString('hex');
  }

  verify(role: Role, transcript: string, proof: unknown): boolean {
    if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
    return timingSafeEqual(this.mac(`proof:${role}`, transcript), Buffer.from(proof, 'hex'));
  }

  /** Six digits both people can read aloud to confirm they reached each other. */
  verificationCode(transcript: string): string {
    const n = this.mac('sas', transcript).readUInt32BE(0) % 1_000_000;
    const digits = n.toString().padStart(6, '0');
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  }
}

/** Host side: one invite, one approved helper, then the invite is gone. */
export class HostInvite {
  private failures = 0;
  private verifiedTranscript: string | undefined;
  readonly expiresAt: number;

  constructor(
    private key: InviteKey | undefined,
    now = Date.now(),
  ) {
    this.expiresAt = now + INVITE_TTL_MS;
  }

  internetSeed(nonce:string){
    if(this.key&&Date.now()<this.expiresAt)return this.key.internetSeed(nonce);
  }

  get usable(): boolean {
    return this.key !== undefined;
  }

  /** Checks a helper's proof. Returns its verification code when valid. */
  checkHelper(
    transcript: string,
    proof: unknown,
    now = Date.now(),
  ): { ok: true; code: string } | { ok: false; reason: string; inviteClosed: boolean } {
    if (!this.key) return { ok: false, reason: 'This invite has already been used or cancelled.', inviteClosed: true };
    if (now > this.expiresAt) {
      this.key = undefined;
      return { ok: false, reason: 'This invite has expired.', inviteClosed: true };
    }
    if (!this.key.verify('helper', transcript, proof)) {
      this.failures += 1;
      if (this.failures >= MAX_FAILED_ATTEMPTS) this.key = undefined;
      return { ok: false, reason: 'The invite code did not match.', inviteClosed: !this.key };
    }
    this.verifiedTranscript = transcript;
    return { ok: true, code: this.key.verificationCode(transcript) };
  }

  /** Called when the host approves. Consumes the invite and returns the host proof. */
  approve(transcript: string, now = Date.now()): string {
    // The invite may expire while the host reads the approval prompt.
    if (this.key && now > this.expiresAt) {
      this.key = undefined;
      throw new Error('This invite has expired.');
    }
    if (!this.key || this.verifiedTranscript === undefined || this.verifiedTranscript !== transcript) {
      throw new Error('No verified helper to approve.');
    }
    const proof = this.key.proof('host', transcript);
    this.key = undefined;
    return proof;
  }

  cancel(): void {
    this.key = undefined;
  }
}
