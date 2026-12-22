import {typeface} from "./fonts";
export type Track = { title: string; audio?: File; cover?: File };
export type Draft = { hiddenTracks?:Track[]; name?:string; playlistFont?:string; songFont?:string; season: number; tracks: Track[] };
export const seasons = ["Xuân", "Hạ", "Thu", "Đông"];
export const rotation = 6;
export const width = 1920;
export const height = 1080;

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

export async function loadArtwork(tracks: Track[]) {
  const [room, deck, logo, refreshments, ...covers] = await Promise.all([
    loadImage("/playlist/seasons.png"), loadImage("/playlist/deck.png"), loadImage("/playlist/minqca.png"),
    loadImage("/playlist/refreshments.png"),
    ...tracks.map(t => t.cover ? loadImage(t.cover) : null)
  ]);
  return {room: room!, deck: deck!, logo: logo!, refreshments: refreshments!, covers};
}

function square(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, side: number) {
  const edge = Math.min(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, (image.naturalWidth-edge)/2, (image.naturalHeight-edge)/2, edge, edge, x, y, side, side);
}

// Preview and MP4 share this layout. Only the record grooves move between frames.
export function createScene(draft: Draft, art: Awaited<ReturnType<typeof loadArtwork>>, active: number) {
  const base = document.createElement("canvas");
  base.width = width;
  base.height = height;
  const ctx = base.getContext("2d")!;
  const {room,deck,logo,refreshments,covers} = art;
  const w = room.width/2, h = room.height/2;
  ctx.drawImage(room, (draft.season%2)*w+3, Math.floor(draft.season/2)*h+3, w-6,h-6,0,0,width,height);
  ctx.imageSmoothingQuality="high";
  // Each row of the transparent sheet holds two seasonal pairs. Keep cup handles intact.
  const [top,left,divider,right]=[
    [0,0,441,880], [0,883,1319,1774],
    [445,0,440,870], [445,873,1329,1774]
  ][draft.season];
  ctx.save();
  ctx.shadowColor="#271b1566";ctx.shadowBlur=17;ctx.shadowOffsetX=3;ctx.shadowOffsetY=10;
  ctx.drawImage(refreshments,left,top,divider-left,442,1320,33,218,218);
  ctx.drawImage(refreshments,divider,top,right-divider,442,1572,45,194,194);
  ctx.restore();
  const accent="#f6d49b";
  const ink=["#492537","#163c38","#492716","#1c324c"][draft.season];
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
  ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(1100,0);ctx.lineTo(836,height);ctx.lineTo(0,height);ctx.closePath();
  const panel=ctx.createLinearGradient(0,0,940,1050);
  panel.addColorStop(0,"#0f141afc");panel.addColorStop(1,ink+"ea");
  ctx.fillStyle=panel;ctx.fill();
  ctx.drawImage(logo,72,32,270,270*logo.height/logo.width);
  ctx.fillStyle="#fff8e9";ctx.textBaseline="middle";
  const heading=lines(draft.name?.trim().normalize("NFC")||"Playlist cà phê",draft.playlistFont??"Dancing Script",78,675,1);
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
  ctx.fillStyle="#fffdf6";ctx.fillRect(1353,290,486,486);
  ctx.restore();
  sleeve(active,1362,299,468);
  ctx.textAlign="center";ctx.fillStyle=ink;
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
  circle(cx,cy,118);ctx.fillStyle="#151416";ctx.fill();ctx.strokeStyle="#bd985b";ctx.stroke();
  circle(cx,cy,109);ctx.lineWidth=1;ctx.stroke();
  ctx.fillStyle=accent;ctx.font="bold 31px 'Times New Roman',serif";
  ctx.fillText("PLAYLIST",cx,cy+2);
  ctx.fillRect(cx-24,cy-32,48,1);ctx.fillRect(cx-24,cy+32,48,1);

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

  return (target:CanvasRenderingContext2D,seconds:number)=>{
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
  };
}
