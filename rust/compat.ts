// Fixed synthetic keys only. The Electron implementation is the wire oracle.
import { InviteKey } from '../src/main/auth';
import { formatInvite, transcriptFor } from '../src/shared/protocol';
import { readFileSync } from 'node:fs';
import { deepStrictEqual } from 'node:assert';

const nonce = '11'.repeat(16);
const secret = '23'.repeat(32);
const fp = (b: string) => Array(32).fill(b).join(':');
const transcript = transcriptFor(fp('AB'), fp('CD'));
const vectors = [formatInvite(nonce, secret), 'WH2-AAECAwQFBgcICQoLDA0ODw', secret].map((input) => {
  const key = input === secret ? InviteKey.fromPairSecret(input) : InviteKey.fromInvite(input);
  return {
    input,
    peer: key.peerId,
    host: key.proof('host', transcript),
    helper: key.proof('helper', transcript),
    code: key.verificationCode(transcript),
    seed: key.internetSeed(nonce).toString('hex'),
  };
});
const contract = { nonce, transcript, vectors };
if (process.argv.includes('--print')) console.log(JSON.stringify(contract, null, 2));
else deepStrictEqual(contract, JSON.parse(readFileSync('rust/contract.json', 'utf8')));
