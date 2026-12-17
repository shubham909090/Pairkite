import type {HarborApi} from '../preload/preload';

// A single host-side mix. Nothing is routed to the speakers. Recorders
// clone the output track, so muting the viewer never stops a recording.
export async function electronSound(api:HarborApi,computer:boolean,mic:boolean,valid:()=>boolean,ended:()=>void){
  const tracks:MediaStreamTrack[]=[];
  let ctx:AudioContext|undefined, lease:number|undefined;
  let samples:number[]=[],live=false,recording=false,closed=false;
  function sync(){for(const track of tracks)track.enabled=!closed && (live||recording);}
  function close(){
    closed=true;
    clearTimeout(lease);samples=[];
    tracks.forEach(t=>t.stop());
    if(ctx)void ctx.close().catch(()=>{});
  }
  async function take(stream:MediaStream){
    stream.getVideoTracks().forEach(t=>t.stop());
    const [track,...others]=stream.getAudioTracks();
    others.forEach(t=>t.stop());
    if(!track)throw Error('No audio track');
    tracks.push(track);
    track.enabled=false;
    track.onended=()=>{if(!closed)ended();};
    if(!valid())throw Error('Sharing changed');
  }
  try{
    if(computer){
      await api.visual.armSound();
      if(!valid())throw Error('Sharing changed');
      await take(await navigator.mediaDevices.getDisplayMedia({video:true,audio:true}));
    }
    if(mic){
      await api.visual.armMic();
      if(!valid())throw Error('Sharing changed');
      await take(await navigator.mediaDevices.getUserMedia({video:false,audio:{echoCancellation:true}}));
    }
    const audio=ctx=new AudioContext({sampleRate:24000});
    const dest=audio.createMediaStreamDestination();
    const gain=audio.createGain();
    gain.gain.value=1/tracks.length;
    for(const track of tracks)audio.createMediaStreamSource(new MediaStream([track])).connect(gain);
    gain.connect(dest);
    // Keep at most 400ms and output silence to the local audio sink.
    const reader=audio.createScriptProcessor(1024,1,1);
    gain.connect(reader);reader.connect(audio.destination);
    reader.onaudioprocess=e=>{
      if(!live||closed)return;
      for(const v of e.inputBuffer.getChannelData(0))samples.push(Math.min(32767,Math.max(-32768,Math.round(v*32767))));
      if(samples.length>9600)samples.splice(0,samples.length-9600);
    };
    await audio.resume();
    if(!valid())throw Error('Sharing changed');
    return {
      close,
      record(on:boolean){recording=on;sync();},
      attach(stream:MediaStream){stream.addTrack(dest.stream.getAudioTracks()[0].clone());recording=true;sync();},
      listen(on:boolean){
        clearTimeout(lease);
        live=on;sync();
        const bytes=new Uint8Array(Int16Array.from(samples).buffer);
        samples=[];
        if(!on)return '';
        lease=window.setTimeout(()=>{samples=[];live=false;sync();},600);
        return btoa(String.fromCharCode(...bytes));
      }
    };
  }catch(e){close();throw e;}
}
