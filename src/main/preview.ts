import {createHash, verify} from 'node:crypto';
import {createWriteStream, mkdtempSync, rmSync, createReadStream} from 'node:fs';
import {join, dirname} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {CancelledError, newestRelease, RELEASES_API, RELEASES_URL, type SignedUpdater} from './updates';
import publicKey from './updatePublicKey.json';

export interface PackageInfo {file:string; version:string; size:number; sha256:string; transition?:true}

export function manifest(text:string, version:string, target:string, key = publicKey.pem):PackageInfo {
  const {payload,signature} = JSON.parse(text);
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64'))) throw new Error('Invalid update signature');
  const data = JSON.parse(payload);
  if (!/^\d+\.\d+\.\d+$/.test(version) || data.product !== 'app.windowharbor.desktop' || data.version !== version)
    throw new Error('Signed version mismatch');
  const file = target === 'darwin-arm64' ? `Pairkite-${version}-arm64-mac.zip` :
    target === 'win32-x64' ? `Pairkite-Setup-${version}-x64.exe` : '';
  const entry = data.files?.[file];
  // Existing releases keep the original floor. Only a signed Windows Rust
  // entry in a bridge-aware release may opt into the smaller package class.
  const min=target==='win32-x64' && entry?.format==='zoop-nsis-x64-v1' ? 5_000_000 : 10_000_000;
  if (!file || !Number.isSafeInteger(entry?.size) || entry.size < min || entry.size > 300_000_000 ||
      !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error('Invalid signed package');
  if (data.transition !== undefined && data.transition !== 'zoop-v1') throw Error('Unsupported signed transition');
  const transition = data.transition === 'zoop-v1' || entry.format === 'zoop-nsis-x64-v1';
  return {file,version,size:entry.size,sha256:entry.sha256,...(transition ? {transition:true as const} : {})};
}

async function* chunks(response:Response, max:number) {
  if (!response.ok || !response.body) throw new Error('GitHub answered ' + response.status);
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      bytes += part.value.length;
      if (bytes > max) throw new Error('Update size exceeded');
      yield part.value;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

async function read(response:Response, limit:number) {
  const parts: Uint8Array[] = [];
  for await (const part of chunks(response,limit)) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}

export async function checkFile(path:string, info:PackageInfo) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const bytes of createReadStream(path)) {
    size += bytes.length;
    if (size > info.size) throw new Error('Invalid signed size');
    hash.update(bytes);
  }
  if (size !== info.size || hash.digest('hex') !== info.sha256) throw new Error('Signed package checksum mismatch');
}

export function previewUpdater(opts:{
  current:string; target:string; root:string; busy:()=>boolean;
  get:(url:string, signal:AbortSignal)=>Promise<Response>;
  install:(path:string,version:string,transition?:true)=>Promise<void>;
  confirmTransition?:()=>Promise<boolean>;
}, key=publicKey.pem): SignedUpdater {
  let info:PackageInfo|undefined;
  let staged:string|undefined;
  // Only remove a staging directory created by this updater. Windows needs
  // its installer after Pairkite exits, so ownership passes to the shell.
  const discard = () => {
    if (!staged) return;
    try { rmSync(dirname(staged), { recursive:true, force:true }); } catch { /* best effort */ }
    staged = undefined;
  };
  const url = (version:string,file:string,transition=false) =>
    RELEASES_URL+'/download/'+(transition?'zoop-transition-':'v')+version+'/'+file;
  return {
    discard,
    async check() {
      discard();
      info = undefined;
      const releases = JSON.parse(await read(await opts.get(RELEASES_API,AbortSignal.timeout(20000)), 4_000_000));
      if (!Array.isArray(releases)) throw new Error('Invalid release feed');
      // Stock 0.6.3 only sees numeric v tags. Keep the opt-in transition
      // separate so it can never skip the compatible Electron bridge.
      const regular = releases.filter(r => /^v\d+\.\d+\.\d+$/.test(r?.tag_name));
      const transitions = opts.confirmTransition ? releases.flatMap(r => {
        const match = /^zoop-transition-(\d+\.\d+\.\d+)$/.exec(r?.tag_name);
        return match ? [{draft:r.draft,tag_name:'v'+match[1]}] : [];
      }) : [];
      const version = newestRelease(opts.current, [...regular, ...transitions]);
      if (!version) return;
      if (opts.busy()) return version;
      const transition = !regular.some(r => !r.draft && r.tag_name === 'v'+version);
      const signed = await read(await opts.get(url(version,'pairkite-update.json',transition),AbortSignal.timeout(20000)), 16384);
      const selected = manifest(signed,version,opts.target,key);
      if (Boolean(selected.transition) !== transition) throw Error('Signed update channel mismatch');
      info = selected;
      return version;
    },
    download(report) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]);
      const selected = info;
      const done = (async()=>{
        if (!selected || opts.busy()) throw new CancelledError();
        const dir = mkdtempSync(join(opts.root,'pairkite-update-'));
        const path = join(dir,selected.file);
        try {
          const response = await opts.get(url(selected.version, selected.file, selected.transition),signal);
          let received = 0;
          await pipeline(chunks(response,selected.size), async function* (stream) {
            for await (const bytes of stream) {
              received += bytes.length;
              report(Math.min(99, received * 100 / selected.size));
              yield bytes;
            }
          }, createWriteStream(path,{flags:'wx',mode:0o600}), {signal});
          await checkFile(path,selected);
          if (opts.busy() || signal.aborted) throw new CancelledError();
          staged = path;
          report(100);
        } catch (e) {
          rmSync(dir,{recursive:true,force:true});
          if (controller.signal.aborted) throw new CancelledError();
          throw e;
        }
      })();
      return {done,cancel:()=>controller.abort()};
    },
    async install() {
      if (!info || !staged) throw new Error('Download missing');
      const file = staged;
      await checkFile(file,info);
      if (staged !== file || opts.busy()) throw new CancelledError();
      if (info.transition) {
        if (!await opts.confirmTransition?.()) throw new CancelledError();
        // The owner may have spent minutes saving a backup.
        await checkFile(file,info);
        if (staged !== file || opts.busy()) throw new CancelledError();
      }
      const handoff = opts.target === 'win32-x64';
      if (handoff) staged = undefined;
      try {
        await opts.install(file,info.version,info.transition);
      } catch (error) {
        if (handoff) staged = file;
        throw error;
      } finally {
        discard();
      }
    }
  };
}
