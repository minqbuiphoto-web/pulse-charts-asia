"use client";

import {useEffect, useRef, useState} from "react";

const engine = "http://127.0.0.1:8765/audio-lab";
type Analysis = {
  duration: number;
  low?: number;
  high?: number;
  previewStart?: number;
  suggestions: {male: number; female: number} | null;
};
type Result = {url: string; preview: boolean; name: string};
const signed = (n: number) => n > 0 ? `+${n}` : String(n);
const note = (n: number) => ["C","C♯","D","D♯","E","F","F♯","G","G♯","A","A♯","B"][n%12]+(Math.floor(n/12)-1);

async function post(path: string, data: FormData, signal: AbortSignal) {
  const response = await fetch(`${engine}/${path}`, {method:"POST",body:data,signal});
  if (response.status === 404) throw new Error("Hãy cập nhật bộ xử lý Audio Lab trên máy.");
  if (!response.ok) {
    const body = await response.json().catch(()=>null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Không xử lý được file.");
  }
  return response;
}

function message(error: unknown) {
  return error instanceof TypeError ? "Chưa kết nối được Audio Lab trên máy." :
    error instanceof Error ? error.message : "Không xử lý được file.";
}

export default function ToneTempo() {
  const [beat,setBeat] = useState<File|null>(null);
  const [analysis,setAnalysis] = useState<Analysis|null>(null);
  const [checking,setChecking] = useState(false);
  const [analysisError,setAnalysisError] = useState("");
  const [pitch,setPitch] = useState(0);
  const [tempo,setTempo] = useState(100);
  const [reference,setReference] = useState<File|null>(null);
  const [working,setWorking] = useState(false);
  const [result,setResult] = useState<Result|null>(null);
  const [error,setError] = useState("");
  const check = useRef<AbortController|null>(null);
  const render = useRef<AbortController|null>(null);
  useEffect(()=>()=>{check.current?.abort();render.current?.abort()},[]);
  useEffect(()=>()=>{if(result) URL.revokeObjectURL(result.url)},[result]);

  function invalidate() {
    render.current?.abort(); setWorking(false); setResult(null); setError("");
  }

  async function selectReference(next: File) {
    check.current?.abort(); invalidate();
    const controller = new AbortController(); check.current = controller;
    setReference(next); setPitch(0);
    setChecking(true); setAnalysis(null); setAnalysisError("");
    const data = new FormData(); data.set("file",next);
    try {
      const response = await post("tone-analysis",data,controller.signal);
      const found: Analysis = await response.json();
      if (!controller.signal.aborted) setAnalysis(found);
    } catch (e) { if (!controller.signal.aborted) setAnalysisError(message(e)); }
    finally { if (!controller.signal.aborted) setChecking(false); }
  }

  async function process(preview: boolean) {
    if (!beat) return;
    invalidate();
    const controller = new AbortController(); render.current = controller;
    setWorking(true);
    const data = new FormData();
    data.set("file",beat); data.set("semitones",String(pitch)); data.set("tempo",String(tempo));
    data.set("preview",String(preview));
    try {
      const response = await post("tone-render",data,controller.signal);
      const blob = await response.blob();
      if (!controller.signal.aborted) setResult({url:URL.createObjectURL(blob),preview,
        name:`${beat.name.replace(/\.[^.]+$/,"")}_${signed(pitch)}st_${tempo}pct.wav`});
    } catch (e) { if (!controller.signal.aborted) setError(message(e)); }
    finally { if (!controller.signal.aborted) setWorking(false); }
  }

  return <article className="audio-pro-card tone-card">
    <header><h2>Đổi tông &amp; tempo</h2><p>Chọn beat để nghe thử và xuất WAV. Thêm bản có giọng cùng bài, cùng tông gốc để tính mức nâng hạ theo quãng hát.</p></header>
    <div className="tone-uploads">
      <TrackPicker title="Beat cần đổi tông" file={beat} select={next=>{invalidate();setBeat(next);setPitch(0);setTempo(100)}}/>
      <TrackPicker title="Bài có giọng hát · tham chiếu" file={reference} select={selectReference}/>
    </div>
    <p role="status">{checking ? "Đang tách giọng mẫu và đo quãng hát… Bạn có thể chỉnh tay trong lúc chờ." : analysisError ||
      (analysis?.suggestions ? `Quãng hát ước lượng trong đoạn mẫu: ${note(analysis.low!)} – ${note(analysis.high!)}. Chọn tông phù hợp rồi nghe thử.` :
      analysis ? "Giọng tham chiếu chưa đủ rõ. Hai nút đang dùng mức thử nhanh." : beat ? "Chỉ có beat: hai nút dùng mức thử nhanh. Thêm bài có giọng để tính gợi ý riêng." : "")}</p>
    {analysisError&&<a href="/update-pulse-audio-engine.cmd" download>Cập nhật bộ xử lý Audio Lab</a>}
    <div className="tone-buttons">{(["male","female"] as const).map(key=>{
      const shift=analysis?.suggestions?.[key] ?? (key==="male"?-3:3);
      return <button key={key} type="button" disabled={!beat} onClick={()=>{invalidate();setPitch(shift)}}>{key==="male"?"Tông nam":"Tông nữ"} · {signed(shift)} bán âm</button>;
    })}</div>
    {Math.abs(pitch)>5&&<p>Mức đổi tông lớn có thể làm đổi âm sắc của nhạc cụ. Hãy nghe thử trước khi xuất.</p>}
    {Math.abs(pitch)>6&&<div className="tone-buttons"><button type="button" onClick={()=>{
      invalidate();setPitch(pitch-Math.sign(pitch)*12);
    }}>Dùng tông tương đương {signed(pitch-Math.sign(pitch)*12)} bán âm · hát {pitch<0?"thấp":"cao"} hơn một quãng tám</button></div>}
    <div className="guide-settings">
      <label>Tông · {signed(pitch)} bán âm<input aria-label="Đổi tông" type="range" min="-12" max="12" value={pitch} onChange={e=>{invalidate();setPitch(Number(e.target.value))}}/></label>
      <label>Tempo · {tempo}%<input aria-label="Tempo" type="range" min="50" max="150" value={tempo} onChange={e=>{invalidate();setTempo(Number(e.target.value))}}/></label>
    </div>
    <div className="tone-buttons"><button type="button" disabled={!beat||working} onClick={()=>void process(true)}>Nghe thử đoạn 20 giây</button>
      <button type="button" disabled={!beat||working} onClick={()=>void process(false)}>Xuất WAV 24-bit</button></div>
    {working&&<p role="status">Đang xử lý trên máy…</p>}{error&&<p role="alert">{error}</p>}
    {result&&<div className="pro-result"><audio controls src={result.url} aria-label={result.preview?"Nghe thử":"Bản xuất"}/>{!result.preview&&<a href={result.url} download={result.name}>Tải WAV 24-bit</a>}</div>}
  </article>;
}

function TrackPicker({title,file,select}: {title:string;file:File|null;select:(file:File)=>void}) {
  return <label className="pro-upload" onDragOver={e=>e.preventDefault()} onDrop={e=>{
    e.preventDefault(); const next=e.dataTransfer.files[0]; if(next) select(next);
  }}>
    <b>{title}</b><span title={file?.name}>{file?.name || "Kéo thả hoặc bấm để chọn file"}</span>
    <input type="file" aria-label={title} accept="audio/*,.flac,.m4a" onChange={e=>{
      const next=e.target.files?.[0]; e.target.value=""; if(next) select(next);
    }}/>
  </label>;
}
