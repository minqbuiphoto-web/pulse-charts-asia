"use client";

import { FormEvent, useEffect, useRef, useState } from "react";

function songLink(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && ["suno.com", "www.suno.com"].includes(url.host)
        && !url.username && !url.password
        && /^\/(?:song\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|s\/[a-z\d_-]{1,128})\/?$/i.test(url.pathname)) {
      return "https://suno.com" + url.pathname;
    }
  } catch {}
  return "";
}

export default function SunoWav() {
  const [link,setLink] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [setup,setSetup] = useState(false);
  const [result,setResult] = useState<{url:string; name:string}|null>(null);
  const pending = useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>()=>{if(result) URL.revokeObjectURL(result.url)},[result]);

  async function download(event: FormEvent) {
    event.preventDefault();
    const url = songLink(link);
    if (!url) {setError("Hãy dán link suno.com/song/... hoặc suno.com/s/...");return;}
    if (pending.current) return;
    const controller = new AbortController();
    pending.current=controller;
    setBusy(true);setResult(null);setError("");setSetup(false);
    try {
      const response=await fetch("http://127.0.0.1:8765/audio-lab/suno-public-wav",{
        method:"POST",body:new URLSearchParams({url}),signal:controller.signal,headers:{"X-Pulse-Suno":"wav"}
      });
      if (!response.ok) {
        if(response.status===404 || response.status===503) setSetup(true);
        const data=await response.json().catch(()=>null);
        throw new Error(response.status===404?"Hãy cập nhật bộ xử lý Audio Lab trên máy.":data?.detail||"Chưa tải được WAV.");
      }
      const disposition=response.headers.get("Content-Disposition")||"";
      const encoded=/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
      const name=encoded?decodeURIComponent(encoded):/filename="([^"]+)"/i.exec(disposition)?.[1]||"Suno.wav";
      const blob=await response.blob();
      if(!controller.signal.aborted) {
        const address=URL.createObjectURL(blob);
        setResult({url:address,name});
        const save=document.createElement("a");
        save.href=address;save.download=name;save.click();
      }
    } catch(e) {
      if(controller.signal.aborted)return;
      if(e instanceof TypeError)setSetup(true);
      setError(e instanceof TypeError?"Chưa kết nối được bộ xử lý Audio Lab trên máy.":e instanceof Error?e.message:"Chưa tải được WAV.");
    } finally {pending.current=null;if(!controller.signal.aborted)setBusy(false);}
  }

  return <article className="audio-pro-card suno-card">
    <header className="suno-wav-heading"><h2>Tải WAV từ Suno</h2><p>Dán link bài hát công khai để tải trực tiếp. Nếu nguồn là M4A hoặc MP3, WAV sẽ giữ chất lượng của bản phát đó.</p></header>
    <form className="suno-link-form" onSubmit={download}>
      <label htmlFor="suno-song-link">Link bài hát Suno</label>
      <div><input id="suno-song-link" type="url" required placeholder="https://suno.com/song/…" value={link} disabled={busy} onChange={e=>{setLink(e.target.value);setResult(null);setError("");setSetup(false)}}/>
      <button disabled={busy||!link.trim()}>{busy?"Đang tải…":"Tải WAV trực tiếp"}</button></div>
    </form>
    {busy&&<p role="status">Đang chuẩn bị WAV… Với nguồn chỉ phát trực tuyến, Audio Lab cần khoảng thời gian bằng độ dài bài.</p>}
    {error&&<p role="alert">{error}</p>}
    {setup&&<p><a href="/update-pulse-audio-engine.cmd" download>Cập nhật bộ xử lý trên máy</a></p>}
    {result&&<div className="pro-result"><p>{result.name.endsWith("_original.wav")?"WAV gốc được trang bài hát công khai.":"WAV được giải mã từ bản nhạc công khai."}</p><a href={result.url} download={result.name}>Lưu lại WAV · {result.name}</a></div>}
  </article>;
}
