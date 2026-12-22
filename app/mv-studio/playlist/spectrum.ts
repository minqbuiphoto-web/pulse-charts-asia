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

export function drawSpectrum(ctx:CanvasRenderingContext2D,cx:number,levels?:Float32Array){
  ctx.save();
  ctx.translate(cx,956);
  const spread=304;
  const glow=ctx.createRadialGradient(0,0,0,0,0,spread+62);
  glow.addColorStop(0,"#371129bc");glow.addColorStop(.42,"#59233772");glow.addColorStop(.75,"#71342a20");glow.addColorStop(1,"#7b391200");
  ctx.save();ctx.scale(1,.32);ctx.fillStyle=glow;ctx.fillRect(-370,-370,740,740);ctx.restore();
  const color=ctx.createLinearGradient(-spread,0,spread,0);
  for(const [at,hex] of [[0,"#c524ab00"],[.13,"#f041bf"],[.36,"#ff679b"],[.5,"#ffedac"],[.7,"#ff9432"],[.9,"#e47721"],[1,"#c8791000"]] as const)color.addColorStop(at,hex);
  ctx.strokeStyle=color;ctx.lineCap="round";
  ctx.beginPath();ctx.moveTo(-spread,0);ctx.lineTo(spread,0);ctx.lineWidth=1.6;ctx.stroke();
  ctx.beginPath();
  let peak=0;
  for(let i=0;i<count;i++){
    const a=levels?.[i]??0;
    peak=Math.max(peak,a);
    const x=(i/(count-1)*2-1)*spread;
    const h=1+76*a*(.62+.38*Math.sin(Math.PI*i/(count-1)));
    ctx.moveTo(x,-h);ctx.lineTo(x,h);
  }
  ctx.globalAlpha=.13;ctx.lineWidth=12;ctx.stroke();
  ctx.globalAlpha=.25;ctx.lineWidth=7;ctx.stroke();
  ctx.globalAlpha=1;ctx.lineWidth=3.5;ctx.stroke();
  const light=ctx.createRadialGradient(0,0,0,0,0,62);
  light.addColorStop(0,"#fffdeb");light.addColorStop(.14,"#ffdd76e6");
  light.addColorStop(.5,"#ff961948");light.addColorStop(1,"#ff8c0000");
  ctx.scale(1.2,.35+.4*peak);ctx.globalAlpha=.35+.65*peak;
  ctx.fillStyle=light;ctx.fillRect(-64,-64,128,128);ctx.restore();
}
