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

export const waveColors=["#ec5311","#ffae26","#fff6ae"];

// Cache a luminous vertical filament. Scale it with the measured energy of each bin.
let cachedBeam:{key:string;image:HTMLCanvasElement}|undefined;
function beam(palette:string[]){
  const key=palette.join();
  if(cachedBeam?.key===key)return cachedBeam.image;
  const image=document.createElement("canvas");
  image.width=40;image.height=240;
  const c=image.getContext("2d")!;
  c.translate(20,120);
  for(const [radius,index,opacity] of [[20,0,.24],[9,1,.45],[3,1,.96],[1.35,2,.96]] as const){
    const gradient=c.createLinearGradient(0,-120,0,120);
    for(const direction of [-1,1]){
      gradient.addColorStop(.5+direction*.5,palette[index]+"00");
      gradient.addColorStop(.5+direction*.3,palette[index]+(index===2?"18":"87"));
      gradient.addColorStop(.5+direction*.08,palette[index]+(index===2?"a6":"ff"));
    }
    gradient.addColorStop(.5,palette[index]);
    c.fillStyle=gradient;c.globalAlpha=opacity;
    c.beginPath();c.moveTo(0,-120);
    c.quadraticCurveTo(radius*.52,-25,radius,0);
    c.quadraticCurveTo(radius*.52,25,0,120);
    c.quadraticCurveTo(-radius*.52,25,-radius,0);
    c.quadraticCurveTo(-radius*.52,-25,0,-120);
    c.fill();
  }
  cachedBeam={key,image};
  return image;
}

export function drawSpectrum(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,palette=waveColors){
  const peak=levels?Math.max(...levels):0;
  const spread=322;
  ctx.save();
  ctx.translate(cx,956);
  const line=(color:string,thickness:number,opacity:number)=>{
    const gradient=ctx.createLinearGradient(-spread,0,spread,0);
    gradient.addColorStop(0,color+"00");gradient.addColorStop(.16,color);
    gradient.addColorStop(.84,color);gradient.addColorStop(1,color+"00");
    ctx.fillStyle=gradient;ctx.globalAlpha=opacity;ctx.fillRect(-spread,-thickness/2,spread*2,thickness);
  };
  if(levels&&peak>.003){
    const ray=beam(palette);
    const rays=(levels.length-1)*3;
    for(let i=1;i<rays;i++){
      const u=i/rays;
      const bin=Math.floor(i/3),mix=(i%3)/3;
      const power=levels[bin]*(1-mix)+levels[bin+1]*mix;
      // Fixed fine side rays prevent random flicker between successive frames.
      const main=i%3===0;
      const detail=.5+.5*Math.sin(i*31.47+i*i*.137);
      const edge=Math.min(1,Math.min(u,1-u)*8);
      const intensity=power*.88+peak*.12;
      const height=2+96*intensity*(main ? .66+.34*detail : .14+.5*detail);
      const w=main?28:14;
      ctx.globalAlpha=edge*Math.min(1,intensity*2)*(main?1:.6);
      ctx.drawImage(ray,(2*u-1)*spread-w/2,-height,w,height*2);
    }
    line(palette[0],18,.09*peak);
    line(palette[1],7,.35*peak);
  }
  line(palette[1],3,.65);
  line(palette[2],1.6,.55+.45*peak);
  ctx.restore();
}
