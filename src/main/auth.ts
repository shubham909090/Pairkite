// The complete invite is displayed to the host and pasted by the helper.
// This process computes proofs and verifies them without sending the secret to the peer.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { formatInvite, parseInvite } from '../shared/protocol';

export type Role = 'host' | 'helper';

export const INVITE_TTL_MS = 15 * 60 * 1000;
export const MAX_FAILED_ATTEMPTS = 5;

export class InviteKey {
  private constructor(
    private readonly secret: Buffer,
    readonly peerId: string,
  ) {}

  static generate(): { key: InviteKey; invite: string } {
    const idHex = randomBytes(16).toString('hex');
    const secret = randomBytes(32);
    return { key: new InviteKey(secret, `td${idHex}`), invite: formatInvite(idHex, secret.toString('hex')) };
  }

  static fromInvite(invite: string): InviteKey {
    const parsed = parseInvite(invite);
    return new InviteKey(Buffer.from(parsed.secretHex, 'hex'), parsed.peerId);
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
