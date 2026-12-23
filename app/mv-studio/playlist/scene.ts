import {drawSpectrum,waveStyles,type WaveStyle} from "./spectrum";
import {creditFont,isModernScene,typeface} from "./fonts";
export type Track = { title: string; scene?:number; audio?: File; cover?: File };
export const discDefaults={discColor:"#151416",discTextColor:"#f6d49b"};
export type Draft = { discColor?:string; discTextColor?:string; waveform?:boolean; waveStyle?:WaveStyle; barColors?:string[]; ribbonColors?:string[]; waveColors?:string[]; hiddenTracks?:Track[]; name?:string; playlistFont?:string; songFont?:string; season: number; tracks: Track[] };
// Keep 0–6 stable for drafts saved before time-of-day variants.
export const groups=[
  {name:"Bốn mùa",ids:[0,1,2,3]},
  {name:"China",ids:[4,7,10]},
  {name:"Korea",ids:[5,8,11]},
  {name:"Japan",ids:[6,9,12]},
  {name:"Tình Yêu",ids:[13,14,15,16]},
  {name:"Hắc Ám",ids:[17,18,19,20]},
  {name:"Vấn đề Xã hội",ids:[21,22,23,24]},
  {name:"HỶ",ids:[25,26,27,28]}
];
const themes=[
  "Cầu hoa","Thuyền sen","Trăng hạc","Ly biệt",
  "Quán trọ hoang","Rừng ma trơi","Vong Xuyên","Trăng máu",
  "Thượng Hải","Thâm Quyến","Trùng Khánh","Quảng Châu",
  "Kiệu hoa","Khăn hỷ","Minh hôn","Khóa duyên"
];
export const variant=(id:number)=>id>=13?themes[id-13]:id<4?["Xuân","Hạ","Thu","Đông"][id]:["Sáng","Hoàng hôn","Đêm lên đèn"][Math.floor((id-4)/3)];
export const groupFor=(id:number)=>groups.find(group=>group.ids.includes(id))!;
export const sceneName=(id:number)=>id<4?variant(id):groupFor(id).name+" · "+variant(id);
export const sceneFor=(draft:Draft,index:number)=>draft.tracks[index].scene??draft.season;
export const rotation = 6;
export const gapSeconds = 2;
export const width = 1920;
export const height = 1080;
export const backgrounds = ["spring","summer","autumn","winter","china","korea","japan","china-sunset","korea-sunset","japan-sunset","china-night","korea-night","japan-night","love-bridge","love-boat","love-moon","love-letter","dark-inn","dark-forest","dark-river","dark-eclipse","society-shanghai","society-shenzhen","society-chongqing","society-guangzhou","wedding-chair","wedding-veil","wedding-ghost","wedding-gate"].map(id=>"/playlist/"+id+".webp");

export function clock(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

async function loadImage(source: string | Blob) {
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(url);
  }
}

export async function loadArtwork(tracks: Track[], selected: number[]) {
  const [scenes,deck,logo,covers] = await Promise.all([
    Promise.all(backgrounds.map((url,i)=>selected.includes(i)?loadImage(url):null)),
    loadImage("/playlist/deck.png"), loadImage("/playlist/minqca.png"),
    Promise.all(tracks.map(t => t.cover ? loadImage(t.cover) : null))
  ]);
  return {scenes,deck,logo,covers};
}

function square(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, side: number) {
  const edge = Math.min(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, (image.naturalWidth-edge)/2, (image.naturalHeight-edge)/2, edge, edge, x, y, side, side);
}

// Preview and MP4 share this layout. The background is cached separately from the animated layers.
export function createScene(draft: Draft, art: Awaited<ReturnType<typeof loadArtwork>>, active: number) {
  const base = document.createElement("canvas");
  base.width = width;
  base.height = height;
  const ctx = base.getContext("2d")!;
  const {scenes,deck,logo,covers} = art;
  const scene=sceneFor(draft,active);
  const themed=scene>=13;
  const modern=isModernScene(scene);
  const night=[10,11,12,15,17,18,19,20,21,22,23,24,26,27].includes(scene);
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(scenes[scene]!,0,0,width,height);
  const accent="#f6d49b";
  const ink=themed?["#51283b","#21172c","#0c223c","#50191d"][Math.floor((scene-13)/4)]:["#492537","#163c38","#492716","#1c324c","#59263d","#143f5a","#442957"][modern?4+(scene-4)%3:scene];
  const cx=968,cy=538,r=316;
  const circle=(x:number,y:number,radius:number)=>{
    ctx.beginPath();ctx.arc(x,y,radius,0,2*Math.PI);
  };
  const font=draft.songFont??"Lora";
  const pad=(n:number)=>String(n).padStart(2,"0");
  function lines(text:string,family:string,size:number,max:number,rows:number){
    // Fit real glyph widths and prefer wrapping at a word boundary.
    for(;size>=20;size--){
      ctx.font=typeface(family,size);
      const result:string[]=[];
      for(const word of text.split(/\s+/)){
        const last=result.length-1;
        if(last<0||ctx.measureText(result[last]+" "+word).width>max)result.push(word);
        else result[last]+=" "+word;
      }
      if(result.length<=rows&&result.every(t=>ctx.measureText(t).width<=max))return result;
    }
    return [text];
  }
  // A diagonal division continues behind the platter.
  const leftPanel=new Path2D();
  leftPanel.moveTo(0,0);leftPanel.lineTo(1100,0);leftPanel.lineTo(836,1080);leftPanel.lineTo(0,1080);leftPanel.closePath();
  // Keep the right half luminous, with extra contrast beneath the song title.
  ctx.save();
  const rightPanel=new Path2D(leftPanel);
  rightPanel.rect(0,0,1920,1080);
  ctx.clip(rightPanel,"evenodd");
  // Reframe the right panel so the sleeve sits below the figures.
  if(themed){
    const offset:Record<number,number>={14:115,16:230,17:50,18:145,19:220,25:75,27:65,28:75};
    const lift=offset[scene]??0;
    const city=scene>=21&&scene<=24;
    if(lift||city){
      const frameHeight=scene===24?600:720;
      const frameWidth=frameHeight*16/9;
      const h=frameHeight-lift;
      ctx.fillStyle=night?"#091226":"#fffaf5";
      ctx.fillRect(0,0,width,height);
      ctx.drawImage(scenes[scene]!,width-frameWidth,-lift,frameWidth,frameHeight);
      const fade=ctx.createLinearGradient(0,h-100,0,h);
      fade.addColorStop(0,night?"#09122600":"#fffaf500");
      fade.addColorStop(1,night?"#091226":"#fffaf5");
      ctx.fillStyle=fade;ctx.fillRect(0,h-100,width,100);
    }
  }
  const wash=ctx.createLinearGradient(0,0,0,1080);
  if(night){
    wash.addColorStop(0,"#07102000");wash.addColorStop(.56,"#07102011");
    wash.addColorStop(.80,"#091226d9");wash.addColorStop(1,"#081020f2");
  }else{
  wash.addColorStop(0,"#fffaf507");wash.addColorStop(.56,"#fffaf522");
  wash.addColorStop(.80,"#fffaf5ea");wash.addColorStop(1,"#fffaf5fa");
  }
  ctx.fillStyle=wash;ctx.fillRect(0,0,1920,1080);
  ctx.restore();

  const panel=ctx.createLinearGradient(0,0,940,1050);
  panel.addColorStop(0,"#25252ba6");panel.addColorStop(.36,"#0b0e1aba");panel.addColorStop(1,ink+"c2");
  ctx.fillStyle=panel;ctx.fill(leftPanel);
  ctx.save();ctx.shadowColor="#140f08aa";ctx.shadowBlur=9;ctx.shadowOffsetY=2;
  ctx.drawImage(logo,72,32,270,270*logo.height/logo.width);
  ctx.restore();
  ctx.fillStyle="#fff8e9";ctx.textBaseline="middle";
  ctx.font=typeface(creditFont(scene),modern?30:40);
  ctx.fillText("Lời Việt sát nghĩa bởi Minq Bui",374,90,590);
  const playlistName=draft.name?.trim().normalize("NFC")||"MinqCa Studio";
  const headingFont=draft.playlistFont??"Dancing Script";
  const heading=lines(playlistName,headingFont,78,675,1);
  ctx.fillText(heading[0],70,202,675);
  const title=(i:number)=>draft.tracks[i].title.trim().normalize("NFC")||"Bài hát "+pad(i+1);
  function sleeve(i:number,x:number,y:number,size:number){
    const cover=covers[i];
    if(cover)square(ctx,cover,x,y,size);
    else{
      ctx.save();ctx.fillStyle=["#617973","#985d4a","#77667a","#526580"][i%4];ctx.fillRect(x,y,size,size);
      ctx.fillStyle="#16171b";circle(x+size/2,y+size/2,size*.39);ctx.fill();
      ctx.textAlign="center";ctx.fillStyle=accent;ctx.font="italic "+size*.28+"px Georgia";
      ctx.fillText(pad(i+1),x+size/2,y+size/2);ctx.restore();
    }
  }
  const step=740/covers.length;
  const side=Math.floor(Math.min(92,step*.72));
  covers.forEach((_,i)=>{
    const y=271+step*(i+.5);
    const current=i===active;
    ctx.fillStyle=current?"#fff3da21":"#ffffff22";
    if(current){
      ctx.beginPath();ctx.roundRect(50,y-step*.46,560,step*.92,12);ctx.fill();
      ctx.fillStyle=accent;ctx.fillRect(50,y-step*.32,4,step*.64);
    }else if(i!==active-1&&i<covers.length-1)ctx.fillRect(72,y+step/2,520,1);
    ctx.fillStyle=current?accent:"#d2d0ca";ctx.font="bold 24px Arial";
    ctx.fillText(pad(i+1),72,y);
    sleeve(i,124,y-side/2,side);
    const textX=144+side,max=574-textX;
    ctx.fillStyle=current?accent:"#fffaf2";
    const rows=lines(title(i),font,Math.min(34,Math.floor(step*.30)),max,2);
    rows.forEach((t,j)=>ctx.fillText(t,textX,y+(j-(rows.length-1)/2)*Math.min(42,step*.38),max));
    if(current)[13,27,19].forEach((v,k)=>ctx.fillRect(576+k*7,y-v/2,4,v));
  });
  // Single full-size sleeve follows the playing track.
  ctx.save();
  ctx.shadowColor="#2b1b1655";ctx.shadowBlur=34;ctx.shadowOffsetY=17;
  ctx.fillStyle="#fffdf6";const coverSize=themed?340:modern?390:460;
  ctx.fillRect((modern?1640:1596)-coverSize/2,776-coverSize,coverSize,coverSize);
  ctx.restore();
  sleeve(active,(modern?1649:1605)-coverSize/2,785-coverSize,coverSize-18);
  ctx.textAlign="center";ctx.fillStyle=night?"#fff6dd":ink;
  ctx.font="bold 24px Arial";
  ctx.fillText("ĐANG PHÁT    /    "+pad(active+1)+"  ·  "+pad(covers.length),1596,847);
  const now=lines(title(active),font,51,540,2);
  now.forEach((t,j)=>ctx.fillText(t,1596,932+(j-(now.length-1)/2)*62,540));

  // Keep the studio highlights stationary while fine etched details turn.
  ctx.save();
  circle(cx,cy,r);ctx.shadowColor="#05040888";ctx.shadowBlur=48;ctx.shadowOffsetY=26;
  ctx.fillStyle="#0c0c0e";ctx.fill();ctx.restore();
  ctx.save();circle(cx,cy,r-6);ctx.clip();
  ctx.drawImage(deck,541-400,520-400,800,800,cx-r,cy-r,r*2,r*2);
  ctx.restore();
  ctx.lineWidth=2;ctx.strokeStyle="#ffffff3d";circle(cx,cy,r-4);ctx.stroke();
  circle(cx,cy,118);ctx.fillStyle=draft.discColor??discDefaults.discColor;ctx.fill();ctx.strokeStyle="#bd985b";ctx.stroke();
  circle(cx,cy,109);ctx.lineWidth=1;ctx.stroke();
  // Fit the title within the circular label, independent of the spinning grooves.
  ctx.fillStyle=draft.discTextColor??discDefaults.discTextColor;
  let label=lines(playlistName,headingFont,45,174,4);
  if(label.length===4)label=lines(playlistName,headingFont,28,174,4);
  if(label.length===1&&ctx.measureText(label[0]).width>174){
    // Even an unbroken title should not be compressed into a single narrow line.
    const glyphs=Array.from(playlistName);
    const length=Math.ceil(glyphs.length/4);
    label=[];
    for(let i=0;i<glyphs.length;i+=length)label.push(glyphs.slice(i,i+length).join(""));
  }
  const spacing=Math.min(44,133/label.length);
  label.forEach((line,i)=>{
    const y=(i-(label.length-1)/2)*spacing;
    const maxWidth=2*Math.sqrt(100**2-(Math.abs(y)+spacing/2)**2);
    ctx.fillText(line,cx,cy+y,Math.min(maxWidth,174));
  });

  // A fixed metal pickup, with its tip on the outer grooves.
  ctx.save();
  ctx.translate(cx,cy);ctx.shadowColor="#100902aa";ctx.shadowBlur=12;ctx.shadowOffsetY=7;
  ctx.beginPath();ctx.moveTo(197,-560);ctx.lineTo(147,-365);ctx.quadraticCurveTo(144,-349,129,-337);ctx.lineTo(70,-284);
  ctx.lineCap="round";
  for(const [w,color] of [[18,"#302521"],[14,"#b49667"],[7,"#fff0cb"],[3,"#d1b585"]] as const){
    ctx.lineWidth=w;ctx.strokeStyle=color;ctx.stroke();ctx.shadowColor="transparent";
  }
  ctx.translate(70,-284);ctx.rotate(-.74);
  ctx.fillStyle="#191719";ctx.fillRect(-40,-14,78,28);
  ctx.fillStyle="#d6b477";ctx.fillRect(-44,-10,10,20);ctx.fillRect(27,-14,5,28);
  for(const x of [-18,10]){circle(x,0,4);ctx.fill()}
  ctx.restore();

  const style=draft.waveStyle??"rays";
  const wave=waveStyles[style];
  return (target:CanvasRenderingContext2D,seconds:number,levels?:Float32Array,trackTime=seconds)=>{
    target.drawImage(base,0,0);
    target.save();target.translate(cx,cy);target.rotate(seconds*2*Math.PI/rotation);
    // Two gilded arcs on the rotating outer label keep motion legible at small sizes.
    target.strokeStyle="#ebc689";target.lineWidth=3;
    for(const angle of [0,Math.PI]){
      target.beginPath();target.arc(0,0,118,angle,angle+.82);target.stroke();
      target.beginPath();target.arc(0,0,118,angle+.89,angle+.95);target.stroke();
    }
    for(let i=0;i<58;i++){
      const a=i*2.4;
      target.lineWidth=1.7;
      target.strokeStyle=i%2?"#fff2d52e":"#00000052";
      target.beginPath();target.arc(0,0,126+i*2.34,a,a+.13+(i%5)*.11);target.stroke();
    }
    target.restore();
    if(draft.waveform!==false)drawSpectrum(target,cx,levels,trackTime,style,draft[wave.key]??wave.colors);
  };
}
