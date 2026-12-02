"use client";

import {useEffect, useRef, useState} from "react";

const engine = "http://127.0.0.1:8765/audio-lab";
type Result = {url: string; preview: boolean; name: string};
const signed = (n: number) => n > 0 ? `+${n}` : String(n);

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
  const [file,setFile] = useState<File|null>(null);
  const [pitch,setPitch] = useState(0);
  const [tempo,setTempo] = useState(100);
  const [working,setWorking] = useState(false);
  const [result,setResult] = useState<Result|null>(null);
  const [error,setError] = useState("");
  const render = useRef<AbortController|null>(null);
  useEffect(()=>()=>{render.current?.abort()},[]);
  useEffect(()=>()=>{if(result) URL.revokeObjectURL(result.url)},[result]);

  function invalidate() {
    render.current?.abort(); setWorking(false); setResult(null); setError("");
  }

  async function process(preview: boolean) {
    if (!file) return;
    invalidate();
    const controller = new AbortController(); render.current = controller;
    setWorking(true);
    const data = new FormData();
    data.set("file",file); data.set("semitones",String(pitch)); data.set("tempo",String(tempo));
    data.set("preview",String(preview));
    try {
      const response = await post("tone-render",data,controller.signal);
      const blob = await response.blob();
      if (!controller.signal.aborted) setResult({url:URL.createObjectURL(blob),preview,
        name:`${file.name.replace(/\.[^.]+$/,"")}_${signed(pitch)}st_${tempo}pct.wav`});
    } catch (e) { if (!controller.signal.aborted) setError(message(e)); }
    finally { if (!controller.signal.aborted) setWorking(false); }
  }

  return <article className="audio-pro-card tone-card">
    <header><h2>Đổi tông &amp; tempo</h2><p>Nghe thử với bài có giọng, rồi chọn beat để áp dụng cùng tông và tempo.</p></header>
    <TrackPicker title="Chọn bài hát hoặc beat" file={file} select={next=>{invalidate();setFile(next)}}/>
    <div className="tone-buttons pitch-presets" role="group" aria-label="Mức đổi tông nhanh">
      {[-6,-3,3,6].map(shift=><button key={shift} type="button" aria-pressed={pitch===shift}
        onClick={()=>{invalidate();setPitch(shift)}}>{signed(shift)} bán âm</button>)}
    </div>
    <div className="guide-settings">
      <label>Tông · {signed(pitch)} bán âm<input aria-label="Đổi tông" type="range" min="-12" max="12" value={pitch} onChange={e=>{invalidate();setPitch(Number(e.target.value))}}/></label>
      <label>Tempo · {tempo}%<input aria-label="Tempo" type="range" min="50" max="150" value={tempo} onChange={e=>{invalidate();setTempo(Number(e.target.value))}}/></label>
    </div>
    <div className="tone-buttons"><button type="button" disabled={!file||working} onClick={()=>void process(true)}>Nghe thử đoạn 20 giây</button>
      <button type="button" disabled={!file||working} onClick={()=>void process(false)}>Xuất WAV 24-bit</button></div>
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
