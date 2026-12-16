import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, basename } from 'node:path';
import { mkdtempSync, renameSync, rmSync, lstatSync } from 'node:fs';

const run = promisify(execFile);

// Work on the destination volume so each rename is atomic. Keep the previous
// copy until after the replacement has reached its final location.
export async function replaceMacBundle(zip:string, version:string, current:string, restart:()=>void, onQuit:(cleanup:()=>void)=>void) {
  if (basename(current) !== 'Pairkite.app' || lstatSync(current).isSymbolicLink() ||
    current.startsWith('/Volumes/') || current.includes('/AppTranslocation/')) throw new Error('Move Pairkite to Applications before updating.');
  const stage = mkdtempSync(join(dirname(current),'.pairkite-stage-'));
  const next = join(stage,'Pairkite.app');
  const old = join(stage,'previous.app');
  let backedUp = false;
  const cleanup = () => {
    try { rmSync(stage,{recursive:true,force:true}); } catch { /* harmless staging residue */ }
  };
  try {
    await run('/usr/bin/ditto',['-x','-k',zip,stage],{timeout:120000});
    if (!lstatSync(next).isDirectory()) throw new Error('Invalid signed application');
    const plist = join(next,'Contents','Info.plist');
    for(const [key,value] of [['CFBundleIdentifier','app.windowharbor.desktop'],['CFBundleShortVersionString',version]]) {
      const result = await run('/usr/bin/plutil',['-extract',key,'raw','-o','-',plist]);
      if (result.stdout.trim() !== value) throw new Error('Signed app metadata mismatch');
    }
    await run('/usr/bin/codesign',['--verify','--deep','--strict',next], {timeout:60000});
    renameSync(current,old);
    backedUp = true;
    try {
      renameSync(next,current);
      try { restart(); } catch (err) { renameSync(current,next); throw err; }
    } catch (err) {
      renameSync(old,current);
      backedUp = false;
      throw err;
    }
    onQuit(cleanup);
  } finally {
    // Never destroy the sole good copy if rollback itself failed.
    if (!backedUp) cleanup();
  }
}
