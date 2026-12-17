// Opt-in, disposable session only. The two real peers use their ordinary
// window, consent UI, CLI and peer transport. No desktop or TCC access.
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';

export async function checkMacApproval(host,dir){
  if(process.platform!=='darwin')return;
  await host.app.evaluate(({systemPreferences,dialog},dir)=>{
    const probe=globalThis.__qa.hostAX={allowed:false,prompts:0};
    systemPreferences.isTrustedAccessibilityClient=prompt=>{
      if(prompt)probe.prompts++;
      return probe.allowed;
    };
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});
  },dir);
  await host.page.waitForSelector('#g-ax');
  await host.app.evaluate(()=>{globalThis.__qa.hostAX.allowed=true;});
  await host.page.waitForSelector('#g-ax',{state:'hidden'});
  await host.page.check('#g-terminal');
  await host.page.click('#g-choose');
  await host.page.locator('#g-choose').filter({hasText:'Clear path'}).waitFor();
  await host.page.uncheck('#g-terminal');
  assert.equal(await host.app.evaluate(()=>globalThis.__qa.hostAX.prompts),0);
}

export async function exerciseWatch(host,helper,cli){
  const page=helper.page;
  await page.waitForSelector('#watch-live');
  assert.ok(await page.isDisabled('#watch-live'));
  await host.app.evaluate(({ipcMain})=>{
    let epoch=0,active=false;
    for(const name of ['arm','started','watchEpoch','stop'])ipcMain.removeHandler('visual:'+name);
    ipcMain.handle('visual:arm',()=>({width:1280,height:720,tiles:[{x:0,width:1280,height:720}]}));
    ipcMain.handle('visual:started',event=>{
      active=true;epoch++;
      event.sender.send('host:screen','sharing');
    });
    ipcMain.handle('visual:watchEpoch',()=>active?epoch:null);
    ipcMain.handle('visual:stop',event=>{
      active=false;epoch++;
      event.sender.send('visual:ended');
      event.sender.send('host:screen','off');
    });
  });
  await host.page.evaluate(()=>{
    window.__frames=0;
    const orig=HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob=function(...args){window.__frames++;return orig.apply(this,args);};
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
      const c=document.createElement('canvas');
      c.width=1280;c.height=720;
      const ctx=c.getContext('2d');
      const draw=()=>{
        ctx.fillStyle='#186149';ctx.fillRect(0,0,1280,720);
        ctx.fillStyle='white';ctx.font='26px sans-serif';
        for(let y=40;y<720;y+=36)ctx.fillText('Synthetic window    '+y+'    '+performance.now(),20,y);
      };
      draw();
      const stream=c.captureStream(12);
      const tick=setInterval(()=>{if(stream.active)draw();else clearInterval(tick);},80);
      return stream;
    }});
  });
  const frames=()=>host.page.evaluate(()=>window.__frames);
  const files=()=>readdirSync(join(helper.dir,'History-v1'),{recursive:true}).filter(s=>/\.(mp4|webm|jpe?g|png|part)$/i.test(s));
  const initial=files();
  if(process.platform==='darwin'){
    await host.page.check('#a-terminal');
    await host.page.click('#a-choose');
    await host.page.waitForSelector('#owner-note');
    await host.page.click('#a-choose');
    await host.page.locator('#a-choose').filter({hasText:'Clear path'}).waitFor();
    await host.page.click('#active-control');
    await page.waitForSelector('#helper-note',{state:'hidden'});
    const project=await cli(helper,'terminal','test -n "$ZOOP_PROJECT" && printf selected');
    assert.equal(project.stdout,'selected');
    await host.page.uncheck('#a-terminal');
    await host.page.waitForSelector('#a-folder',{state:'hidden'});
    await host.page.check('#a-terminal');
    await host.page.waitForSelector('#a-folder');
    const removed=await cli(helper,'terminal','test -z "$ZOOP_PROJECT" && printf cleared');
    assert.equal(removed.stdout,'cleared');
    await host.page.uncheck('#a-terminal');
    console.log('[watch] PASS owner-only picker, command environment, revoke and re-grant');
  }
  const sample=async()=>{
    const times=[];
    for(let i=0;i<5;i++){
      const start=performance.now();
      assert.ok((await cli(helper,'status')).platform);
      times.push(Math.round(performance.now()-start));
    }
    return times.sort((a,b)=>a-b)[2];
  };
  await cli(helper,'status');
  const baseline=await sample();
  await host.page.check('#a-share');
  await host.page.waitForFunction(()=>document.getElementById('pick-status').textContent!=='Starting screen sharing…');
  console.log('[watch] synthetic capture',await host.page.textContent('#pick-status'));
  await page.waitForSelector('#watch-live:enabled');
  let streaming;
  for(let i=0;i<4;i++){
    console.log('[watch] cycle',i+1);
    await page.click('#watch-live');
    await page.waitForSelector('#watch-frame');
    assert.ok(await page.evaluate(()=>document.querySelector('#watch-frame').width>0));
    if(!i) streaming=await sample();
    if(i===0)await page.keyboard.press('Escape');
    if(i===1)await page.click('#watch-close');
    if(i===2)await host.page.click('#active-control');
    if(i===3)await host.page.uncheck('#a-share');
    await page.waitForSelector('#watch-viewer',{state:'hidden'});
    assert.equal(await page.evaluate(()=>document.querySelector('#watch-frame').width),0);
    await new Promise(r=>setTimeout(r,250));
    const count=await frames();
    await new Promise(r=>setTimeout(r,300));
    assert.equal(await frames(),count);
    if(i===2){
      assert.ok(await page.isDisabled('#watch-live'));
      await host.page.click('#active-control');
      await page.waitForSelector('#helper-note',{state:'hidden'});
      // The synthetic provider isn't registered with the native VideoStream,
      // so it must re-announce its own live track after host control returns.
      await host.page.evaluate(()=>window.harbor.visual.started());
      await page.waitForSelector('#watch-live:enabled');
    }
  }
  assert.ok(await page.isDisabled('#watch-live'));
  assert.deepEqual(files(),initial);
  console.log('[watch] PASS',await frames(),'JPEG encodes, 4 viewer cycles, no new History media. Median of 5 CLI status calls, idle',baseline,'ms, watching',streaming,'ms');
}
