import {worker} from '../agent/team';
import {AgentWorkspace} from '../agent/workspace';
import type {LocalRequest} from '../agent/tools';
import {parseEngineRequest,NO_GRANTS,type EngineRequest} from '../shared/protocol';
import {receiveCapture} from './receive';
import type {HostSession} from './hostSession';

// One local target per desktop process. No networking, peer selection or
// forwarding. All clients share the host's input lock and bounded read pool.
export class LocalDesktop {
  private workspace=new AgentWorkspace();
  private generation=0;
  private active=0;
  private capturing=false;
  private waiters=new Set<()=>void>();
  constructor(private host:HostSession,private media:string|(()=>string),
    private activity?:(step:EngineRequest,ok:boolean,result:unknown,elapsed:number,agent:string)=>void,
    private screen?:()=>import('../shared/protocol').ScreenState){}
  reset(){
    this.generation++;
    this.workspace.reset();
    for(const wake of this.waiters)wake();
  }
  async run(req:LocalRequest){
    const host=this.host;
    if(req?.kind==='session'){
      if(req.handoff!==undefined)throw Error('Handoff requires a remote session.');
      const ms=req.waitMs??0;
      if(!Number.isInteger(ms)||ms<0||ms>60000)throw Error('Invalid wait.');
      if(ms&&host.ownerControl){
        if(this.waiters.size>=16)throw Error('Too many local waiters.');
        await new Promise<void>(resolve=>{
          const wake=()=>{clearTimeout(timer);this.waiters.delete(wake);resolve()};
          const timer=setTimeout(wake,ms);
          this.waiters.add(wake);
        });
      }
      if(!host.isActive)return {target:'local',connected:false};
      return {target:'local',connected:true,stage:host.ownerControl?'owner-control':'ready',
        ...(this.screen ? {screen:this.screen()} : {}),
        grants:host.ownerControl?NO_GRANTS:host.currentGrants};
    }
    if(req?.kind!=='engine'||!req.request)throw Error('Use a local desktop command.');
    if(this.active>=16)throw Error('Local queue full. Nothing was sent.');
    if(!host.isActive)throw Error('Local access ended. Nothing was sent. Check the local session.');
    if(host.ownerControl)throw Error('The owner has control. Nothing was sent. Wait for handback with local wait, then take fresh snapshots.');
    const agent=worker(req.request.agent);
    const token=this.generation;
    const send=async (step:EngineRequest)=>{
      if(token!==this.generation)throw Error('Control changed. Recheck local session.');
      const start=performance.now();
      const reply=await host.handle(step);
      if(token!==this.generation)throw Error('Control changed. Check the result before continuing.');
      this.activity?.(step,reply.ok,reply.ok?reply.result:undefined,Math.round(performance.now()-start),agent);
      if(!reply.ok)throw Error(reply.error);
      return reply.result;
    };
    const capture=async(raw:Record<string,unknown>)=>{
      if(this.capturing)throw Error('Another capture is active. Nothing was sent.');
      const step=parseEngineRequest({...raw,format:'mp4'});
      if(step.op!=='visual'||!['photo','point','gesture','clip'].includes(step.action))throw Error('Invalid local capture.');
      this.capturing=true;
      try{
        return await receiveCapture(step,await send(step),this.media,send,req.request.savePhoto===true);
      }finally{this.capturing=false}
    };
    this.active++;
    try{
      if(req.request.op==='visual')return await this.workspace.visual(req.request,capture);
      return await this.workspace.run(req,send,windowId=>capture({op:'visual',action:'photo',windowId}));
    }finally{this.active--}
  }
}
