"use client";

import Link from "next/link";
import {useEffect,useRef,useState} from "react";
import {discDefaults,backgrounds,clock,createScene,gapSeconds,height,loadArtwork,groups,groupFor,variant,sceneFor,sceneName,width,type Draft,type Track} from "./scene";
import {creditFont,fonts,typeface} from "./fonts";
import {spectrum,drawSpectrum,waveStyles,sampleLevels,type WaveStyle} from "./spectrum";
import "./playlist.css";

const blank=():Track=>({title:""});
const initial:Draft={season:0,tracks:Array.from({length:6},blank)};
const fileTitle=(file:File)=>file.name.replace(/\.[^.]+$/,"");

function WaveIcon({style,colors}:{style:WaveStyle;colors:readonly string[]}){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const ctx=ref.current?.getContext("2d");
    if(!ctx)return;
    ctx.clearRect(0,0,660,200);
    ctx.save();ctx.translate(0,-856);
    drawSpectrum(ctx,330,sampleLevels,1,style,colors);
    ctx.restore();
  },[style,colors]);
  return <canvas aria-hidden="true" ref={ref} width={660} height={200}/>;
}

function Picker({label,type,onPick,multiple=false}:{label:string;type:"audio"|"cover";onPick:(files:File[])=>void;multiple?:boolean}){
  return <label className="pick-file">{label}<input type="file" multiple={multiple} accept={type==="audio"?"audio/*":"image/*"} onChange={event=>{
    const files=Array.from(event.currentTarget.files||[]);
    if(files.length)onPick(files);
    event.currentTarget.value="";
  }}/></label>;
}

export default function Playlist(){
  const [draft,setDraft]=useState(initial);
  // Editing titles must not reload the audio player or decode the covers again.
  const [media,setMedia]=useState(initial.tracks);
  const [art,setArt]=useState<Awaited<ReturnType<typeof loadArtwork>>>();
  const [active,setActive]=useState(0);
  const [urls,setUrls]=useState<string[]>([]);
  const [durations,setDurations]=useState<number[]>([]);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  const [saved,setSaved]=useState("Đang mở bản nháp…");
  const [ready,setReady]=useState(false);
  const [result,setResult]=useState("");
  const db=useRef<IDBDatabase|null>(null);
  const controller=useRef<AbortController|null>(null);
  const player=useRef<HTMLAudioElement>(null);
  const meter=useRef<ReturnType<typeof spectrum>|null>(null);
  const preview=useRef<HTMLCanvasElement>(null);
  const autoPlay=useRef(false);
  const gapTimer=useRef<number|undefined>(undefined);
  function cancelGap(){
    window.clearTimeout(gapTimer.current);
    gapTimer.current=undefined;
  }
  useEffect(()=>()=>cancelGap(),[]);
  const totalSeconds=durations.reduce((a,b)=>a+b,0)+gapSeconds*Math.max(0,durations.filter(d=>d>0).length-1);
  const style=draft.waveStyle??"rays";
  const wave=waveStyles[style];
  const {tracks,season,playlistFont="Dancing Script",songFont="Lora"}=draft;
  const [loaded,setLoaded]=useState("");
  const credit=creditFont(0);
  const fontKey=playlistFont+"/"+songFont+"/"+credit;
  useEffect(()=>{
    let live=true;
    const sample="MinqCa Những ngày thu vàng Đắk Lắk Ớ Ề Ữ ộ ỵ ê à ă ư –";
    Promise.all([playlistFont,songFont,credit,creditFont(4)].map(font=>document.fonts.load(typeface(font,64),sample)))
      .then(()=>{if(live)setLoaded(fontKey)})
      .catch(()=>{if(live)setNote("Không tải được phông chữ. Hãy chọn kiểu khác hoặc tải lại trang.")});
    return ()=>{live=false};
  },[fontKey,playlistFont,songFont,credit]);

  useEffect(()=>{
    let live=true;
    const open=indexedDB.open("minqca-playlist",1);
    open.onupgradeneeded=()=>open.result.createObjectStore("drafts");
    const fail=()=>{setReady(true);setSaved("Không mở được bộ nhớ trình duyệt")};
    open.onerror=fail;
    open.onsuccess=()=>{
      if(!live){open.result.close();return}
      db.current=open.result;
      const read=open.result.transaction("drafts").objectStore("drafts").get("playlist");
      read.onerror=fail;
      read.onsuccess=()=>{if(live){if(read.result){setDraft(read.result);setMedia(read.result.tracks)}setReady(true)}};
    };
    return ()=>{live=false;db.current?.close();controller.current?.abort()};
  },[]);
  useEffect(()=>{
    if(!ready||!db.current)return;
    setSaved("Đang lưu…");
    const tx=db.current.transaction("drafts","readwrite");
    tx.objectStore("drafts").put(draft,"playlist");
    tx.oncomplete=()=>setSaved("Đã lưu trên trình duyệt");
    tx.onabort=()=>setSaved("Chưa lưu được. Kiểm tra dung lượng trống.");
  },[draft,ready]);
  useEffect(()=>{
    let live=true;
    const tracks=media;

    const files=tracks.map(t=>t.audio?URL.createObjectURL(t.audio):"");
    setUrls(files);setDurations(tracks.map(()=>0));
    files.forEach((url,index)=>{
      if(!url)return;
      const audio=new Audio();
      audio.preload="metadata";
      audio.onloadedmetadata=()=>{if(live&&Number.isFinite(audio.duration))setDurations(old=>old.map((n,i)=>i===index?audio.duration:n))};
      audio.onerror=()=>{if(live)setNote("Không đọc được nhạc ở bài "+(index+1))};
      audio.src=url;
    });
    return ()=>{live=false;files.forEach(url=>{if(url)URL.revokeObjectURL(url)})};
  },[media]);
  const selected=Array.from(new Set(tracks.map(t=>t.scene??season))).sort((a,b)=>a-b).join(",");
  useEffect(()=>{
    let live=true;
    setArt(undefined);
    loadArtwork(media,selected.split(",").map(Number)).then(data=>{if(live)setArt(data)})
      .catch(()=>{if(live)setNote("Không tải được nền hoặc ảnh bìa. Hãy kiểm tra kết nối và tệp ảnh.")});
    return ()=>{live=false};
  },[media,selected]);
  const playingFile=tracks[active]?.audio;
  useEffect(()=>{
    meter.current=null;
    if(!playingFile||draft.waveform===false||busy)return;
    let live=true;
    const decoder=new OfflineAudioContext(2,1,48000);
    playingFile.arrayBuffer().then(data=>live?decoder.decodeAudioData(data):null).then(buffer=>{
      if(live&&buffer)meter.current=spectrum(buffer);
    }).catch(()=>{if(live)setNote("Không đọc được sóng âm của bài này.")});
    return ()=>{live=false;meter.current=null};
  },[playingFile,draft.waveform,busy]);
  useEffect(()=>{
    if(busy||loaded!==fontKey||!art?.scenes[sceneFor(draft,active)]||!preview.current||art.covers.length!==tracks.length)return;
    const draw=createScene(draft,art,active);
    const ctx=preview.current.getContext("2d")!;
    let id=0;
    function animate(now:number){
      const audio=player.current;
      draw(ctx,now/1000,audio&&!audio.paused?meter.current?.(audio.currentTime):undefined,audio?.currentTime);
      id=requestAnimationFrame(animate);
    }
    animate(performance.now());
    return ()=>cancelAnimationFrame(id);
  },[art,draft,active,tracks.length,loaded,fontKey,busy]);
  useEffect(()=>()=>{if(result)URL.revokeObjectURL(result)},[result]);
  useEffect(()=>{
    if(autoPlay.current&&player.current&&urls[active]){
      autoPlay.current=false;
      void player.current.play().catch(()=>setNote("Bấm phát để nghe tiếp."));
    }
  },[active,urls]);

  function update(next:Track[],index=active,hiddenTracks=draft.hiddenTracks??[]){
    cancelGap();
    player.current?.pause();
    setActive(Math.min(index,next.length-1));setResult("");setNote("");
    setMedia(next);setDraft({...draft,tracks:next,hiddenTracks});
  }
  function layout(count:number){
    if(count===tracks.length)return;
    const all=tracks.concat(draft.hiddenTracks??[]);
    while(all.length<count)all.push(blank());
    update(all.slice(0,count),active,all.slice(count));
  }
  function assign(type:"audio"|"cover",files:File[],at?:number){
    if(files.length>8){setNote("Mỗi playlist có tối đa 8 bài. Hãy chọn lại tối đa 8 file.");return}
    const start=at??0;
    const count=Math.max(tracks.length,start+files.length);
    const all=tracks.concat(draft.hiddenTracks??[]);
    const next=all.slice(0,count);
    files.forEach((file,i)=>{
      const previous=next[start+i]||blank();
      next[start+i]={...previous,[type]:file,title:type==="audio"?fileTitle(file):previous.title};
    });
    update(next,start,all.slice(count));
  }
  function move(index:number,to:number){
    const next=tracks.slice();
    next.splice(to,0,...next.splice(index,1));
    update(next,to);
  }
  const exportName="MinqCa-Playlist-"+sceneName(season)+".mp4";
  async function render(){
    if(!art||busy)return;
    cancelGap();
    player.current?.pause();
    const job=new AbortController();
    let file:FileSystemWritableFileStream|undefined;
    controller.current=job;
    setBusy(true);setNote("Chuẩn bị video…");
    try{
      const picker=window as Window & {showSaveFilePicker?:(options:{
        suggestedName:string;
        types:{description:string;accept:Record<string,string[]>}[];
        excludeAcceptAllOption:boolean;
      })=>Promise<FileSystemFileHandle>};
      if(totalSeconds>300 && picker.showSaveFilePicker){
        const handle=await picker.showSaveFilePicker({
          suggestedName:exportName,
          types:[{description:"Video MP4",accept:{"video/mp4":[".mp4"]}}],
          excludeAcceptAllOption:true
        });
        // A handle's name cannot be changed after the picker returns.
        if(!/\.mp4$/i.test(handle.name)){
          setNote("Tên tệp thiếu đuôi .mp4. Hãy bấm Xuất MP4 và lưu với đuôi .mp4.");
          return;
        }
        file=await handle.createWritable();
      }
      const {exportPlaylist}=await import("./export");
      const blob=await exportPlaylist(draft,art,job.signal,setNote,totalSeconds,file);
      if(!blob){setNote("Đã lưu "+tracks.length+" bài vào một file MP4.");return}
      const url=URL.createObjectURL(blob);
      setResult(url);setNote("Đã xuất "+tracks.length+" bài thành một video.");
      const link=document.createElement("a");
      link.href=url;link.download=exportName;link.click();
    }catch(error){
      await file?.abort().catch(()=>{});
      setNote(job.signal.aborted||error instanceof DOMException&&error.name==="AbortError"?"Đã hủy xuất video.":error instanceof Error?error.message:"Chưa xuất được MP4.");
    }finally{setBusy(false)}
  }
  const group=groupFor(season);
  function assignScene(index:number,value:string){
    setResult("");setNote("");
    setDraft({...draft,tracks:tracks.map((t,i)=>i===index?{...t,scene:value===""?undefined:Number(value)}:t)});
    if(player.current?.paused&&index!==active){cancelGap();setActive(index)}
  }
  function chooseScene(i:number){setResult("");setNote("");setDraft({...draft,season:i})}
  const complete=tracks.filter(t=>t.audio&&t.cover).length;
  return <main className="pl-studio">
    <header><Link href="/mv-studio/">← MV Studio</Link><span>{saved}</span></header>
    <h1>Playlist <em>MinqCa</em></h1>
    <div className="pl-layout">
      <section className="pl-view">
        <fieldset disabled={busy||!ready} className="pl-mode">
          <legend>Nền chung của playlist</legend>
          {groups.map(g=><button key={g.name} aria-pressed={g===group} onClick={()=>g!==group&&chooseScene(g.ids[0])}>{g.name}</button>)}
        </fieldset>
        <fieldset disabled={busy||!ready} className={"pl-seasons"+(group.ids.length===3?" pl-cities":"")}>
          {group.ids.map(i=><button key={i} aria-pressed={season===i} onClick={()=>chooseScene(i)}>
            <span style={{backgroundImage:"url("+backgrounds[i]+")"}}/>{variant(i)}</button>)}
        </fieldset>
        <canvas ref={preview} width={width} height={height} aria-label="Xem trước playlist"/>
        <div className="pl-now"><b>{String(active+1).padStart(2,"0")} · {tracks[active].title||"Chọn nhạc để nghe thử"}</b><span>{sceneName(sceneFor(draft,active))} · {width} × {height} px</span></div>
        <audio ref={player} controls src={urls[active]||undefined} onPlay={cancelGap} onSeeked={cancelGap} onEnded={()=>{
          cancelGap();
          if(!busy&&urls[active+1]){
            gapTimer.current=window.setTimeout(()=>{
              gapTimer.current=undefined;
              autoPlay.current=true;
              setActive(active+1);
            },gapSeconds*1000);
          }
        }}/>
      </section>
      <section className="pl-files">
        <fieldset disabled={!ready||busy}>
          <label className="pl-name">Tên playlist<input type="text" maxLength={60} value={draft.name??""} placeholder="MinqCa Studio" onChange={e=>{setResult("");setNote("");setDraft({...draft,name:e.target.value})}}/></label>
          <div className="pl-fonts">
            {(["playlistFont","songFont"] as const).map(key=>
              <label key={key}>{key==="playlistFont"?"Font playlist":"Font bài hát"}
                <select value={key==="playlistFont"?playlistFont:songFont}
                  style={{font:typeface(key==="playlistFont"?playlistFont:songFont,16)}}
                  onChange={e=>{setResult("");setNote("");setDraft({...draft,[key]:e.target.value})}}>
                  {fonts.map(f=><option key={f.name} style={{font:typeface(f.name,16)}}>{f.name}</option>)}
                </select>
              </label>)}
          </div>
          <div className="pl-colors pl-disc" role="group" aria-label="Màu đĩa than">
            {(["discColor","discTextColor"] as const).map(key=>
              <label key={key}>{key==="discColor"?"Màu tâm đĩa":"Màu chữ trên đĩa"}
                <input type="color" value={draft[key]??discDefaults[key]} onChange={e=>{
                  setNote("");setResult("");setDraft({...draft,[key]:e.target.value});
                }}/>
              </label>)}
            <button type="button" aria-label="Màu đĩa mặc định" onClick={()=>{
              setNote("");setResult("");setDraft({...draft,discColor:undefined,discTextColor:undefined});
            }}>Mặc định</button>
          </div>
          <label className="pl-wave"><input type="checkbox" checked={draft.waveform!==false} onChange={e=>{
            setResult("");setNote("");setDraft({...draft,waveform:e.target.checked});
          }}/> Sóng âm theo nhạc dưới đĩa than</label>
          {draft.waveform!==false&&<>
          <div className="pl-count pl-styles" role="group" aria-label="Kiểu sóng âm">
            {(Object.keys(waveStyles) as WaveStyle[]).map(id=>{
              const option=waveStyles[id];
              return <button type="button" key={id} aria-pressed={style===id}
                onClick={()=>{setNote("");setResult("");setDraft({...draft,waveStyle:id})}}>
                <WaveIcon style={id} colors={draft[option.key]??option.colors}/>{option.name}
              </button>;
            })}
          </div>
          <div className="pl-colors">
            {wave.labels.map((label,i)=><label key={i}>{label}
              <input aria-label={"Sóng âm · "+label} type="color" value={(draft[wave.key]??wave.colors)[i]}
                onChange={e=>{
                  const colors=[...(draft[wave.key]??wave.colors)];
                  colors[i]=e.target.value;
                  setNote("");setResult("");setDraft({...draft,[wave.key]:colors});
                }}/>
            </label>)}
            <button type="button" onClick={()=>{setResult("");setNote("");setDraft({...draft,[wave.key]:undefined})}}>Mặc định</button>
          </div></>}
          <div className="pl-count" role="group" aria-label="Số bài trong playlist">
            <strong>Số bài trong playlist</strong>
            {[5,6,7,8].map(n=><button type="button" key={n} aria-pressed={tracks.length===n} onClick={()=>layout(n)}>
              {n} bài
            </button>)}
          </div>
          {draft.hiddenTracks?.some(t=>t.audio||t.cover)&&<p>Bài ẩn vẫn lưu trong bản nháp. Tăng số bài để hiện lại.</p>}
          <div className="pl-heading"><h2>Danh sách phát</h2><span>{clock(totalSeconds)}</span></div>
          <p>Xuất MP4 Full HD 1080p · Nghỉ {gapSeconds} giây giữa các bài.</p>
          <div className="pl-batch"><Picker label="Chọn nhiều bài" type="audio" multiple onPick={files=>assign("audio",files)}/><Picker label="Chọn nhiều bìa" type="cover" multiple onPick={files=>assign("cover",files)}/></div>
          <p>Ghép nhạc và bìa theo thứ tự file từ ô đầu tiên. Chọn nền ở từng bài để thay riêng, hoặc giữ nền chung.</p>
          {tracks.map((t,i)=><div key={i} className={"pl-track "+(active===i?"selected":"")}>
            <button className="pl-number" aria-label={"Xem bài "+(i+1)} onClick={()=>{cancelGap();autoPlay.current=!!player.current&&!player.current.paused&&active!==i;setActive(i)}}>{String(i+1).padStart(2,"0")}</button>
            <label className="pl-cover">{t.cover&&art?.covers[i]?<Cover file={t.cover!}/>: "+ Bìa"}<input aria-label={"Bìa bài "+(i+1)} type="file" accept="image/*" onChange={e=>{if(e.target.files?.[0])assign("cover",[e.target.files[0]],i);e.target.value=""}}/></label>
            <div className="pl-song">{t.audio&&<input type="text" aria-label={"Tên bài "+(i+1)} value={t.title} placeholder="Tên bài hát" onChange={e=>{
              setNote("");setResult("");
              setDraft({...draft,tracks:tracks.map((track,j)=>i===j?{...track,title:e.target.value}:track)});
            }}/> }<Picker label={t.audio?"Đổi nhạc":"＋ Chọn bài"} type="audio" onPick={files=>assign("audio",files,i)}/><small>{durations[i]?clock(durations[i]):"—"}</small>
              <select className="pl-background" aria-label={"Nền bài "+(i+1)} value={t.scene??""} onChange={e=>assignScene(i,e.target.value)}>
                <option value="">Nền chung · {sceneName(season)}</option>
                {groups.map(g=><optgroup label={g.name} key={g.name}>{g.ids.map(id=><option key={id} value={id}>{sceneName(id)}</option>)}</optgroup>)}
              </select>
            </div>
            <div className="pl-sort"><button aria-label={"Đưa bài "+(i+1)+" lên"} disabled={!i} onClick={()=>move(i,i-1)}>↑</button><button aria-label={"Đưa bài "+(i+1)+" xuống"} disabled={i===tracks.length-1} onClick={()=>move(i,i+1)}>↓</button></div>
            {tracks.length>5&&<button aria-label={"Bỏ bài "+(i+1)} onClick={()=>update(tracks.filter((_,j)=>i!==j))}>×</button>}
          </div>)}
        </fieldset>
        <button className="pl-export" disabled={!busy&&(loaded!==fontKey||!art||tracks.some(t=>!t.title.trim())||complete!==tracks.length||durations.some(d=>!d)||durations.length!==tracks.length)} onClick={()=>busy?controller.current?.abort():void render()}>{busy?"Hủy xuất video":"Xuất MP4 · "+complete+"/"+tracks.length+" bài đủ bìa"}</button>
        <p role="status">{note}</p>
        {result&&<a href={result} download={exportName}>Tải lại MP4 ↓</a>}
      </section>
    </div>
  </main>;
}

function Cover({file}:{file:File}){
  const [src,setSrc]=useState("");
  useEffect(()=>{
    if(!file)return;
    const url=URL.createObjectURL(file);setSrc(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return <span style={{backgroundImage:"url("+src+")"}}/>;
}
