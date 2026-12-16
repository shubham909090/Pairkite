// Run only on an unlocked Mac with Accessibility already granted to the
// launching terminal. Creates local test windows and never captures the screen.
'use strict';
const {app,BrowserWindow}=require('electron');
const {spawn}=require('node:child_process');
const {join,resolve}=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const binary=resolve(process.env.PAIRKITE_POINT||'dist/PairkitePoint');
if(process.platform!=='darwin'||!app.commandLine.hasSwitch('user-data-dir')||!app.commandLine.hasSwitch('use-mock-keychain'))throw Error('Run with a temporary macOS test profile.');
async function field() {
  const win=new BrowserWindow({width:460,height:245,show:false,webPreferences:{sandbox:true,contextIsolation:true}});
  await win.loadFile(join(__dirname,'fixture','decoy.html'));
  win.center();
  win.show();
  app.focus({steal:true});
  win.focus();
  await delay(300);
  assert.ok(win.isFocused());
  return win;
}
function send(win,text){
  const id=win.getMediaSourceId().split(':')[1];
  assert.match(id,/^\d+$/);
  const {width,height}=win.getBounds();
  const args=[id,process.pid,width,height,Math.floor(width/2),Math.floor(height/2),1].map(String);
  return new Promise((ok,fail)=>{
    const child=spawn(binary,args,{timeout:4500});
    child.stdout.pipe(process.stdout);
    child.once('error',fail);
    child.once('exit',ok);
    child.stdin.on('error',()=>{}).end(text);
  });
}
const read=w=>w.webContents.executeJavaScript("({value:document.querySelector('input').value,count:document.body.dataset.count||'0'})");
app.whenReady().then(async()=>{
  const win=await field();
  const text='Pairkite controlled input 12345 🪁 end';
  assert.equal(await send(win,text),0,'Native action declined');
  await delay(400);
  assert.deepEqual(await read(win),{value:text,count:'1'});
  const cover=await field();
  assert.equal(await send(win,'must not arrive'),1,'Covered window was not refused');
  assert.deepEqual(await read(win),{value:text,count:'1'});
  assert.deepEqual(await read(cover),{value:'',count:'0'});
  console.log('PASS: one native click, complete Unicode text and no input to either window after focus changed.');
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
