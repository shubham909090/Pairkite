import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseCliArgs} from './cli';
import {AgentWorkspace} from './workspace';
import {parseEngineRequest} from '../shared/protocol';
import {HostSession} from '../main/hostSession';
import {TOOLS} from './tools';

const frame='4'.repeat(32);
const drag={op:'visual',action:'gesture',gesture:'drag',frame,x:20,y:30,toX:400,toY:800};
test('CLI and MCP drag requests agree. Malformed gestures cannot turn into clicks',()=>{
  const r={kind:'engine',request:drag};
  assert.deepEqual(parseCliArgs(['gesture','drag',frame,'20','30','400','800']),r);
  assert.deepEqual(TOOLS.find(t=>t.name==='remote_visual')!.toRequest(drag),r);
  for(const patch of [{text:'hello'},{gesture:'right'},{action:'point'},{toY:4096},{gesture:'none'},{toX:20,toY:30},{toX:undefined}]){
    assert.throws(()=>parseEngineRequest({...drag,...patch}));
  }
});
test('gestures require both grants, a fresh frame for this worker, and current control',async()=>{
  const ws=new AgentWorkspace();
  await ws.visual({agent:'a',action:'photo',windowId:'w-1'},async()=>({frame,windowId:'w-1'}));
  await assert.rejects(ws.visual({...drag,agent:'b'},async()=>assert.fail()),/fresh photo/);
  await ws.visual({...drag,agent:'a'},async()=>({ok:true}));
  await assert.rejects(ws.visual({...drag,agent:'a'},async()=>assert.fail()),/fresh photo/);
  const s=new HostSession({createEngine:()=>({run:async()=>assert.fail(),close(){}}),onActivity(){},extra:async()=>({ok:true})});
  s.start('Guest',{view:true,interact:false,terminal:false});
  assert.equal((await s.handle(drag)).ok,false);
  s.setGrants({view:true,interact:true,terminal:false});
  assert.equal((await s.handle(drag)).ok,true);
  s.takeControl(true);
  assert.equal((await s.handle(drag)).ok,false);
  s.end();
});
test('browser navigation and desk management use one batch and check every ownership claim first',async()=>{
  const ws=new AgentWorkspace();
  const request=parseCliArgs(['tab','w-1','cmd','2','Report']);
  if(request.kind!=='engine')return assert.fail();
  let calls=0;
  await ws.run(request,async r=>{calls++;assert.deepEqual(r,{op:'batch',steps:[{op:'press',windowId:'w-1',key:'cmd+2'},{op:'snapshot',windowId:'w-1'}],waitFor:'Report'});return {ok:true}});
  assert.equal(calls,1);
  await ws.run({kind:'engine',request:{op:'team',team:'claim',resources:['w-3'],agent:'two'}},async()=>assert.fail());
  const desk=parseCliArgs(['--agent','one','desk','w-1','w-2','w-3']);
  if(desk.kind!=='engine')return assert.fail();
  await assert.rejects(ws.run(desk,async()=>assert.fail()),/RESOURCE_BUSY/);
  assert.throws(()=>parseCliArgs(['desk','w-1','w-1']));
});

test('workers have distinct guest slots and cannot take an active slot',async()=>{
  const ws=new AgentWorkspace();
  const open=(agent:string,slot:number)=>ws.run({kind:'engine',request:{agent,op:'launch',app:'Chrome guest '+slot}},async()=>({ok:true}));
  await open('alpha',1);
  await assert.rejects(open('beta',1),/RESOURCE_BUSY/);
  await open('beta',2);
});

test('handoff can only yield, never mix with claims or wait for resumption',()=>{
  const session=TOOLS.find(t=>t.name==='remote_session')!;
  assert.deepEqual(session.toRequest({handoff:true}),parseCliArgs(['handoff']));
  assert.throws(()=>session.toRequest({handoff:false}));
  assert.throws(()=>session.toRequest({handoff:true,waitMs:1}));
  assert.throws(()=>session.toRequest({handoff:true,team:'release'}));
  assert.throws(()=>parseCliArgs(['local','handoff']));
  assert.throws(()=>parseCliArgs(['handoff','resume']));
});

import {spaceFolder,registered} from '../standalone/spaces';
import {repairPlan} from '../main/repair';
import {repairs,recipe,COMMAND,validCommand,receipt,cleanOutput} from '../shared/repairs';
import {testSite} from '../shared/web';
test('drop locks both windows and refuses protected destinations before native input',async()=>{
  const dest='w-2',drop={...drag,gesture:'drop',targetWindowId:dest};
  const ws=new AgentWorkspace();
  await ws.run({kind:'engine',request:{op:'team',team:'claim',resources:[dest],agent:'b'}},async()=>assert.fail());
  await ws.visual({agent:'a',action:'photo',windowId:'w-1'},async()=>({frame,windowId:'w-1'}));
  await assert.rejects(ws.visual({...drop,agent:'a'},async()=>assert.fail()),/RESOURCE_BUSY/);
  assert.throws(()=>parseEngineRequest({...drop,targetWindowId:undefined}));
  const s=new HostSession({createEngine:()=>({run:async()=>({ok:true,ownerInputRequired:true}),close(){}}),onActivity(){},extra:async()=>assert.fail()});
  s.start('test',{interact:true});
  assert.equal((await s.handle({op:'snapshot',windowId:dest})).ok,true);
  assert.equal((await s.handle(drop)).ok,false);
  s.end();
});
test('named peers never fall back or point to the local desktop',()=>{
  assert.notEqual(spaceFolder('/tmp','a'),spaceFolder('/tmp','b'));
  for(const name of ['../test','a/b','CON','', 'x.y'])assert.throws(()=>spaceFolder('/tmp',name));
  const id=crypto.randomUUID();
  assert.deepEqual(registered('"Test guest" {'+id+'}\nOther'),[{name:'Test guest',id}]);
});
test('test browser slots obey handoff, require interaction and do not share worker refs',async()=>{
  for(const raw of ['file:///tmp','http://example.org','https://abc@example.org','https://example.org/?secret'])assert.throws(()=>testSite(raw));
  const ws=new AgentWorkspace();
  const run=(agent:string,slot:number,action:string)=>ws.run({kind:'engine',request:{op:'web',slot,action,agent}},async()=>({ok:true}));
  await assert.rejects(run('bob',1,'read'),/Open the browser/);
  await assert.rejects(ws.run({kind:'engine',request:{op:'web',slot:1,action:'open',agent:'bob'}},async()=>{throw Error('blocked')}),/blocked/);
  await run('alice',1,'open');
  await run('bob',2,'open');
  await assert.rejects(run('bob',1,'read'),/FOREIGN_BROWSER/);
  await run('alice',1,'close');
  await run('bob',1,'open');
  ws.reset();
  await run('alice',1,'open');
  let count=0;
  const s=new HostSession({createEngine:()=>assert.fail(),onActivity(){},extra:async()=>{count++;return {ok:true}}});
  const request={op:'web',slot:1,action:'open'};
  s.start('test',{view:true});
  assert.equal((await s.handle(request)).ok,false);
  s.setGrants({interact:true});
  assert.equal((await s.handle(request)).ok,true);
  s.takeControl(true);
  assert.equal((await s.handle(request)).ok,false);
  assert.equal(count,1);
  s.end();
});
test('repair requests contain no executable code and local previews match the allowlist',()=>{
  for(const repair of repairs.filter(r=>r!==COMMAND)){
    const expected=parseCliArgs(['admin',repair,'Check connection']);
    assert.deepEqual(TOOLS.find(t=>t.name==='remote_admin')!.toRequest({repair,reason:'Check connection'}),expected);
    for(const os of ['darwin','win32'] as const){
      const op=repairPlan(repair,os);
      assert(!op.args.join(' ').includes('Check connection'));
      for(const word of recipe(repair,os).command.split(' '))assert(op.args.join(' ').includes(word));
    }
  }
  assert.throws(()=>repairPlan('anything' as never,'darwin'));
  assert.throws(()=>parseCliArgs(['admin','other','test']));
  assert.throws(()=>parseCliArgs(['admin','flush-dns','line\nbreak']));
  assert.throws(()=>parseCliArgs(['local','admin','flush-dns','test']));
});

test('control uses the same scoped refs and grants through CLI, MCP and batches',async()=>{
  const tool=TOOLS.find(t=>t.name==='remote_control')!;
  const args={ref:'@snap1:e1',action:'select',option:'April'};
  const request={op:'control',...args};
  assert.deepEqual(tool.toRequest(args),parseCliArgs(['control','select',args.ref,'April']));
  assert.deepEqual(parseCliArgs(['batch','control','select',args.ref,'April']),{kind:'engine',request:{op:'batch',steps:[request]}});
  assert.throws(()=>parseCliArgs(['control','select',args.ref,'--force']));
  const ws=new AgentWorkspace();
  await assert.rejects(ws.run({kind:'engine',request:{...request,agent:'other'}},async()=>assert.fail()),/UNKNOWN_REF/);
  const s=new HostSession({createEngine:()=>assert.fail(),onActivity(){}});
  s.start('test',{view:true});
  assert.equal((await s.handle(request)).ok,false);
  s.end();
});

test('admin commands reach the owner verbatim and only within limits',()=>{
  const command='Get-Service Spooler | Format-List *\n& sc.exe query spooler';
  const expected={kind:'session',handoff:true,repair:COMMAND,command,reason:'Print queue stuck'};
  assert.deepEqual(parseCliArgs(['admin','command',command,'Print','queue','stuck']),expected);
  assert.deepEqual(TOOLS.find(t=>t.name==='remote_admin')!.toRequest({repair:COMMAND,command,reason:'Print queue stuck'}),expected);
  assert.equal(recipe(COMMAND,'win32',command).command,command);
  for(const bad of ['',' ','a\u0000b','echo \u001b[2Jhidden','echo \u202Egnp.exe','x'.repeat(4001),'a\r\nb'])assert(!validCommand(bad),JSON.stringify(bad));
  assert.throws(()=>parseCliArgs(['admin','command','','reason']));
  // A command result keeps real output, cleaned. Listed repairs still ignore peer text.
  assert.deepEqual(receipt(COMMAND,'done',3,'line\r\n\u001b[31mred'),{result:'done',exitCode:3,output:'line\n[31mred'});
  assert.deepEqual(receipt(COMMAND,'done','3','x'),{result:'unconfirmed'});
  assert.equal(receipt('flush-dns','done',5,'peer text').output,'DNS cache flush returned success.');
  assert.equal(cleanOutput('y'.repeat(20000)).length,16001);
});

test('the Windows admin plan keeps the command out of plain text and under the command-line limit',async()=>{
  const {windowsPlan,psQuote}=await import('../main/repair');
  const plan=windowsPlan("Remove-Item 'C:\\x' ; exit 4","C:\\Users\\o'k\\zoop");
  assert(!plan.args.join(' ').includes('Remove-Item')&&plan.args.join(' ').includes('-Verb RunAs'));
  assert.equal(psQuote("a'b\u2019c"),"'a''b\u2019\u2019c'");
  const worst=windowsPlan('\u2019'.repeat(4000),'C:\\Users\\someone\\AppData\\Local\\Temp\\zoop-admin-abcdef');
  assert(worst.args.join(' ').length<32000);
});

test('PowerShell CLIXML error records become plain text',async()=>{
  const {plainErrors}=await import('../main/repair');
  const raw='#< CLIXML\r\n<Objs Version="1.1.0.1"><S S="Error">oops &lt;a&gt; &amp;lt;_x000D__x000A_</S><S S="Error">line 2 _x005F_x000D_</S></Objs>';
  assert.equal(plainErrors(raw),'oops <a> &lt;\r\nline 2 _x000D_');
  assert.equal(plainErrors('plain text'),'plain text');
});
