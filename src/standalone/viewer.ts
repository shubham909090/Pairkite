import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import {listenControl,validPCM} from '../shared/listen';
import { watchJPEG } from '../shared/watch';

// A loopback viewer can only request one fresh frame. No agent RPCs, cookies,
// CORS, URL query secrets, writes or persistent screen cache.
export async function viewer(frame: (listen:boolean) => Promise<unknown>) {
  const key = randomBytes(32).toString('hex');
  const nonce = randomBytes(24).toString('hex');
  let origin = '',
    busy = false;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const html = `<!doctype html><meta charset="utf-8"><title>Zoop · Watch live</title>
<style nonce="${nonce}">button{position:fixed;right:16px;top:16px;background:#16181f;color:white;border:1px solid #777;padding:8px 18px;border-radius:12px}body{margin:0;background:#111318;color:#fff;display:grid;place-items:center;height:100vh;font:16px system-ui}img{width:100%;height:100vh;object-fit:contain}img:not([src]){display:none}</style>
<button hidden>Listen</button><span>Waiting for a shared screen…</span><img alt="Shared desktop"><script nonce="${nonce}">
const audio=(${listenControl.toString()})(document.querySelector('button'));
const key=location.hash.slice(1), img=document.querySelector('img'), note=document.querySelector('span');
history.replaceState(null,'','/');
function clear(){audio.reset();img.removeAttribute('src');note.hidden=false}
addEventListener('pagehide',clear);
document.addEventListener('visibilitychange',()=>{if(document.hidden)clear()});
let missed=0;
async function next(){
 if(!key){note.textContent='Open the link from zoop watch.';return}
 if(document.hidden){setTimeout(next,500);return}
 try{
  const r=await fetch('/frame',{method:'POST',headers:{Authorization:'Bearer '+key,'X-Zoop-Listen':audio.active?'1':'0'},cache:'no-store',signal:AbortSignal.timeout(5500)});
  if(!r.ok)throw Error();
  if(r.status===200){
   missed=0;
   const {jpeg,sound,pcm}=await r.json();
   if(!document.hidden){audio.receive(sound===true,pcm);img.src='data:image/jpeg;base64,'+jpeg;note.hidden=true}
  }else if(++missed>=3)clear();
  setTimeout(next,missed?Math.min(missed*180,1000):110);
 }catch{clear();note.textContent='Live view stopped. Run zoop watch to reopen.'}
}
next()</script>`;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'`,
    );
    if ('http://' + req.headers.host !== origin) return res.writeHead(403).end();
    if (req.method === 'GET' && req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    if (
      req.method !== 'POST' ||
      req.url !== '/frame' ||
      req.headers.origin !== origin ||
      req.headers.authorization !== 'Bearer ' + key
    )
      return res.writeHead(403).end();
    if (busy) return res.writeHead(409).end();
    busy = true;
    clearTimeout(timeout);
    timeout = setTimeout(stop, 30000);
    try {
      const listen=req.headers['x-zoop-listen']==='1';
      const reply = (await frame(listen)) as { jpeg?: string; sound?:boolean; pcm?:string; error?: string };
      if (reply?.error === 'busy') return res.writeHead(204).end();
      if (watchJPEG(reply?.jpeg)) {
        if(req.headers['x-zoop-listen']===undefined)return res.writeHead(200,{'Content-Type':'text/plain'}).end(reply.jpeg);
        const sound=reply.sound===true;
        return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
          jpeg:reply.jpeg,sound,pcm:listen && sound && validPCM(reply.pcm)?reply.pcm:undefined
        }));
      }
    } catch {
      /* Screen off, handoff or session closed. */
    } finally {
      busy = false;
    }
    res.writeHead(410).end();
    server.close();
    finish();
  });
  function stop() {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
    finish();
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Viewer could not start.');
  origin = 'http://127.0.0.1:' + address.port;
  let timeout = setTimeout(stop, 60000);
  void done.then(() => clearTimeout(timeout));
  return { url: origin + '/#' + key, done, stop };
}
