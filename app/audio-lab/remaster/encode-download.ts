import {AudioBufferSource,BufferTarget,Output,FlacOutputFormat,Mp3OutputFormat} from "mediabunny";

const registered=new Set<string>();
export async function encodeDownload(buffer:AudioBuffer,format:"mp3"|"flac"){
  if(!registered.has(format)){
    if(format==="flac")(await import("@mediabunny/flac-encoder")).registerFlacEncoder();
    else (await import("@mediabunny/mp3-encoder")).registerMp3Encoder();
    registered.add(format);
  }
  const target=new BufferTarget();
  const output=new Output({target,format:format==="flac"?new FlacOutputFormat():new Mp3OutputFormat()});
  const source=new AudioBufferSource(format==="flac"?{codec:"flac"}:{codec:"mp3",bitrate:320000});
  output.addAudioTrack(source);
  await output.start();
  try{
    await source.add(buffer);
    await output.finalize();
    if(!target.buffer?.byteLength)throw new Error("Empty output");
    return new Blob([target.buffer],{type:format==="flac"?"audio/flac":"audio/mpeg"});
  }catch(error){
    if(output.state==="started")await output.cancel();
    throw error;
  }
}
