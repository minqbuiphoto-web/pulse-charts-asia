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

export const waveStyles={
  rays:{name:"Tia sáng",key:"waveColors",colors:["#ec5311","#ffae26","#fff6ae"],labels:["Ánh nền","Tia sáng","Lõi sáng"]},
  bars:{name:"Cột nhạc",key:"barColors",colors:["#ea22bf","#ffedac","#ff9626"],labels:["Bên trái","Tâm sáng","Bên phải"]},
  ribbon:{name:"Dải lượn",key:"ribbonColors",colors:["#643aff","#eb44ff","#ff692e"],labels:["Dải 1","Dải giữa","Dải 2"]}
} as const;
export type WaveStyle=keyof typeof waveStyles;
export const sampleLevels=Float32Array.from({length:count},(_,i)=>.12+.88*Math.abs(Math.sin(i*.15)*Math.cos(i*.42)));

export function drawSpectrum(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,time:number,style:WaveStyle,palette:readonly string[]){
  if(style==="bars")return drawBars(ctx,cx,levels,palette);
  if(style==="ribbon")return drawRibbon(ctx,cx,levels,time,palette);
  drawRays(ctx,cx,levels,palette);
}

// Cache a luminous vertical filament. Scale it with the measured energy of each bin.
let cachedBeam:{key:string;image:HTMLCanvasElement}|undefined;
function beam(palette:readonly string[]){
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

function drawRays(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,palette:readonly string[]){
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

function drawBars(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,palette:readonly string[]){
  ctx.save();
  ctx.translate(cx,956);
  const spread=304;
  const color=ctx.createLinearGradient(-spread,0,spread,0);
  color.addColorStop(0,palette[0]+"00");color.addColorStop(.14,palette[0]);
  color.addColorStop(.5,palette[1]);color.addColorStop(.86,palette[2]);color.addColorStop(1,palette[2]+"00");
  ctx.strokeStyle=color;ctx.lineCap="round";
  ctx.beginPath();ctx.moveTo(-spread,0);ctx.lineTo(spread,0);ctx.lineWidth=1.6;ctx.stroke();
  if(!levels||Math.max(...levels)<.003){ctx.restore();return}
  ctx.beginPath();
  let peak=0;
  for(let i=0;i<count;i++){
    const a=levels[i];
    peak=Math.max(peak,a);
    const x=(i/(count-1)*2-1)*spread;
    const h=1+76*a*(.62+.38*Math.sin(Math.PI*i/(count-1)));
    ctx.moveTo(x,-h);ctx.lineTo(x,h);
  }
  ctx.globalAlpha=.13;ctx.lineWidth=12;ctx.stroke();
  ctx.globalAlpha=.25;ctx.lineWidth=7;ctx.stroke();
  ctx.globalAlpha=1;ctx.lineWidth=3.5;ctx.stroke();
  const light=ctx.createRadialGradient(0,0,0,0,0,62);
  light.addColorStop(0,"#fffdeb");light.addColorStop(.14,palette[1]+"e6");
  light.addColorStop(.5,palette[2]+"48");light.addColorStop(1,palette[2]+"00");
  ctx.scale(1.2,.35+.4*peak);ctx.globalAlpha=.35+.65*peak;
  ctx.fillStyle=light;ctx.fillRect(-64,-64,128,128);ctx.restore();
}

function drawRibbon(ctx:CanvasRenderingContext2D,cx:number,levels:Float32Array|undefined,time:number,palette:readonly string[]){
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
