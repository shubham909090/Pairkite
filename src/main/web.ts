import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {launch,type Browser,type Page,type ElementHandle} from 'puppeteer-core';
import {testSite,webRequest,type WebRequest} from '../shared/web';

// Each slot has an independent sandboxed browser, temporary profile and input
// focus. Keep CDP on inherited pipes. This never attaches to a personal tab.
class Lane{
  private browser?:Browser;
  private page?:Page;
  private site:URL;
  private stopped=false;
  private redirected=false;
  // Chrome applies this outside the page too (workers, popups and sockets).
  // Fail closed on all proxy traffic. Only the exact owner site bypasses it.
  private deny=createServer(socket=>socket.destroy());
  busy=false;
  private refs=new Map<string,ElementHandle<Element>>();
  constructor(site:string){this.site=new URL(site)}
  stop(){
    this.stopped=true;
    if(this.deny.listening)this.deny.close();
    this.refs.clear();
    void this.browser?.close().catch(()=>this.browser?.process()?.kill());
  }
  private async start(){
    const paths=process.platform==='win32'?[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
      .filter(Boolean).map(p=>join(p!,'Google','Chrome','Application','chrome.exe')):
      ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',join(homedir(),'Applications','Google Chrome.app','Contents','MacOS','Google Chrome'),'/usr/bin/google-chrome','/usr/bin/chromium'];
    const executablePath=paths.find(p=>existsSync(p));
    if(!executablePath)throw Error('Install Chrome on the sharing computer.');
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|HOME|LANG|USER|TMPDIR|TEMP|TMP|SYSTEMROOT|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES|COMSPEC)$/i.test(k)));
    await new Promise<void>((resolve,reject)=>{
      this.deny.once('error',reject);
      this.deny.listen(0,'127.0.0.1',resolve);
    });
    if(this.stopped){this.stop();throw Error('Browser stopped.')}
    const addr=this.deny.address();
    if(!addr||typeof addr==='string')throw Error('No private proxy.');
    const port=this.site.port||(this.site.protocol==='https:'?'443':'80');
    const origin=this.site.protocol+'//'+this.site.hostname+':'+port;
    const browser=this.browser=await launch({executablePath,env,pipe:true,headless:true,timeout:12000,protocolTimeout:12000,
      handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false,defaultViewport:{width:1440,height:900},
      args:['--proxy-server=http://127.0.0.1:'+addr.port,'--proxy-bypass-list=<-loopback>;'+origin,
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--block-new-web-contents',
        '--disable-background-networking','--disable-extensions','--disable-sync','--disable-notifications','--no-first-run','--mute-audio']});
    if(this.stopped){this.stop();throw Error('Browser stopped.');}
    const context=await browser.createBrowserContext({downloadBehavior:{policy:'deny'}});
    await context.overridePermissions(this.site.origin,[]);
    const page=this.page=await context.newPage();
    page.setDefaultTimeout(6000);
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    page.on('request',r=>{
      let allowed=false;
      try{const u=new URL(r.url());allowed=u.origin===this.site.origin&&u.protocol===this.site.protocol&&!u.username&&!u.password;}catch{}
      if(!allowed&&r.isNavigationRequest()&&r.frame()===page.mainFrame())this.redirected=true;
      void (allowed?r.continue():r.abort()).catch(()=>{});
    });
    page.on('popup',p=>{void p?.close().catch(()=>{})});
    page.on('dialog',d=>{void d.dismiss().catch(()=>{})});
    try{await page.goto(this.site.href,{waitUntil:'domcontentloaded',timeout:12000})}
    catch(e){if(this.redirected)throw Error('Enter the final site after redirects.');throw e}
  }
  async run(req:WebRequest){
    if(req.action==='open')await this.start();
    const p=this.page;
    if(!p||this.stopped||new URL(p.url()).origin!==this.site.origin)throw Error('Browser left the test site. Reopen it.');
    const target=this.refs.get(req.element??'');
    const old=[...this.refs.values()];
    this.refs.clear();
    try{
      if(req.action==='click'||req.action==='fill'){
        if(!target)throw Error('Stale control. Read the browser again.');
        // No OS input, even if another tab or desktop window gains focus.
        const result=await target.evaluate((el,action,text)=>{
          if(!el.isConnected||!(el instanceof HTMLElement)||el.matches(':disabled,[aria-disabled=true]')||
            el.closest('a[target]:not([target="_self"]),a[download]')||
            /password|credential|secret|one.time|passcode|\bpin\b|card.number|\bcvv\b/i.test([el.id,el.getAttribute('name'),el.getAttribute('placeholder'),el.getAttribute('aria-label'),el.getAttribute('autocomplete')].join(' ')))return false;
          if(action==='fill'){
            if(!(el instanceof HTMLTextAreaElement)&&!(el instanceof HTMLInputElement&&['text','search'].includes(el.type)))return false;
            if(el.readOnly)return false;
            const proto=el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
            Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,text);
            el.dispatchEvent(new Event('input',{bubbles:true}));
            el.dispatchEvent(new Event('change',{bubbles:true}));
          }else{
            if(!el.matches('button,a[href],[role=button],input[type=submit],input[type=checkbox]'))return false;
            if(el instanceof HTMLAnchorElement&&new URL(el.href).origin!==location.origin)return false;
            el.click();
          }
          return true;
        },req.action,req.text);
        if(!result)throw Error('Control changed or requires owner input.');
        await new Promise(resolve=>setTimeout(resolve,60));
      }
    }finally{await Promise.all(old.map(el=>el.dispose().catch(()=>{})))}
    if(this.stopped||new URL(p.url()).origin!==this.site.origin)throw Error('Inspect the browser before continuing.');
    const list=await p.evaluateHandle(()=>Array.from(document.querySelectorAll('a[href],button,input,textarea,[role=button]'))
      .filter(el=>el.getClientRects().length&&!el.matches(':disabled,[aria-disabled=true],input:not([type=text],[type=search],[type=checkbox],[type=submit],:not([type]))')).slice(0,160));
    const info=await list.evaluate(nodes=>nodes.map(el=>({
      role:el.getAttribute('role')||el.tagName.toLowerCase(),
      name:(el.getAttribute('aria-label')||el.getAttribute('placeholder')||(el as HTMLElement).innerText||'').trim().slice(0,150)
    })));
    const handles=await list.getProperties();
    await list.dispose();
    const controls=info.map((o,i)=>{
      const element='b'+randomBytes(12).toString('hex');
      this.refs.set(element,handles.get(String(i))!.asElement() as ElementHandle<Element>);
      return {...o,element};
    });
    const preview=await p.evaluate(()=>({title:document.title.slice(0,160),text:document.body.innerText.slice(0,6000)}));
    if(this.stopped)throw Error('Browser stopped.');
    return {ok:true,slot:req.slot,...preview,controls};
  }
}
export class WebLanes {
  private site='';
  private lanes=new Map<number,Lane>();
  enable(value:unknown){const site=testSite(value);this.stop();this.site=site;}
  stop(){
    this.site='';
    for(const lane of this.lanes.values())lane.stop();
    this.lanes.clear();
  }
  async run(input:WebRequest){
    const r=webRequest(input);
    if(!this.site)throw Error('The owner must take control, enable Test browsers and give control back.');
    let lane=this.lanes.get(r.slot);
    if(r.action==='close'){lane?.stop();this.lanes.delete(r.slot);return {ok:true,closed:true}}
    if(lane?.busy)throw Error('Browser is busy. Nothing was sent.');
    if(r.action==='open'){
      if(lane)throw Error('Browser already open. Use read or close.');
      lane=new Lane(this.site);this.lanes.set(r.slot,lane);
    }
    if(!lane)throw Error('Open the browser first.');
    lane.busy=true;
    try{return await lane.run(r)}
    catch(e){
      if(r.action==='open'||lane!==this.lanes.get(r.slot)){
        lane.stop();
        if(this.lanes.get(r.slot)===lane)this.lanes.delete(r.slot);
        if(e instanceof Error&&e.message==='Enter the final site after redirects.')throw e;
        throw Error('Browser unavailable. Check Chrome and the approved test site.');
      }
      throw Error('Control unavailable or page changed. Read before continuing. Do not replay input.');
    }finally{lane.busy=false}
  }
}
