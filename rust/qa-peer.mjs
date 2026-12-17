// Only fixed Git blobs and a throwaway profile. The engine cannot reach native input.
import { build } from 'esbuild';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { relative, resolve } from 'node:path';
const rev=process.env.ZOOP_062?'efdfb1a2838b54b1dc17b55005d8001530b1ac38':'3d3e76cb95b8e17ef6a9677dbb15405a9e6af3e3';
const root=resolve('..');
const out=await build({bundle:true,write:false,platform:'node',format:'esm',
  stdin:{contents:['agentIpc','hostSession','auth'].map(name=>"export * from './src/main/"+name+"';").join('\n'),resolveDir:root},
  plugins:[{name:'fixed',setup(b){b.onLoad({filter:/\.ts$/},({path})=>({
    contents:execFileSync('git',['show',rev+':'+relative(root,path)]).toString(),loader:'ts',resolveDir:resolve(path,'..')
  }))}}]});
const {InviteKey,HostInvite,HostSession,AgentIpcServer}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
let hits=0,release;
const session=new HostSession({
  onActivity(){},
  createEngine:()=>({close(){release?.()},async run(r){
    if(r.op==='snapshot') await new Promise(resolve=>release=resolve);
    if(r.op==='click') hits++;
    return {op:r.op,hits};
  }})
});
const ipc=new AgentIpcServer(process.argv[2],async r=>{
  assert.equal(r.kind,'engine');
  const res=await session.handle(r.request);
  if(!res.ok) throw Error(res.error);
  return res.result;
});
const generated=InviteKey.generate();
const lines=createInterface({input:process.stdin});
let helper,approved=false;
const reply=data=>console.log(JSON.stringify(data));
reply({invite:generated.invite});
try {
  for await (const line of lines) {
    const m=JSON.parse(line);
    if(m.action==='host'){
      const k=m.pair?InviteKey.fromPairSecret(m.pair):generated.key;
      const host=new HostInvite(k);
      assert.throws(()=>host.approve(m.t));
      assert.equal(host.checkHelper(m.t+'old',m.proof).ok,false);
      const checked=host.checkHelper(m.t,m.proof);
      assert.ok(checked.ok);
      const proof=host.approve(m.t);
      assert.throws(()=>host.approve(m.t));
      reply({proof,code:checked.code,peer:k.peerId});
    } else if(m.action==='helper'){
      helper=m.pair?InviteKey.fromPairSecret(m.pair):InviteKey.fromInvite(m.invite);
      reply({proof:helper.proof('helper',m.t),code:helper.verificationCode(m.t),peer:helper.peerId});
    } else if(m.action==='confirm'){
      assert.ok(helper.verify('host',m.t,m.proof));
      approved=true;
      reply(true);
    } else {
      assert.ok(approved);
      switch(m.action){
        case 'start': await ipc.start();session.start('Fixture',{view:true,interact:true,terminal:false});break;
        case 'cancel': {
          const pending=session.handle({op:'snapshot',windowId:'w-1'});
          await new Promise(r=>setImmediate(r));
          assert.ok(release);
          session.takeControl(true);
          assert.equal((await pending).ok,false);
          break;
        }
        case 'return':session.takeControl(false);break;
        case 'pause':session.pause();break;
        case 'resume':session.resume();break;
        case 'revoke':session.setGrants({view:true,interact:false,terminal:false});break;
        case 'end':session.end();break;
        default:assert.fail('unknown operation');
      }
      reply({hits});
    }
  }
} finally {session.end();ipc.stop()}
