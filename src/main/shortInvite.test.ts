import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { isInviteCode } from '../shared/protocol';
import { createShortInvite, parseShortInvite } from './shortInvite';

test('a short invite is WH2- plus 22 canonical base64url characters', () => {
  for (let i = 0; i < 200; i++) {
    const { invite, peerId, secret } = createShortInvite();
    assert.match(invite, /^WH2-[A-Za-z0-9_-]{21}[AQgw]$/);
    assert.equal(invite.length, 26);
    assert.match(peerId, /^td[0-9a-f]{32}$/);
    assert.equal(secret.length, 32);
    assert.ok(isInviteCode(invite));
    const parsed = parseShortInvite(invite);
    assert.ok(parsed);
    assert.equal(parsed.peerId, peerId);
    assert.ok(parsed.secret.equals(secret));
  }
});

test('peer id and secret are independent domain-separated derivations', () => {
  const root = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const invite = `WH2-${root.toString('base64url')}`;
  const parsed = parseShortInvite(invite);
  assert.ok(parsed);
  const mac = (label: string) => createHmac('sha256', root).update(label).digest();
  assert.equal(parsed.peerId, `td${mac('WindowHarbor/WH2/peer-id').subarray(0, 16).toString('hex')}`);
  assert.ok(parsed.secret.equals(mac('WindowHarbor/WH2/secret')));
  // Neither output is the root, and the public id shares no bytes with the secret's prefix.
  assert.ok(!parsed.secret.subarray(0, 16).equals(root));
  assert.notEqual(parsed.peerId.slice(2), parsed.secret.subarray(0, 16).toString('hex'));
  assert.notEqual(parsed.peerId.slice(2), root.toString('hex'));
});

test('two invites never share ids or secrets', () => {
  const a = createShortInvite();
  const b = createShortInvite();
  assert.notEqual(a.invite, b.invite);
  assert.notEqual(a.peerId, b.peerId);
  assert.ok(!a.secret.equals(b.secret));
});

test('case is preserved: changing the case of the body gives other keys or is refused', () => {
  const invite = 'WH2-abcdefghijklmnopqrstuQ';
  const parsed = parseShortInvite(invite);
  assert.ok(parsed);
  const upper = parseShortInvite('WH2-ABCDEFGHIJKLMNOPQRSTUQ');
  assert.ok(upper);
  assert.notEqual(upper.peerId, parsed.peerId);
  assert.equal(parseShortInvite('WH2-abcdefghijklmnopqrstuq'), undefined, 'lower-case last char is non-canonical');
});

test('whitespace from chat apps is ignored', () => {
  const { invite, peerId } = createShortInvite();
  const spaced = ` ${invite.slice(0, 10)}\n ${invite.slice(10)} `;
  assert.equal(parseShortInvite(spaced)?.peerId, peerId);
  assert.ok(isInviteCode(spaced));
});

test('non-canonical, wrong-length and foreign codes are refused', () => {
  const bad = [
    '',
    'WH2-',
    'WH2-AAAAAAAAAAAAAAAAAAAAA', // 21 chars
    'WH2-AAAAAAAAAAAAAAAAAAAAAAA', // 23 chars
    'WH2-AAAAAAAAAAAAAAAAAAAAAB', // low bits set: non-canonical
    'WH2-AAAAAAAAAAAAAAAAAAAAA/', // not base64url
    'WH2-AAAAAAAAAAAAAAAAAAAA+A',
    'WH2-AAAAAAAAAAAAAAAAAAAAAA==', // padded
    'WH2AAAAAAAAAAAAAAAAAAAAAAA',
    'WH3-AAAAAAAAAAAAAAAAAAAAAA',
    `WH1-${'a'.repeat(32)}-${'b'.repeat(64)}`,
  ];
  for (const code of bad) assert.equal(parseShortInvite(code), undefined, code);
  assert.equal(parseShortInvite(42 as unknown as string), undefined);
});
