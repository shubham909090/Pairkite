// Build a fresh, offline upload set. Never reads a signing key or contacts the feed.
import { createHash, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [tree,target,version,out,...flags]=process.argv.slice(2);
const distribution=flags.includes('--distribution');
const detached=flags.find(v=>v.startsWith('--signature-file='))?.slice('--signature-file='.length);
if(!out || flags.length!==Number(distribution)+Number(!!detached)) throw Error('Expected TREE TARGET VERSION EMPTY_OUTPUT [--distribution] [--signature-file=BASE64_FILE]');
const payload=execFileSync(process.execPath,[fileURLToPath(new URL('./release-inventory.mjs',import.meta.url)),tree,target,version,...(distribution?['--distribution']:[])]).toString();
const signature=detached && readFileSync(detached,'utf8').trim();
if(detached) {
  const {pem}=JSON.parse(readFileSync(new URL('../src/main/updatePublicKey.json',import.meta.url)));
  if(!verify(null,Buffer.from(payload),pem,Buffer.from(signature,'base64'))) throw Error('Invalid inventory signature');
}
mkdirSync(out,{mode:0o700});
const copied=new Set();
for (const [name,{sha256}] of Object.entries(JSON.parse(payload).files)){
  const data=readFileSync(join(tree,name));
  if(createHash('sha256').update(data).digest('hex')!==sha256) throw Error('Tree changed');
  if(!copied.has(sha256)) writeFileSync(join(out,'zoop-'+sha256+'.bin'),data,{flag:'wx'});
  copied.add(sha256);
}
writeFileSync(join(out,'inventory.payload'),payload,{flag:'wx'});
if(signature) writeFileSync(join(out,'zoop-'+target+'.json'),JSON.stringify({payload,signature}),{flag:'wx'});
