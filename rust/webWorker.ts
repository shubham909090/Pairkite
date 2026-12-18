import {createInterface} from 'node:readline';
import {WebLanes} from '../src/main/web';
const web=new WebLanes();
const lines=createInterface({input:process.stdin});
lines.once('close',()=>web.stop());
let started=false;
for await (const line of lines){
  try{
    const {site,request}=JSON.parse(line);
    if(!started){web.enable(site);started=true}
    const result=await web.run(request);
    process.stdout.write(JSON.stringify({result})+'\n');
  }catch(e){
    process.stdout.write(JSON.stringify({error:e instanceof Error?e.message:'Browser unavailable.'})+'\n');
  }
}
web.stop();
