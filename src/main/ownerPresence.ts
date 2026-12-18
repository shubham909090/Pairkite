import {BrowserWindow, screen} from 'electron';
import {spawn, type ChildProcess} from 'node:child_process';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

// The observer has no input privileges beyond the attended desktop. The OS
// continues to deliver every event. A manual takeover remains available.
export class OwnerPresence {
  private child?: ChildProcess;
  private enabled = false;
  constructor(private yieldToOwner:()=>void, private status:(ready:boolean)=>void,
              private bar:()=>BrowserWindow|undefined) {}

  setActive(active:boolean) {
    if (this.enabled === active) return;
    this.enabled = active;
    this.status(false);
    if (!active) {
      const previous=this.child;
      this.child=undefined;
      previous?.stdin?.end();
      previous?.kill();
      return;
    }
    if (!['darwin','win32'].includes(process.platform)) return;
    const path = join(__dirname.replace(/app\.asar([\\/])/,'app.asar.unpacked$1'),
      process.platform==='win32'?'PairkitePoint.exe':'PairkitePoint');
    const child = this.child = spawn(path,['--presence'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    let ready=false;
    const stopped = () => {
      if (this.child!==child) return;
      this.child=undefined;
      this.status(false);
      // Never silently continue after a previously working monitor dies.
      if(ready && this.enabled)this.yieldToOwner();
    };
    child.once('error', stopped);
    child.once('exit', stopped);
    child.stdin.on('error',()=>{});
    createInterface({input:child.stdout}).on('line',kind=>{
      if (this.child!==child) return;
      if (kind==='ready') {ready=true;return this.status(true);}
      if (kind!=='key' && kind!=='pointer') return;
      // Keep session controls and the owner's own command review usable.
      if (kind==='key' && BrowserWindow.getFocusedWindow()) return;
      if (kind==='pointer') {
        const p=screen.getCursorScreenPoint();
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.isDestroyed() || !win.isVisible() || win.isMinimized() ||
              // The live bar deliberately never takes focus. Its own buttons
              // must not trigger an automatic takeover before their click.
              (win!==this.bar() && !win.isFocusable()) ||
              !(win.isFocused() || win.isAlwaysOnTop())) continue;
          const {x,y,width,height}=win.getBounds();
          if (p.x>=x && p.x<x+width && p.y>=y && p.y<y+height) return;
        }
      }
      this.yieldToOwner();
    });
  }
}
