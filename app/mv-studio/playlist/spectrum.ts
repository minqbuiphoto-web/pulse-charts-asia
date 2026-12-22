import FFT from "fft.js";

const size=2048;
const count=65;
const windowGain=Float32Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));

// Use the same PCM analysis at the playhead in preview and at each MP4 frame.
export function spectrum(buffer:AudioBuffer){
  const fft=new FFT(size);
  const samples=new Float32Array(size),bins=fft.createComplexArray();
  const levels=new Float32Array(count),peaks=new Float32Array(count);
  const channels=Array.from({length:Math.min(2,buffer.numberOfChannels)},(_,i)=>buffer.getChannelData(i));
  const edges=Array.from({length:count+1},(_,i)=>Math.min(size/2,Math.round(2*Math.pow(300,i/count))));
  let last=-1;
  return (seconds:number)=>{
    const t=Math.round(seconds*buffer.sampleRate);
    if(t===last)return levels;
    const dt=(t-last)/buffer.sampleRate;
    if(dt<0||dt>.25)levels.fill(0);
    last=t;
    peaks.fill(0);
    if(t>=0&&t<buffer.length){
      // Measure channels separately so out-of-phase stereo cannot cancel.
      for(const channel of channels){
        for(let j=0;j<size;j++)samples[j]=(channel[t+j-size/2]??0)*windowGain[j];
        fft.realTransform(bins,samples);
        for(let i=0;i<count;i++){
          const end=Math.max(edges[i]+1,edges[i+1]);
          let power=0;
          for(let k=edges[i];k<end;k++)power+=bins[2*k]**2+bins[2*k+1]**2;
          const gain=(4/size)*(1+2*i/count);
          peaks[i]=Math.max(peaks[i],Math.sqrt(power)*gain);
        }
      }
    }
    const release=Math.exp(-Math.max(0,dt)*14);
    for(let i=0;i<count;i++){
      const amp=peaks[i]+.23*((peaks[i-1]||0)+(peaks[i+1]||0));
      const value=Math.min(1,Math.max(0,Math.log1p(amp*26)/3.18));
      levels[i]=Math.max(value,levels[i]*release);
    }
    return levels;
  };
}

export const waveColors=["#643aff","#eb44ff","#ff692e"];

// Each strand interpolates between the same three audio-driven curves.
// Offset the phase across the strands so the bundle twists at zero crossings.
export function drawSpectrum(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,time:number,palette=waveColors){
  const bands=[0,0,0,0,0,0];
  if(levels){
    for(let i=0;i<levels.length;i++){
      const band=Math.floor(i/11);
      bands[band]=Math.max(bands[band],levels[i]);
    }
  }
  const peak=Math.max(...bands);
  const energy=(peak+bands.reduce((a,b)=>a+b,0)/6)*.5;
  const spread=324;
  ctx.save();
  ctx.translate(cx,955);
  ctx.lineJoin="round";ctx.lineCap="round";
  if(peak<.003){
    // No artificial motion during a silent track or the inter-song gap.
    const line=ctx.createLinearGradient(-spread,0,spread,0);
    line.addColorStop(0,palette[0]+"00");line.addColorStop(.5,palette[1]);line.addColorStop(1,palette[2]+"00");
    ctx.strokeStyle=line;ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(-spread,0);ctx.lineTo(spread,0);ctx.stroke();
    ctx.restore();return;
  }
  const paths:Path2D[]=[];
  const steps=160;
  for(let j=0;j<13;j++){
    const z=(j-6)/6;
    const path=new Path2D();
    for(let i=0;i<=steps;i++){
      const u=i/steps, x=(u*2-1)*spread;
      const bin=u*5,lo=Math.floor(bin);
      const band=bands[lo]+(bands[Math.min(5,lo+1)]-bands[lo])*(bin-lo);
      const envelope=Math.pow(Math.sin(Math.PI*u),.72)*(.43*peak+.32*band+.25*energy);
      const phase=u*25-time*3.3;
      const body=Math.sin(phase+z*1.8+1.1*Math.sin(u*8+time*1.4));
      const detail=Math.sin(u*48+time*4.1+z*.65);
      const sweep=Math.sin(u*13+time*2.1-z*1.7);
      const y=envelope*(body*40+detail*(9+bands[4]*9)+sweep*(15+bands[1]*8));
      if(!i)path.moveTo(x,y);else path.lineTo(x,y);
    }
    paths.push(path);
  }
  // Soft coloured halos sit behind the fine filaments, with no opaque panel.
  for(const halo of [true,false]){
    paths.forEach((path,j)=>{
      const z=j/12;
      const edge=palette[j<6?0:2],middle=palette[1];
      const gradient=ctx.createLinearGradient(-spread,0,spread,0);
      gradient.addColorStop(0,edge+"00");gradient.addColorStop(.19,edge);
      gradient.addColorStop(.35+.29*z,middle);
      gradient.addColorStop(.81,palette[j<6?2:0]);gradient.addColorStop(1,palette[j<6?2:0]+"00");
      ctx.strokeStyle=gradient;
      ctx.globalAlpha=halo ? .085 : (j===6 ? .98 : .77);
      ctx.lineWidth=halo?13:(j===6?2.8:1.75);
      ctx.stroke(path);
      if(!halo&&j===6){
        ctx.strokeStyle="#ffffff";ctx.globalAlpha=.55*energy;ctx.lineWidth=1;ctx.stroke(path);
      }
    });
  }
  ctx.restore();
}
