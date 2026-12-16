import {validate} from '../shared/validateNetwork';

// Imported on the owner's computer only. Never accept signaling settings or
// silently change a configured ICE list. The file stays in memory until quit.
export function importRelay(text:string):RTCIceServer[]{
  if(text.length>32768)throw Error('Relay file too large');
  let raw;
  try{raw=JSON.parse(text);}catch{throw Error('Invalid relay file');}
  const data=Array.isArray(raw)?{iceServers:raw}:raw;
  if(validate(data)||!data.iceServers||data.peerServer||data.iceServers.length>8)throw Error('Invalid relay settings');
  let relay=false;
  for(const server of data.iceServers){
    const urls=Array.isArray(server.urls)?server.urls:[server.urls];
    if(urls.length>8)throw Error('Too many endpoints');
    for(const url of urls){
      if(!/^(?:stun|turns?):(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url)) throw Error('Invalid relay endpoint');
      if(/^turns?:/i.test(url)){
        if(!server.username?.trim()||!server.credential?.trim())throw Error('Relay needs credentials');
        relay=true;
      }
    }
  }
  if(!relay)throw Error('No TURN endpoint');
  return data.iceServers;
}
