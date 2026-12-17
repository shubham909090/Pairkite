// One-time --init on the release machine. Only the public key belongs in git.
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const [version, dir] = process.argv.slice(2);
const keyDir = join(homedir(), '.config','pairkite-release');
const secret = process.env.PAIRKITE_SIGNING_FILE || join(keyDir,'updates.pem');
const publicKeyFile = 'src/main/updatePublicKey.json';
if (version === '--init') {
  mkdirSync(keyDir,{recursive:true,mode:0o700});
  const keys = generateKeyPairSync('ed25519');
  writeFileSync(secret, keys.privateKey.export({type:'pkcs8',format:'pem'}), {mode:0o600,flag:'wx'});
  writeFileSync(publicKeyFile, JSON.stringify({pem: keys.publicKey.export({type:'spki',format:'pem'})})+'\n',{flag:'wx'});
} else {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !dir) throw new Error('Pass X.Y.Z and the release directory');
  if (process.platform !== 'win32' && (statSync(secret).mode & 0o077)) throw new Error('Restrict access to the signing key first');
  const transition = process.argv[4] === '--zoop-transition' || process.argv[4] === '--zoop-nsis-x64';
  if (process.argv.length > 5 || (process.argv[4] && !transition)) throw Error('Unexpected signing option');
  const files = {};
  for (const file of ['Pairkite-Setup-'+version+'-x64.exe','Pairkite-'+version+'-arm64-mac.zip']) {
    const bytes = readFileSync(join(dir,file));
    const compact=transition && file.endsWith('.exe');
    if (compact) {
      const pe=bytes.readUInt32LE(60);
      if(bytes.toString('ascii',0,2)!=='MZ'||bytes.readUInt32LE(pe)!==0x4550||
         !bytes.includes(Buffer.from('NullsoftInst')))throw new Error('Expected an NSIS installer');
    }
    if (bytes.length < (compact?5_000_000:10_000_000) || bytes.length > 300_000_000) throw new Error('Unexpected package size');
    files[file] = {...(compact?{format:'zoop-nsis-x64-v1'}:{}),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  const payload = JSON.stringify({product:'app.windowharbor.desktop',version,files,...(transition?{transition:'zoop-v1'}:{})});
  const signature = sign(null,Buffer.from(payload),readFileSync(secret));
  if (!verify(null,Buffer.from(payload),JSON.parse(readFileSync(publicKeyFile,'utf8')).pem,signature)) throw new Error('Signing key mismatch');
  writeFileSync(join(dir,'pairkite-update.json'),JSON.stringify({payload,signature:signature.toString('base64')})+'\n');
}
