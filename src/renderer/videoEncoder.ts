// Both peers must understand MP4. Use a single stream for the entire
// recording so that pause/resume preserves the media clock and keyframes.
export function videoEncoder(stream:MediaStream, preferMp4:boolean):MediaRecorder {
  const options={videoBitsPerSecond:1_200_000,videoKeyFrameIntervalDuration:1000};
  const mimeType='video/mp4;codecs=avc1.420028';
  if(preferMp4 && MediaRecorder.isTypeSupported(mimeType)){
    try { return new MediaRecorder(stream,{...options,mimeType}); }
    catch { /* Some drivers advertise H.264 without an available encoder. */ }
  }
  return new MediaRecorder(stream,{...options,mimeType:'video/webm;codecs=vp8'});
}
