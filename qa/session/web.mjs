// Headless only. No existing profiles, public requests or OS input.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {WebLanes} from '../../src/main/web.ts';
let leaked=0;
const other=createServer((_req,res)=>{leaked++;res.end('not allowed')});
other.on('upgrade',(_req,socket)=>{leaked++;socket.destroy()});
other.listen(0,'127.0.0.1');
await once(other,'listening');
const blocked='http://127.0.0.1:'+other.address().port;
const server=createServer((req,res)=>{
  if(req.url==='/redirect'){res.writeHead(302,{Location:blocked});res.end();return}
  if(req.url==='/worker.js'){
    res.setHeader('Content-Type','text/javascript');
    res.end("fetch('"+blocked+"').catch(()=>{});new WebSocket('"+blocked.replace('http:','ws:')+"')");
    return;
  }
  res.setHeader('Content-Type','text/html');
  res.end('<script>window.open("'+blocked+'");new Worker("/worker.js")</script><title>Test</title><input placeholder="Draft"><button onclick="document.querySelector(\'p\').textContent=document.querySelector(\'input\').value">Save</button><p>Empty</p><input type="password" value="private">');
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const site='http://127.0.0.1:'+server.address().port;
const pool=new WebLanes();
pool.enable(site);
const worker=process.argv[2]?spawn(process.execPath,[process.argv[2]],{stdio:['pipe','pipe','inherit']}):null;
const output=worker?createInterface({input:worker.stdout})[Symbol.asyncIterator]():null;
async function run(slot,action,element,text){
  const request={op:'web',slot,action,element,text};
  if(worker&&slot===2){
    worker.stdin.write(JSON.stringify({site,request})+'\n');
    const reply=JSON.parse((await output.next()).value);
    if(reply.error)throw Error(reply.error);
    return reply.result;
  }
  return pool.run(request);
}
try{
  const tasks=await Promise.allSettled([1,2].map(async slot=>{
    const page=await run(slot,'open');
    assert.equal(page.controls.length,2);
    assert(!JSON.stringify(page).includes('private'));
    const value='From lane '+slot;
    const filled=await run(slot,'fill',page.controls[0].element,value);
    const saved=await run(slot,'click',filled.controls[1].element);
    assert(saved.text.includes(value),saved.text);
    await assert.rejects(run(slot,'click',page.controls[1].element));
    assert((await run(slot,'read')).text.includes(value));
    await run(slot,'close');
  }));
  for(const t of tasks)if(t.status==='rejected')throw t.reason;
  pool.enable(site+'/redirect');
  await assert.rejects(run(3,'open'),/redirect/);
  assert.equal(leaked,0);
  pool.stop();
  await assert.rejects(run(1,'open'));
  console.log('PASS two isolated browser slots, DOM read/write, stale elements, revoke');
}finally{pool.stop();worker?.stdin.end();server.close();other.close()}
