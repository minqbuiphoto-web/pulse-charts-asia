import {spectrum} from "./spectrum";
import {AudioBufferSource, BufferTarget, CanvasSource, StreamTarget, canEncodeAudio, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output} from "mediabunny";
import {createScene, gapSeconds, height, loadArtwork, rotation, width, type Draft} from "./scene";

const codec="avc1.640028";
const bitrate=8_000_000;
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
    encoder.configure({codec,width,height,framerate:fps,bitrate,
      latencyMode:"realtime",avc:{format:"avc"}});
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

export async function exportPlaylist(draft:Draft,art:Awaited<ReturnType<typeof loadArtwork>>,signal:AbortSignal,progress:(message:string)=>void,totalSeconds:number,file?:FileSystemWritableFileStream){
  if(!window.VideoEncoder||!(await VideoEncoder.isConfigSupported({codec,width,height,framerate:fps,bitrate})).supported)throw new Error("Cần Chrome hoặc Edge hỗ trợ xuất H.264 ở 1920 × 1080 px.");
  if(!await canEncodeAudio("aac",{sampleRate,numberOfChannels:2,bitrate:384000})){
    (await import("@mediabunny/aac-encoder")).registerAacEncoder();
  }
  // Commit only after finalize succeeds. Cancelling a mux also closes its target.
  const target=file?new StreamTarget(new WritableStream({
    write:chunk=>file.write(chunk)
  }),{chunked:true}):new BufferTarget();
  const output=new Output({target,format:new Mp4OutputFormat({fastStart:"reserve"})});
  const audio=new AudioBufferSource({codec:"aac",bitrate:384000});
  const canvas=document.createElement("canvas");
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext("2d")!;
  // A spectrum changes on every frame. Keep the faster cyclic encoder for plain vinyl.
  const video=draft.waveform===false?new EncodedVideoPacketSource("avc"):
    new CanvasSource(canvas,{codec:"avc",fullCodecString:codec,bitrate,keyFrameInterval:2,latencyMode:"quality"});
  // Reserve the MP4 index up front, allowing for imprecise container durations.
  const limit=Math.ceil(totalSeconds*1.2)+30;
  output.addAudioTrack(audio,{maximumPacketCount:Math.ceil(limit*sampleRate/1024)});
  output.addVideoTrack(video,{frameRate:fps,maximumPacketCount:limit*fps});
  const silence=new AudioBuffer({length:sampleRate*gapSeconds,numberOfChannels:2,sampleRate});
  await output.start();
  let samples=0,frame=0;
  try{
    for(const [index,track] of draft.tracks.entries()){
      signal.throwIfAborted();
      progress("Đang dựng bài "+(index+1)+"/"+draft.tracks.length+" · "+track.title);
      const buffer=await stereo(track.audio!);
      const hasNext=index+1<draft.tracks.length;
      // Hold this sleeve and keep the record spinning until the next song starts.
      const startSample=samples;
      samples+=buffer.length+(hasNext?silence.length:0);
      const end=Math.round(samples*fps/sampleRate);
      if(end<=frame)throw new Error("File quá ngắn ở bài "+(index+1));
      const draw=createScene(draft,art,index);
      // Always start on an independent frame. Carry the rotation phase across songs.
      const first=frame;
      await audio.add(buffer);
      if(hasNext)await audio.add(silence);
      if(video instanceof CanvasSource){
        const measure=spectrum(buffer);
        while(frame<end){
          signal.throwIfAborted();
          const seconds=frame/fps;
          const trackTime=seconds-startSample/sampleRate;
          draw(ctx,seconds,measure(trackTime),trackTime);
          await video.add(seconds,1/fps,{keyFrame:frame===first});
          frame++;
          if(frame%fps===0)progress("Đang dựng bài "+(index+1)+"/"+draft.tracks.length+" · "+Math.floor(100*(frame-first)/(end-first))+"%");
        }
        continue;
      }
      const turn=await encodeTurn(draw,frame,Math.min(framesPerTurn,end-frame),signal);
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
