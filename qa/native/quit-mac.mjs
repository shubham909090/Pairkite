// Only our throwaway app is ever targeted. No system prompt, signals to
// existing apps, screenshots or enumeration of unrelated windows.
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

if(process.platform!=='darwin')throw Error('This test requires macOS.');
const point=resolve(process.env.ZOOP_POINT || 'dist/PairkitePoint');
const dir=mkdtempSync(join(tmpdir(),'zoop-app-'));
const bundle=join(dir,'ZoopQuitFixture.app','Contents');
const exe=join(bundle,'MacOS','ZoopQuitFixture');
try{
  mkdirSync(join(bundle,'MacOS'),{recursive:true});
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ZoopQuitFixture</string>
<key>CFBundleName</key><string>Zoop Quit Fixture</string>
<key>CFBundleIdentifier</key><string>test.zoop.fixture.quit</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`);
  const src=join(dir,'main.swift');
  writeFileSync(src,`import Cocoa
final class Delegate: NSObject, NSApplicationDelegate {
  func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
    return CommandLine.arguments.last == "pending" ? .terminateCancel : .terminateNow
  }
}
let app=NSApplication.shared
let delegate=Delegate()
app.delegate=delegate
app.setActivationPolicy(.regular)
let win=NSWindow(contentRect:NSRect(x:50,y:50,width:240,height:80),styleMask:[.titled,.closable],backing:.buffered,defer:false)
win.title="Zoop quit check"
win.alphaValue=0
win.orderBack(nil)
DispatchQueue.main.asyncAfter(deadline:.now()+0.4){
  print(win.windowNumber,NSRunningApplication.current.localizedName ?? "")
  fflush(stdout)
}
DispatchQueue.main.asyncAfter(deadline:.now()+10){ exit(1) }
app.run()`);
  execFileSync('swiftc',[src,'-o',exe]);
  for(const expected of ['confirmed','pending']){
    const fixture=spawn(exe,[expected],{timeout:12000});
    const ended=once(fixture,'exit');
    try{
      const row=await Promise.race([once(fixture.stdout,'data').then(([b])=>b.toString().trim()),ended.then(()=>{throw Error('Fixture exited early');})]);
      const [id,...words]=row.split(' ');
      const name=words.join(' ');
      assert.match(id,/^[1-9][0-9]*$/);
      assert.ok(name);
      const run=app=>execFileSync(point,['--quit',id,String(fixture.pid),app],{timeout:4800,encoding:'utf8'}).trim();
      assert.throws(()=>run('Wrong App'),err=>err.status===2);
      assert.equal(run(name),expected);
      if(expected==='confirmed')assert.equal((await ended)[0],0);
      else assert.equal(fixture.exitCode,null);
      console.log('PASS exact target, wrong name rejected,',expected);
    }finally{
      if(fixture.exitCode===null && !fixture.signalCode)fixture.kill();
      await ended;
    }
  }
}finally{rmSync(dir,{recursive:true,force:true});}
