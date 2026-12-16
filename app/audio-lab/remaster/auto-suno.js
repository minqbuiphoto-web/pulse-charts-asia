import FFT from "fft.js";

// Conservative starting points, not measurements from a commercial catalogue.
// Relative power thresholds for low mids, presence and treble, then side gain.
const profiles = {
  balanced: [0.32, 0.19, 0.075, 105],
  chinese: [0.30, 0.17, 0.070, 106],
  period: [0.34, 0.16, 0.065, 104],
  ballad: [0.32, 0.16, 0.065, 105],
  pop: [0.29, 0.20, 0.080, 107],
  rock: [0.33, 0.24, 0.090, 103],
  edm: [0.27, 0.21, 0.100, 104],
  beat: [0.34, 0.21, 0.085, 103],
};

const size = 2048;
const windowFn = Float64Array.from({length:size}, (_,i)=>0.5-0.5*Math.cos(2*Math.PI*i/size));
const db = power => 10*Math.log10(Math.max(power,1e-12));
const clamp = (x,limit) => Math.max(0, Math.min(limit,x));
const round = x => Math.round(x*10)/10;

function scan(buffer) {
  const rate=buffer.sampleRate;
  const left=buffer.getChannelData(0), right=buffer.getChannelData(buffer.numberOfChannels-1);
  const fft=new FFT(size), values=new Float64Array(size), bins=fft.createComplexArray();
  const power=new Float64Array(size/2);
  const frames=[];
  let mid=0,side=0;
  for(let offset=0;offset<buffer.length;offset+=size){
    const bands=[0,0,0,0,0];
    power.fill(0);
    for(let channel=0;channel<buffer.numberOfChannels;channel++){
      const pcm=buffer.getChannelData(channel);
      for(let i=0;i<size;i++)values[i]=(pcm[offset+i]||0)*windowFn[i];
      fft.realTransform(bins,values);
      for(let k=1;k<power.length;k++)power[k]+=bins[k*2]**2+bins[k*2+1]**2;
    }
    for(let i=offset;i<Math.min(offset+size,left.length);i+=8){
      mid+=(left[i]+right[i])**2;
      side+=(left[i]-right[i])**2;
    }
    let peakBin=0;
    for(let k=2;k<power.length;k++){
      const hz=k*rate/size;
      if(hz>17000)break;
      bands[hz<170?0:hz<500?1:hz<2600?2:hz<5800?3:4]+=power[k];
      if(hz>6200 && hz<14500 && power[k]>power[peakBin])peakBin=k;
    }
    const total=bands.reduce((a,b)=>a+b,0);
    let floor=0;
    for(let j=3;j<=10;j++)floor+=(power[peakBin-j]||0)+(power[peakBin+j]||0);
    const whistle=power[peakBin]>floor*3 && power[peakBin]>total*.009 ? peakBin : 0;
    frames.push({time:offset/rate,level:db(total/(size*size*.1875*buffer.numberOfChannels)),
      bands:bands.map(p=>p/Math.max(total,1e-15)),whistle});
  }
  return {frames,width:side/Math.max(mid,1e-12)};
}

function persistentTone(frames,rate) {
  const counts=new Map();
  for(const frame of frames){
    if(!frame.whistle)continue;
    const bin=Math.round(frame.whistle/3)*3;
    counts.set(bin,(counts.get(bin)||0)+1);
  }
  const best=[...counts].sort((a,b)=>b[1]-a[1])[0];
  return best && best[1]>=Math.max(5,frames.length*.17)?Math.round(best[0]*rate/size):0;
}

export function analyzeAuto(buffer,genre){
  const [mudLimit,edgeLimit,airLimit,width]=profiles[genre]||profiles.balanced;
  const {frames,width:sideRatio}=scan(buffer);
  const sections=[],sibilance=[];
  const count=Math.max(1,Math.round(buffer.duration/6));
  const span=buffer.duration/count;
  const groups=Array.from({length:count},()=>[]);
  for(const frame of frames){
    groups[Math.min(count-1,Math.floor(frame.time/span))].push(frame);
    const hiss=frame.bands[4];
    const reduction=frame.level>-46?clamp((hiss-airLimit*1.8)*10,2.8):0;
    sibilance.push({time:frame.time,gain:-reduction});
  }
  groups.forEach((group,index)=>{
    const start=index*span,end=(index+1)*span;
    const audible=group.filter(f=>f.level>-48);
    const bands=[0,1,2,3,4].map(i=>audible.reduce((sum,f)=>sum+f.bands[i],0)/Math.max(1,audible.length));
    const level=db(audible.reduce((sum,f)=>sum+10**(f.level/10),0)/Math.max(1,audible.length));
    const active=audible.length>=group.length*.35 && level>-39;
    const cuts=active?persistentTone(audible,buffer.sampleRate):0;
    const mud=active?-round(clamp((bands[1]-mudLimit)*10,2.2)):0;
    const edge=active?-round(clamp((bands[3]-edgeLimit)*10,2.1)):0;
    let air=active?-round(clamp((bands[4]-airLimit)*15,1.8)):0;
    let reference;
    if(active && index>=count/2 && !cuts && bands[4]>.001 && !edge){
      const earlier=sections.filter(s=>s.active && s.start<buffer.duration*.45 && s.end<=start &&
        Math.abs(s.level-level)<3 && Math.abs(s.bands[0]-bands[0])+Math.abs(s.bands[1]-bands[1])<.11 &&
        Math.abs(s.bands[3]-bands[3])<.055 && s.bands[4]<=airLimit);
      const similar=earlier.sort((a,b)=>Math.abs(a.level-level)-Math.abs(b.level-level))[0];
      if(similar && similar.bands[4]>bands[4]*2 && bands[4]<airLimit*.45){
        air=round(clamp(db(similar.bands[4]/bands[4])*.23,1.5));
        reference=similar.start;
      }
    }
    const deEss=round(Math.max(0,...audible.map(f=>clamp((f.bands[4]-airLimit*1.8)*10,2.8))));
    sections.push({start,end,active,level,bands,mud,edge,air,reference,cuts,deEss});
  });
  return {sections,sibilance,stereoWidth:sideRatio>.01&&sideRatio<.36?width:100};
}

export function applySectionEQ(nodes,plan){
  const {sections,sibilance}=plan;
  for(const [node,key] of [[nodes.eqLowMid,"mud"],[nodes.eqHighMid,"edge"],[nodes.eqHigh,"air"]]){
    node.gain.setValueAtTime(sections[0][key],0);
    for(const section of sections.slice(1)){
      node.gain.setTargetAtTime(section[key],section.start,.14);
    }
  }
  nodes.midPeak.frequency.value=7350;
  nodes.midPeak.Q.value=1.25;
  let last=0;
  for(const {time,gain} of sibilance){
    if(gain===last)continue;
    nodes.midPeak.gain.setTargetAtTime(gain,time,gain < last ? .007 : .055);
    last=gain;
  }
  nodes.midPeak2.Q.value=18;
  for(const section of sections){
    if(!section.cuts)continue;
    nodes.midPeak2.frequency.setValueAtTime(section.cuts,section.start);
    const gain=nodes.midPeak2.gain;
    gain.setValueAtTime(0,section.start);
    gain.linearRampToValueAtTime(-2.5,section.start+.1);
    gain.setValueAtTime(-2.5,section.end-.1);
    gain.linearRampToValueAtTime(0,section.end);
  }
}
