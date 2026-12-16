import {analyzeAuto,applySectionEQ} from "./auto-suno.js";
// Adapted from Suno Song Remaster (ISC); see NOTICE.md.
import {AUDIO_CONSTANTS,DEFAULT_SETTINGS} from "./audioConstants.js";
import {measureLUFS,calculateNormalizationGain} from "./lufs.js";
import {encodeWAV} from "./wavEncoder.js";
function configureEQNodes(nodes) {
  nodes.eqLow.type = 'lowshelf';
  nodes.eqLow.frequency.value = AUDIO_CONSTANTS.FREQ_LOW;

  nodes.eqLowMid.type = 'peaking';
  nodes.eqLowMid.frequency.value = AUDIO_CONSTANTS.FREQ_LOW_MID;
  nodes.eqLowMid.Q.value = 1;

  nodes.eqMid.type = 'peaking';
  nodes.eqMid.frequency.value = AUDIO_CONSTANTS.FREQ_MID;
  nodes.eqMid.Q.value = 1;

  nodes.eqHighMid.type = 'peaking';
  nodes.eqHighMid.frequency.value = AUDIO_CONSTANTS.FREQ_HIGH_MID;
  nodes.eqHighMid.Q.value = 1;

  nodes.eqHigh.type = 'highshelf';
  nodes.eqHigh.frequency.value = AUDIO_CONSTANTS.FREQ_HIGH;
}
function configureFilterNodes(nodes, settings = null) {
  const s = settings || {};

  nodes.highpass.type = 'highpass';
  nodes.highpass.frequency.value = (s.cleanLowEnd !== undefined ? s.cleanLowEnd : true)
    ? AUDIO_CONSTANTS.HIGHPASS_FREQ : 1;
  nodes.highpass.Q.value = 0.7;

  nodes.lowshelf.type = 'peaking';
  nodes.lowshelf.frequency.value = AUDIO_CONSTANTS.MUD_CUT_FREQ;
  nodes.lowshelf.Q.value = 1.5;
  nodes.lowshelf.gain.value = s.cutMud ? -3 : 0;

  nodes.highshelf.type = 'highshelf';
  nodes.highshelf.frequency.value = AUDIO_CONSTANTS.AIR_FREQ;
  nodes.highshelf.gain.value = s.addAir ? 2.5 : 0;

  nodes.midPeak.type = 'peaking';
  nodes.midPeak.frequency.value = AUDIO_CONSTANTS.HARSHNESS_FREQ_1;
  nodes.midPeak.Q.value = AUDIO_CONSTANTS.HARSHNESS_Q_4K;
  nodes.midPeak.gain.value = s.tameHarsh ? AUDIO_CONSTANTS.HARSHNESS_GAIN_4K : 0;

  nodes.midPeak2.type = 'peaking';
  nodes.midPeak2.frequency.value = AUDIO_CONSTANTS.HARSHNESS_FREQ_2;
  nodes.midPeak2.Q.value = AUDIO_CONSTANTS.HARSHNESS_Q_6K;
  nodes.midPeak2.gain.value = s.tameHarsh ? AUDIO_CONSTANTS.HARSHNESS_GAIN_6K : 0;

  if (s.glueCompression) {
    nodes.compressor.threshold.value = AUDIO_CONSTANTS.GLUE_THRESHOLD;
    nodes.compressor.knee.value = 10;
    nodes.compressor.ratio.value = AUDIO_CONSTANTS.GLUE_RATIO;
    nodes.compressor.attack.value = AUDIO_CONSTANTS.GLUE_ATTACK;
    nodes.compressor.release.value = AUDIO_CONSTANTS.GLUE_RELEASE;
  } else {
    nodes.compressor.threshold.value = AUDIO_CONSTANTS.GLUE_THRESHOLD;
    nodes.compressor.knee.value = 10;
    nodes.compressor.ratio.value = AUDIO_CONSTANTS.GLUE_RATIO;
    nodes.compressor.attack.value = AUDIO_CONSTANTS.GLUE_ATTACK;
    nodes.compressor.release.value = AUDIO_CONSTANTS.GLUE_RELEASE;
    // Will be overridden by updateAudioChain for preview
  }

  nodes.limiter.threshold.value = -1;
  nodes.limiter.knee.value = 0;
  nodes.limiter.ratio.value = AUDIO_CONSTANTS.LIMITER_RATIO;
  nodes.limiter.attack.value = AUDIO_CONSTANTS.LIMITER_ATTACK;
  nodes.limiter.release.value = AUDIO_CONSTANTS.LIMITER_RELEASE;

  // "Center Bass": high-pass the side (stereo difference) signal so low
  // frequencies collapse to mono. Freq of 1 Hz is effectively transparent.
  nodes.sideHighpass.type = 'highpass';
  nodes.sideHighpass.frequency.value = s.centerBass ? AUDIO_CONSTANTS.BASS_MONO_FREQ : 1;
  nodes.sideHighpass.Q.value = 0.7;
}
function createProcessingNodes(ctx) {
  const nodes = {};
  nodes.inputGain = ctx.createGain();
  nodes.gain = ctx.createGain();
  nodes.normGain = ctx.createGain();
  nodes.highpass = ctx.createBiquadFilter();
  nodes.lowshelf = ctx.createBiquadFilter();
  nodes.highshelf = ctx.createBiquadFilter();
  nodes.midPeak = ctx.createBiquadFilter();
  nodes.midPeak2 = ctx.createBiquadFilter();
  nodes.compressor = ctx.createDynamicsCompressor();
  nodes.limiter = ctx.createDynamicsCompressor();
  nodes.ceilingClip = ctx.createWaveShaper(); // brickwall clamp after the limiter
  nodes.ceilingClip.oversample = '4x';

  // Stereo width processing (mid-side)
  nodes.stereoSplitter = ctx.createChannelSplitter(2);
  nodes.stereoMerger = ctx.createChannelMerger(2);
  nodes.midGain = ctx.createGain();
  nodes.sideGain = ctx.createGain();
  nodes.leftToMid = ctx.createGain();
  nodes.rightToMid = ctx.createGain();
  nodes.leftToSide = ctx.createGain();
  nodes.rightToSide = ctx.createGain();
  nodes.midToLeft = ctx.createGain();
  nodes.midToRight = ctx.createGain();
  nodes.sideToLeft = ctx.createGain();
  nodes.sideToRight = ctx.createGain();
  nodes.sideHighpass = ctx.createBiquadFilter(); // "Center Bass": mono the low end

  // 5-band EQ
  nodes.eqLow = ctx.createBiquadFilter();
  nodes.eqLowMid = ctx.createBiquadFilter();
  nodes.eqMid = ctx.createBiquadFilter();
  nodes.eqHighMid = ctx.createBiquadFilter();
  nodes.eqHigh = ctx.createBiquadFilter();

  return nodes;
}
async function processAudioOffline(inputBuffer, settings) {

  const targetSampleRate = settings.sampleRate;
  const numChannels = 2;

  const outputLength = Math.ceil(inputBuffer.length * targetSampleRate / inputBuffer.sampleRate);
  const delay = settings.glueCompression ? Math.floor(targetSampleRate * .006) : 0;

  const offlineCtx = new OfflineAudioContext(numChannels, outputLength + delay, targetSampleRate);

  const source = offlineCtx.createBufferSource();
  source.buffer = inputBuffer;

  // Use shared node factory
  const nodes = createProcessingNodes(offlineCtx);

  // Configure input gain
  const inputGainDb = settings.inputGain || 0;
  nodes.inputGain.gain.value = Math.pow(10, inputGainDb / 20);

  // Configure EQ
  configureEQNodes(nodes);
  nodes.eqLow.gain.value = settings.eqLow;
  nodes.eqLowMid.gain.value = settings.eqLowMid;
  nodes.eqMid.gain.value = settings.eqMid;
  nodes.eqHighMid.gain.value = settings.eqHighMid;
  nodes.eqHigh.gain.value = settings.eqHigh;

  // Configure filters using shared function
  configureFilterNodes(nodes, settings);
  if(settings.plan)applySectionEQ(nodes,settings.plan);

  // Glue compressor config
  if (settings.glueCompression) {
    nodes.compressor.threshold.value = AUDIO_CONSTANTS.GLUE_THRESHOLD;
    nodes.compressor.knee.value = 10;
    nodes.compressor.ratio.value = AUDIO_CONSTANTS.GLUE_RATIO;
    nodes.compressor.attack.value = AUDIO_CONSTANTS.GLUE_ATTACK;
    nodes.compressor.release.value = AUDIO_CONSTANTS.GLUE_RELEASE;
  } else {
    nodes.compressor.threshold.value = 0;
    nodes.compressor.ratio.value = 1;
  }

  // Pass 1 renders tonal shaping + dynamics + stereo width WITHOUT the limiter
  // and WITHOUT normalization gain. Normalization is measured and applied
  // afterwards, then the limiter runs as a final pass — so make-up gain can
  // never push peaks past the true-peak ceiling.
  nodes.normGain.gain.value = 1.0;

  // Configure stereo width via mid-side nodes
  const stereoWidth = settings.stereoWidth !== undefined ? settings.stereoWidth : 100;
  const sideLevel = stereoWidth / 100;

  // Connect the chain including mid-side processing (no limiter here)
  source
    .connect(nodes.inputGain)
    .connect(nodes.highpass)
    .connect(nodes.eqLow)
    .connect(nodes.eqLowMid)
    .connect(nodes.eqMid)
    .connect(nodes.eqHighMid)
    .connect(nodes.eqHigh)
    .connect(nodes.lowshelf)
    .connect(nodes.midPeak)
    .connect(nodes.midPeak2)
    .connect(nodes.highshelf);

  // Mid-side stereo width processing (same as preview chain)
  const shaped = settings.glueCompression ? nodes.highshelf.connect(nodes.compressor) : nodes.highshelf;
  shaped.connect(nodes.stereoSplitter);

  nodes.stereoSplitter.connect(nodes.leftToMid, 0);
  nodes.stereoSplitter.connect(nodes.rightToMid, 1);
  nodes.leftToMid.gain.value = 0.5;
  nodes.rightToMid.gain.value = 0.5;
  nodes.leftToMid.connect(nodes.midGain);
  nodes.rightToMid.connect(nodes.midGain);

  nodes.stereoSplitter.connect(nodes.leftToSide, 0);
  nodes.stereoSplitter.connect(nodes.rightToSide, 1);
  nodes.leftToSide.gain.value = 0.5;
  nodes.rightToSide.gain.value = -0.5;
  nodes.leftToSide.connect(nodes.sideGain);
  nodes.rightToSide.connect(nodes.sideGain);

  nodes.midGain.gain.value = 1;
  nodes.sideGain.gain.value = sideLevel;

  nodes.midToLeft.gain.value = 1;
  nodes.midToRight.gain.value = 1;
  nodes.sideToLeft.gain.value = 1;
  nodes.sideToRight.gain.value = -1;

  nodes.midGain.connect(nodes.midToLeft);
  nodes.midGain.connect(nodes.midToRight);
  // Side passes through the "Center Bass" high-pass before distribution
  nodes.sideGain.connect(nodes.sideHighpass);
  nodes.sideHighpass.connect(nodes.sideToLeft);
  nodes.sideHighpass.connect(nodes.sideToRight);

  nodes.midToLeft.connect(nodes.stereoMerger, 0, 0);
  nodes.sideToLeft.connect(nodes.stereoMerger, 0, 0);
  nodes.midToRight.connect(nodes.stereoMerger, 0, 1);
  nodes.sideToRight.connect(nodes.stereoMerger, 0, 1);

  nodes.stereoMerger
    .connect(nodes.normGain)
    .connect(offlineCtx.destination);

  source.start(0);

  let renderedBuffer = await offlineCtx.startRendering();
  if(delay){
    const aligned = new AudioBuffer({length:outputLength,numberOfChannels:2,sampleRate:targetSampleRate});
    for(let ch=0;ch<2;ch++)aligned.copyToChannel(renderedBuffer.getChannelData(ch).subarray(delay),ch);
    renderedBuffer=aligned;
  }

  // Loudness normalization — measured on the fully processed (pre-limiter)
  // signal and applied before the limiter runs.
  if (settings.normalizeLoudness) {
    const lufsResult = measureLUFS(renderedBuffer);
    const targetLufs = settings.targetLufs || AUDIO_CONSTANTS.TARGET_LUFS;
    const normGain = calculateNormalizationGain(lufsResult.integratedLUFS, targetLufs);

    if (normGain !== 1.0 && isFinite(normGain)) {
      for (let ch = 0; ch < renderedBuffer.numberOfChannels; ch++) {
        const channelData = renderedBuffer.getChannelData(ch);
        for (let i = 0; i < channelData.length; i++) {
          channelData[i] *= normGain;
        }
      }
    }
  }

  if(settings.truePeakLimit) limitStereo(renderedBuffer,settings.truePeakCeiling-.25);
  return renderedBuffer;
}

// Linked look-ahead with no added delay. The deque tracks the next 4 ms of peaks.
function limitStereo(buffer,ceiling){
  const l=buffer.getChannelData(0),r=buffer.getChannelData(1);
  const limit=10**(ceiling/20),look=Math.round(buffer.sampleRate*.004);
  const peaks=new Float32Array(look+2),indices=new Int32Array(look+2);
  let head=0,tail=0,gain=1;
  const release=Math.exp(-1/(buffer.sampleRate*.075));
  for(let i=0;i<l.length+look;i++){
    const out=i-look;
    while(head<tail && indices[head%peaks.length]<out)head++;
    if(i<l.length){
      const p=Math.max(Math.abs(l[i]),Math.abs(r[i]));
      while(tail>head && peaks[(tail-1)%peaks.length]<=p)tail--;
      peaks[tail%peaks.length]=p;
      indices[tail++%peaks.length]=i;
    }
    if(out<0)continue;
    const target=limit/Math.max(limit,peaks[head%peaks.length]);
    gain=Math.min(target,1-(1-gain)*release);
    l[out]*=gain;
    r[out]*=gain;
  }
}

async function measureTruePeakDb(buffer){
  let peak=0;
  const block=buffer.sampleRate*12;
  for(let start=0;start<buffer.length;start+=block){
    const from=Math.max(0,start-64),to=Math.min(buffer.length,start+block+64);
    const ctx=new OfflineAudioContext(2,(to-from)*4,buffer.sampleRate*4);
    const src=ctx.createBufferSource();
    src.buffer=buffer;
    src.connect(ctx.destination);
    src.start(0,from/buffer.sampleRate);
    const up=await ctx.startRendering();
    for(let ch=0;ch<2;ch++){
      const data=up.getChannelData(ch);
      for(let i=(start-from)*4;i<Math.min(data.length,(start+block-from)*4);i++)peak=Math.max(peak,Math.abs(data[i]));
    }
  }
  return 20*Math.log10(peak);
}

export async function decodeTrack(file){
  const decoder=new OfflineAudioContext(2,1,44100);
  const buffer=await decoder.decodeAudioData(await file.arrayBuffer());
  if(buffer.duration<.4||buffer.duration>900)throw new Error("Chọn bài từ 0,4 giây đến 15 phút.");
  if(buffer.numberOfChannels>2)throw new Error("Hãy chọn bản mono hoặc stereo.");
  if(buffer.numberOfChannels===2)return buffer;
  const stereo=decoder.createBuffer(2,buffer.length,44100);
  for(let ch=0;ch<2;ch++)stereo.copyToChannel(buffer.getChannelData(0),ch);
  return stereo;
}

export async function remasterFile(file,options){
  const input=await decodeTrack(file);
  const before=measureLUFS(input).integratedLUFS;
  if(!Number.isFinite(before))throw new Error("Không đo được âm thanh trong file này.");
  const plan=options.auto?analyzeAuto(input,options.genre):undefined;
  const settings={...DEFAULT_SETTINGS,...(plan?{plan,stereoWidth:plan.stereoWidth,targetLufs:options.targetLufs}:options),
    sampleRate:44100,bitDepth:24,normalizeLoudness:true,truePeakLimit:true,truePeakCeiling:-1,centerBass:true};
  const output=await processAudioOffline(input,settings);
  let peak=await measureTruePeakDb(output);
  // Small margin for variation between true-peak oversampling filters.
  if(peak>-1.25){
    const gain=10**((-1.25-peak)/20);
    for(let ch=0;ch<2;ch++){
      const data=output.getChannelData(ch);
      for(let i=0;i<data.length;i++)data[i]*=gain;
    }
    peak=-1.25;
  }
  const after=measureLUFS(output).integratedLUFS;
  const blob=new Blob([encodeWAV(output,{bitDepth:24})],{type:"audio/wav"});
  return {blob,input,output,before,after,peak,sections:plan?.sections||[],width:settings.stereoWidth};
}

export async function compareMatch(file,blob){
  const input=await decodeTrack(file),output=await decodeTrack(blob);
  return {blob,input,output,before:measureLUFS(input).integratedLUFS,after:measureLUFS(output).integratedLUFS,
    peak:await measureTruePeakDb(output),sections:[]};
}
