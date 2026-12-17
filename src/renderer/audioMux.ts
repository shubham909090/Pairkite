// Native playback samples stay on the host. Send ordinary fragmented MP4
// so existing clients can save it without an audio-specific wire protocol.
import {Muxer,StreamTarget} from 'mp4-muxer';
export type SoundPull=()=>Promise<{rate:number;pcm:string}>;

export function audioMux(width:number,height:number,read:SoundPull,push:(bytes:Uint8Array)=>void,fail:()=>void){
  let offset=0,epoch=0,sent=0,live=true,ready=false;
  const mux=new Muxer({
    target:new StreamTarget({onData(data,pos){
      if(pos!==offset)throw Error('Non-sequential MP4');
      offset+=data.length;
      push(data);
    }}),
    video:{codec:'avc',width,height},
    audio:{codec:'aac',numberOfChannels:1,sampleRate:48000},
    fastStart:'fragmented',minFragmentDuration:0.7,firstTimestampBehavior:'offset'
  });
  const encoder=new AudioEncoder({
    // WebKit may return a full CoreAudio cookie in description. The MP4
    // descriptor needs only AudioSpecificConfig for AAC-LC, 48 kHz mono.
    output(chunk){if(live)try{mux.addAudioChunk(chunk,{decoderConfig:{
      codec:'mp4a.40.2',numberOfChannels:1,sampleRate:48000,description:new Uint8Array([0x11,0x88])
    }});}catch{fail();}},
    error:fail
  });
  encoder.configure({codec:'mp4a.40.2',numberOfChannels:1,sampleRate:48000,bitrate:96000});
  // Use the active video clock, including on devices that emit no samples
  // while silent. Pad missing time, never backlog or replay an old interval.
  function feed(ms:number,pcm='',rate=48000){
    const n=ms*48-sent;
    if(n<=0)return;
    if(n>48000*3||encoder.encodeQueueSize>32)throw Error('Audio stalled');
    const data=new Float32Array(n);
    const bytes=Uint8Array.from(atob(pcm),c=>c.charCodeAt(0));
    const view=new DataView(bytes.buffer);
    for(let i=n-1;i>=0;i--){
      const index=bytes.length-2-2*Math.floor((n-1-i)*rate/48000);
      if(index<0)break;
      data[i]=view.getInt16(index,true)/32768;
    }
    const packet=new AudioData({format:'f32-planar',sampleRate:48000,numberOfFrames:n,numberOfChannels:1,
      timestamp:Math.round(sent*1e6/48000),data});
    try{encoder.encode(packet);sent+=n;}finally{packet.close();}
  }
  let pending:Promise<void>|undefined;
  return {
    video(chunk:EncodedVideoChunk,meta?:EncodedVideoChunkMetadata){mux.addVideoChunk(chunk,meta);},
    tick(ms:number){
      if(pending)return;
      const token=epoch;
      pending=read().then(({rate,pcm})=>{
        if(!live||token!==epoch)return;
        if(rate>0)ready=true;
        if(!ready && ms>2500)throw Error('No computer audio');
        feed(ms,pcm,rate);
      }).catch(()=>{if(live&&epoch===token)fail();}).finally(()=>{pending=undefined;});
    },
    hold(){epoch++;},
    async finish(end:number){
      await pending;
      if(!live)return;
      if(!ready)throw Error('Audio unavailable');
      feed(end);
      await encoder.flush();
      if(live)mux.finalize();
    },
    close(){live=false;epoch++;if(encoder.state!=='closed')encoder.close();}
  };
}
