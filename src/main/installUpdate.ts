import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, basename } from 'node:path';
import { mkdtempSync, renameSync, rmSync, lstatSync } from 'node:fs';

const run = promisify(execFile);

// The transition has both a project signature and a platform publisher.
export async function verifyWindowsTransition(file: string) {
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await run(shell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; if ((Get-AuthenticodeSignature -LiteralPath $env:ZOOP_PACKAGE).Status -ne 'Valid') { exit 1 }"
  ], {env:{...process.env,ZOOP_PACKAGE:file}, windowsHide:true, timeout:60000});
}

// A native transition changes the profile format. Retain a recoverable
// archive without registering a second live .app with Launch Services.
export async function archiveMacFallback(current:string, profile:string):Promise<string> {
  const dir = mkdtempSync(join(profile,'Electron-Recovery-'));
  const zip = join(dir,'Pairkite.app.zip');
  try {
    await run('/usr/bin/ditto',['-c','-k','--keepParent',current,zip],{timeout:180000});
    await run('/usr/bin/unzip',['-tq',zip],{timeout:120000});
    return zip;
  } catch (error) {
    rmSync(dir,{recursive:true,force:true});
    throw error;
  }
}

// Work on the destination volume so each rename is atomic. Keep the previous
// copy until after the replacement has reached its final location.
export async function replaceMacBundle(zip:string, version:string, current:string, restart:()=>void, onQuit:(cleanup:()=>void)=>void, transitionProfile?:string) {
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
    if (transitionProfile) {
      await run('/usr/bin/codesign',['--verify','--strict','-R=identifier "app.windowharbor.desktop" and anchor apple generic',next], {timeout:60000});
      await run('/usr/sbin/spctl',['--assess','--type','execute',next],{timeout:60000});
      await archiveMacFallback(current,transitionProfile);
    }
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
