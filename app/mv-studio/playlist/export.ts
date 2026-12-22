import {AudioBufferSource, BufferTarget, StreamTarget, canEncodeAudio, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output} from "mediabunny";
import {createScene, height, loadArtwork, rotation, width, type Draft} from "./scene";

// VP9 keeps the odd 1337-pixel width without a padded column.
const codec="vp09.00.40.08";
const fps=30;
const sampleRate=48000;
const framesPerTurn=rotation*fps;

async function encodeTurn(draw:ReturnType<typeof createScene>, start:number, count:number, signal:AbortSignal){
  const canvas=document.createElement("canvas");
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext("2d")!;
  const packets:EncodedPacket[]=[];
  let metadata:EncodedVideoChunkMetadata|undefined;
  let failure:Error|undefined;
  const encoder=new VideoEncoder({
    output(chunk,meta){
      if(meta?.decoderConfig)metadata=meta;
      packets.push(EncodedPacket.fromEncodedChunk(chunk));
    },
    error(error){failure=error}
  });
  try{
    encoder.configure({codec,width,height,framerate:fps,bitrate:5_000_000,
      latencyMode:"quality"});
    for(let i=0;i<count;i++){
      signal.throwIfAborted();
      if(failure)throw failure;
      draw(ctx,(start+i)/fps);
      const frame=new VideoFrame(canvas,{timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)});
      try{encoder.encode(frame,{keyFrame:i===0})}finally{frame.close()}
      while(encoder.encodeQueueSize>4)await new Promise(resolve=>setTimeout(resolve,5));
    }
    await encoder.flush();
    if(packets.length!==count || packets[0].type!=="key" ||
       packets.some((p,i)=>Math.abs(p.timestamp-i/fps)>.001)){
      throw new Error("Máy đã bỏ khung hình. Hãy đóng các tác vụ dựng video khác rồi thử lại.");
    }
    return {packets,metadata};
  }finally{
    if(encoder.state!=="closed")encoder.close();
  }
}

async function stereo(file:File){
  const decoder=new OfflineAudioContext(2,1,sampleRate);
  const decoded=await decoder.decodeAudioData(await file.arrayBuffer());
  if(decoded.numberOfChannels===2)return decoded;
  const mixer=new OfflineAudioContext(2,decoded.length,sampleRate);
  const source=mixer.createBufferSource();
  source.buffer=decoded;source.connect(mixer.destination);source.start();
  return mixer.startRendering();
}

export async function exportPlaylist(draft:Draft,art:Awaited<ReturnType<typeof loadArtwork>>,signal:AbortSignal,progress:(message:string)=>void,file?:FileSystemWritableFileStream){
  if(!window.VideoEncoder||!(await VideoEncoder.isConfigSupported({codec,width,height,framerate:fps,bitrate:5_000_000})).supported)throw new Error("Cần Chrome hoặc Edge hỗ trợ xuất VP9 ở 1337 × 752 px.");
  if(!await canEncodeAudio("aac",{sampleRate,numberOfChannels:2,bitrate:256000})){
    (await import("@mediabunny/aac-encoder")).registerAacEncoder();
  }
  // Commit only after finalize succeeds. Cancelling a mux also closes its target.
  const target=file?new StreamTarget(new WritableStream({
    write:chunk=>file.write(chunk)
  }),{chunked:true}):new BufferTarget();
  const output=new Output({target,format:new Mp4OutputFormat({fastStart:false})});
  const audio=new AudioBufferSource({codec:"aac",bitrate:256000});
  const video=new EncodedVideoPacketSource("vp9");
  output.addAudioTrack(audio);
  output.addVideoTrack(video,{frameRate:fps});
  await output.start();
  let samples=0,frame=0;
  try{
    for(const [index,track] of draft.tracks.entries()){
      signal.throwIfAborted();
      progress("Đang dựng bài "+(index+1)+"/"+draft.tracks.length+" · "+track.title);
      const buffer=await stereo(track.audio!);
      samples+=buffer.length;
      const end=Math.round(samples*fps/sampleRate);
      if(end<=frame)throw new Error("File quá ngắn ở bài "+(index+1));
      const turn=await encodeTurn(createScene(draft,art,index),frame,Math.min(framesPerTurn,end-frame),signal);
      // Always start on an independent frame. Carry the rotation phase across songs.
      const first=frame;
      await audio.add(buffer);
      while(frame<end){
        signal.throwIfAborted();
        const i=(frame-first)%turn.packets.length;
        const packet=turn.packets[i].clone({timestamp:frame/fps,duration:1/fps,sequenceNumber:frame});
        await video.add(packet,i===0?turn.metadata:undefined);
        frame++;
      }
    }
    signal.throwIfAborted();
    progress("Đang hoàn tất MP4…");
    await output.finalize();
    signal.throwIfAborted();
    if(target instanceof StreamTarget){await file!.close();return null}
    if(!target.buffer?.byteLength)throw new Error("Không tạo được MP4.");
    return new Blob([target.buffer],{type:"video/mp4"});
  }catch(error){
    if(output.state==="started")await output.cancel();
    throw error;
  }
}
