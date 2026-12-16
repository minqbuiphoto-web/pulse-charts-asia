import {useEffect,useRef,useState} from "react";
import type {Master,Segment} from "./engine";

function stamp(seconds:number){
  return Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0");
}

function summary(s:Segment){
  const changes=[];
  if(s.mud)changes.push("Giảm đục "+s.mud+" dB");
  if(s.edge)changes.push("Giảm gắt "+s.edge+" dB");
  if(s.air<0)changes.push("Dải cao "+s.air+" dB");
  if(s.air>0)changes.push("Bù sáng +"+s.air+" dB theo "+stamp(s.reference!));
  if(s.cuts)changes.push("Giảm cộng hưởng "+s.cuts+" Hz");
  if(s.deEss)changes.push("Giảm xì đến "+s.deEss+" dB");
  return changes.join(" · ")||"Giữ EQ gốc";
}

type Listen="Trước"|"Sau"|"Thay đổi";
type Playback={context:AudioContext;start:number;offset:number;gains:GainNode[];loop?:Segment};

function mix(player:Playback,master:Master,mode:Listen,equal:boolean){
  const matched=equal||mode==="Thay đổi";
  const minimum=Math.min(master.before,master.after);
  const level=(lufs:number)=>matched&&Number.isFinite(minimum)?10**((minimum-lufs)/20):1;
  const gains=[mode==="Sau"?0:level(master.before)*(mode==="Thay đổi"?-1:1),mode==="Trước"?0:level(master.after)];
  player.gains.forEach((node,index)=>node.gain.setTargetAtTime(gains[index],player.context.currentTime,.008));
}

export default function MasterPlayer({master,name}:{master:Master;name:string}){
  const [mode,setMode]=useState<Listen>("Sau");
  const [equal,setEqual]=useState(true);
  const [playing,setPlaying]=useState(false);
  const [time,setTime]=useState(0);
  const [loop,setLoop]=useState<Segment>();
  const [exporting,setExporting]=useState(false);
  const [error,setError]=useState("");
  const current=useRef<Playback|null>(null);
  const duration=Math.min(master.input.duration,master.output.duration);
  const waveform=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=waveform.current!;
    const context=canvas.getContext("2d")!;
    context.clearRect(0,0,canvas.width,canvas.height);
    const data=master.output.getChannelData(0);
    context.fillStyle="#c6a4ff";
    for(let x=0;x<canvas.width;x+=3){
      let peak=0;
      for(let i=Math.floor(x*data.length/canvas.width);i<(x+3)*data.length/canvas.width;i+=5)peak=Math.max(peak,Math.abs(data[i]));
      context.fillRect(x,48-peak*46,2,Math.max(1,peak*92));
    }
    return ()=>{if(current.current)void current.current.context.close();current.current=null};
  },[master]);
  useEffect(()=>{
    if(current.current)mix(current.current,master,mode,equal);
  },[mode,equal,master]);
  useEffect(()=>{
    if(!playing)return;
    const timer=setInterval(()=>{
      const player=current.current;
      if(!player)return;
      const t=player.offset+player.context.currentTime-player.start;
      const part=player.loop;
      if(part)setTime(part.start+Math.max(0,t-part.start)%(part.end-part.start));
      else if(t>=duration){stop();setTime(0)}
      else setTime(Math.max(0,t));
    },50);
    return ()=>clearInterval(timer);
  },[playing,duration]);
  function stop(){
    if(current.current)void current.current.context.close();
    current.current=null;
    setPlaying(false);
  }
  function play(offset:number,part?:Segment){
    stop();
    const context=new AudioContext({sampleRate:44100});
    void context.resume();
    const start=context.currentTime+.03;
    const gains=[context.createGain(),context.createGain()];
    [master.input,master.output].forEach((buffer,i)=>{
      const source=context.createBufferSource();
      source.buffer=buffer;
      gains[i].gain.value=0;
      source.connect(gains[i]).connect(context.destination);
      if(part){source.loop=true;source.loopStart=part.start;source.loopEnd=part.end}
      source.start(start,offset);

    });
    current.current={context,start,offset,gains,loop:part};
    mix(current.current,master,mode,equal);
    setTime(offset);setPlaying(true);
  }
  function changeLoop(part?:Segment){
    setLoop(part);
    if(part||playing)play(part?.start??time,part);
  }
  async function download(format:"wav"|"mp3"|"flac"){
    setError("");setExporting(true);
    try{
      let blob=master.blob;
      if(format!=="wav"){
        const {encodeDownload}=await import("./encode-download");
        blob=await encodeDownload(master.output,format);
      }
      const link=document.createElement("a");
      link.download=name+"_remastered_"+(format==="mp3"?"320kbps":"24bit")+"."+format;
      link.href=URL.createObjectURL(blob);link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    }catch{setError("Chưa xuất được file. Hãy thử tải WAV 24-bit.")}
    finally{setExporting(false)}
  }
  const sections=master.sections.length?master.sections:Array.from({length:Math.ceil(duration/10)},(_,i)=>({start:i*10,end:Math.min(duration,i*10+10),mud:0,edge:0,air:0,cuts:0,deEss:0}));
  const level=(x:number)=>Number.isFinite(x)?x.toFixed(1):"—";
  return <section className="master-listen">
    <div className="master-stats"><span>Gốc <b>{level(master.before)} LUFS</b></span><span>Sau <b>{level(master.after)} LUFS</b></span><span>Đỉnh <b>{level(master.peak)} dBTP</b></span></div>
    <div className="master-wave">
      <canvas ref={waveform} width="900" height="96"/>
      <i style={{left:(time/duration*100)+"%"}}/>
      <input aria-label="Vị trí nghe" type="range" min="0" max={duration} step=".01" value={time} onChange={e=>{
        const t=Number(e.target.value);setTime(t);setLoop(undefined);if(playing)play(t);
      }}/>
    </div>
    <div className="listen-actions"><button onClick={()=>playing?stop():play(time>=duration?0:time,loop)}>{playing?"Ⅱ Dừng":"▶ Phát"}</button>
      <output>{stamp(time)} / {stamp(duration)}</output>
      <button aria-pressed={!!loop} onClick={()=>changeLoop(loop?undefined:sections.find(s=>time>=s.start&&time<s.end)??sections[0])}>{loop?"Tắt lặp":"Lặp đoạn"}</button>
    </div>
    <div className="listen-actions">{(["Trước","Sau","Thay đổi"] as const).map(key=><button key={key} aria-pressed={mode===key} onClick={()=>setMode(key)}>{key}</button>)}</div>
    <label><input type="checkbox" checked={equal||mode==="Thay đổi"} disabled={mode==="Thay đổi"} onChange={e=>setEqual(e.target.checked)}/> So cùng độ lớn</label>
    {!!master.sections.length&&<details open><summary>{master.sections.length} đoạn · Stereo {master.width}% · Chọn một đoạn để nghe lặp</summary>
      <div className="master-sections">{master.sections.map(s=><button key={s.start} aria-pressed={loop?.start===s.start} onClick={()=>changeLoop(s)}>
        <b>{stamp(s.start)} – {stamp(s.end)}</b><span>{summary(s)}</span></button>)}</div>
    </details>}
    <div className="listen-actions">{(["wav","flac","mp3"] as const).map(format=><button disabled={exporting} onClick={()=>void download(format)} key={format}>↓ {format.toUpperCase()} {format==="mp3"?"320":"24-bit"}</button>)}</div>
    {exporting&&<p role="status">Đang mã hóa trên máy…</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
