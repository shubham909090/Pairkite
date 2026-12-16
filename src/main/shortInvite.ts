// Compact first-time invites: WH2-<22 chars>, the canonical unpadded base64url form of
// 128 random bits. The public peer id and the proof secret are derived from those bits
// with domain-separated HMAC-SHA256, so neither reveals the other or the invite.

import { createHmac, randomBytes } from 'node:crypto';
import { SHORT_INVITE_PREFIX, shortInviteBody } from '../shared/protocol';

const ROOT_BYTES = 16;
const PEER_ID_LABEL = 'WindowHarbor/WH2/peer-id';
const SECRET_LABEL = 'WindowHarbor/WH2/secret';

export interface ShortInviteKeys {
  /** Public PeerJS id: `td` plus 32 lower-case hex digits, the same shape as WH1 ids. */
  peerId: string;
  /** 32-byte HMAC key for the existing proof protocol. */
  secret: Buffer;
}

function derive(root: Buffer): ShortInviteKeys {
  const mac = (label: string) => createHmac('sha256', root).update(label).digest();
  return { peerId: `td${mac(PEER_ID_LABEL).subarray(0, 16).toString('hex')}`, secret: mac(SECRET_LABEL) };
}

export function createShortInvite(): { invite: string } & ShortInviteKeys {
  const root = randomBytes(ROOT_BYTES);
  return { invite: `${SHORT_INVITE_PREFIX}-${root.toString('base64url')}`, ...derive(root) };
}

/** Derives the keys from a WH2 invite. Undefined for anything that is not a canonical WH2 invite. */
export function parseShortInvite(input: string): ShortInviteKeys | undefined {
  const body = shortInviteBody(input);
  if (body === undefined) return undefined;
  const root = Buffer.from(body, 'base64url');
  // Belt and braces: only the one canonical spelling of these 128 bits is accepted.
  if (root.length !== ROOT_BYTES || root.toString('base64url') !== body) return undefined;
  return derive(root);
}
