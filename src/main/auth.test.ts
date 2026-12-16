import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HostInvite, INVITE_TTL_MS, InviteKey, MAX_FAILED_ATTEMPTS, newPairSecret } from './auth';

const T = 'WindowHarbor/v1|host=AA|helper=BB';

test('host and helper derive matching proofs and codes from the invite', () => {
  const { key, invite } = InviteKey.generate();
  const helper = InviteKey.fromInvite(invite);
  assert.equal(helper.peerId, key.peerId);
  assert.ok(key.verify('helper', T, helper.proof('helper', T)));
  assert.ok(helper.verify('host', T, key.proof('host', T)));
  assert.equal(key.verificationCode(T), helper.verificationCode(T));
  assert.match(key.verificationCode(T), /^\d{3} \d{3}$/);
});

test('proofs are bound to role and transcript', () => {
  const { key } = InviteKey.generate();
  const proof = key.proof('helper', T);
  assert.equal(key.verify('host', T, proof), false, 'a helper proof cannot be replayed as a host proof');
  assert.equal(key.verify('helper', 'WindowHarbor/v1|host=AA|helper=CC', proof), false, 'other certificates fail');
  assert.equal(InviteKey.generate().key.verify('helper', T, proof), false, 'other invites fail');
  assert.equal(key.verify('helper', T, 'nothex'), false);
});

test('a host invite is single use', () => {
  const { key, invite } = InviteKey.generate();
  const hostInvite = new HostInvite(key);
  const proof = InviteKey.fromInvite(invite).proof('helper', T);
  const checked = hostInvite.checkHelper(T, proof);
  assert.equal(checked.ok, true);
  assert.throws(() => hostInvite.approve('other transcript'));
  assert.ok(hostInvite.approve(T));
  assert.equal(hostInvite.usable, false);
  assert.deepEqual(hostInvite.checkHelper(T, proof), {
    ok: false,
    reason: 'This invite has already been used or cancelled.',
    inviteClosed: true,
  });
});

test('a host invite expires and closes after repeated wrong codes', () => {
  const { key } = InviteKey.generate();
  const expired = new HostInvite(key, 0);
  assert.equal(expired.checkHelper(T, 'x', INVITE_TTL_MS + 1).ok, false);
  assert.equal(expired.usable, false);

  const guessed = new HostInvite(InviteKey.generate().key);
  for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
    guessed.checkHelper(T, '0'.repeat(64));
    assert.equal(guessed.usable, true);
  }
  const last = guessed.checkHelper(T, '0'.repeat(64));
  assert.equal(last.ok === false && last.inviteClosed, true);
  assert.equal(guessed.usable, false);
});

test('reconnect keys come from the pairing secret, separate from its rendezvous id', () => {
  const secret = newPairSecret();
  assert.match(secret, /^[0-9a-f]{64}$/);
  const host = InviteKey.fromPairSecret(secret);
  const helper = InviteKey.fromPairSecret(secret);
  assert.equal(host.peerId, helper.peerId);
  assert.match(host.peerId, /^td[0-9a-f]{32}$/);
  assert.ok(!secret.includes(host.peerId.slice(2)), 'the public id is derived, not a slice of the secret');
  assert.ok(helper.verify('host', T, host.proof('host', T)));
  assert.equal(helper.verify('helper', T, host.proof('host', T)), false, 'role-bound');
  assert.notEqual(InviteKey.fromPairSecret(newPairSecret()).peerId, host.peerId);
  assert.throws(() => InviteKey.fromPairSecret('nothex'));
});

test('a reconnect still uses a one-shot host invite bound to a fresh transcript', () => {
  const secret = newPairSecret();
  const hostInvite = new HostInvite(InviteKey.fromPairSecret(secret));
  const helper = InviteKey.fromPairSecret(secret);
  assert.equal(hostInvite.checkHelper(T, helper.proof('helper', T)).ok, true);
  assert.ok(helper.verify('host', T, hostInvite.approve(T)));
  assert.equal(hostInvite.checkHelper(T, helper.proof('helper', T)).ok, false, 'consumed');
});

test('short invites are generated and older WH1 invites still parse', () => {
  const { key, invite } = InviteKey.generate();
  assert.match(invite, /^WH2-/);
  assert.equal(InviteKey.fromInvite(invite).peerId, key.peerId);
  const wh1 = `WH1-${'1'.repeat(32)}-${'2'.repeat(64)}`;
  assert.equal(InviteKey.fromInvite(wh1).peerId, `td${'1'.repeat(32)}`);
});
