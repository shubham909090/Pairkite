// Only classify supported containers. Never accept an extension from a peer.
export function videoExtension(bytes:Buffer):'.mp4'|'.webm' {
  if(bytes.toString('hex',0,4)==='1a45dfa3')return '.webm';
  if(bytes.length>=16 && bytes.readUInt32BE(0)>=16 && bytes.readUInt32BE(0)<=bytes.length &&
      bytes.toString('latin1',4,8)==='ftyp' && /^(isom|iso[2-9]|mp4[12]|avc1)$/.test(bytes.toString('latin1',8,12)))return '.mp4';
  throw Error('Unexpected capture format.');
}
