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
  const [room, deck, logo, ...covers] = await Promise.all([
    loadImage("/playlist/seasons.png"), loadImage("/playlist/deck.png"), loadImage("/playlist/minqca.png"),
    ...tracks.map(t => t.cover ? loadImage(t.cover) : null)
  ]);
  return {room: room!, deck: deck!, logo: logo!, covers};
}

function square(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, side: number) {
  const edge = Math.min(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, (image.naturalWidth-edge)/2, (image.naturalHeight-edge)/2, edge, edge, x, y, side, side);
}

// Keep the silk backdrop, the sleeves and the tonearm static while the vinyl spins.
export function createScene(draft: Draft, art: Awaited<ReturnType<typeof loadArtwork>>, active: number) {
  const base = document.createElement("canvas");
  base.width = width;
  base.height = height;
  const ctx = base.getContext("2d")!;
  const {room,deck,logo,covers} = art;
  const w = room.width/2, h = room.height/2;
  ctx.drawImage(room, (draft.season%2)*w+3, Math.floor(draft.season/2)*h+3, w-6,h-6,0,0,width,height);
  const shade = ctx.createLinearGradient(0,0,0,height);
  shade.addColorStop(0,"#180b0415");
  shade.addColorStop(.46,"#210e0645");
  shade.addColorStop(1,"#100805ce");
  ctx.fillStyle=shade;
  ctx.fillRect(0,0,width,height);
  const fade=ctx.createRadialGradient(405,196,85,405,196,563);
  fade.addColorStop(0,"#0d0912ac");fade.addColorStop(1,"#1e0b0600");
  ctx.fillStyle=fade;ctx.fillRect(0,0,width,height);
  ctx.imageSmoothingQuality="high";
  const columns = Math.ceil(covers.length/2);
  const side = columns===3 ? 232 : 182;
  const gap = 22;
  const rackCenter=480;
  for(let row=0;row<2;row++){
    const total=Math.min(columns,covers.length-row*columns);
    const y=590+(row-1)*side+(row===0?-13:13);
    const start=rackCenter-(total*(side+gap)-gap)/2;
    for(let col=0;col<total;col++){
      const i=row*columns+col, x=start+col*(side+gap);
      ctx.save();
      ctx.shadowColor=i===active?"#ffb455aa":"#100605dd";ctx.shadowBlur=20;ctx.shadowOffsetY=4;
      ctx.fillStyle=i===active?"#ffe4a0":"#cdb498";
      ctx.fillRect(x-3,y-3,side+6,side+6);
      ctx.restore();
      const cover=covers[i];
      if(cover)square(ctx,cover,x,y,side);
      else{
        ctx.fillStyle=["#3f5049","#632d23","#3f3530","#2e4049"][i%4];
        ctx.fillRect(x,y,side,side);
        ctx.fillStyle="#1b1817";ctx.beginPath();ctx.arc(x+side/2,y+side/2,side*.41,0,Math.PI*2);ctx.fill();
        ctx.fillStyle="#edd7ac";ctx.textAlign="center";ctx.font="italic 46px Georgia";
        ctx.fillText(String(i+1).padStart(2,"0"),x+side/2,y+side/2+15);
      }
      if(i!==active){ctx.fillStyle="#180c062e";ctx.fillRect(x,y,side,side)}
      else{
        ctx.strokeStyle="#ffe1a0";ctx.lineWidth=6;
        ctx.strokeRect(x-3,y-3,side+6,side+6);
      }
    }
  }
  const dx=936,dy=282,scale=.645;
  ctx.save();
  ctx.shadowColor="#0c0504da";ctx.shadowOffsetY=23;ctx.shadowBlur=40;
  ctx.drawImage(deck,dx,dy,1448*scale,1086*scale);
  ctx.restore();
  ctx.textAlign="left";
  ctx.shadowColor="#130904";ctx.shadowOffsetY=4;ctx.shadowBlur=12;
  const logoWidth=324;
  ctx.drawImage(logo,92,17,logoWidth,logoWidth*logo.naturalHeight/logo.naturalWidth);
  const name=draft.name?.trim().normalize("NFC")||"Playlist cà phê";
  ctx.fillStyle="#fff5e4";
  let size=96;
  do {ctx.font=typeface(draft.playlistFont,size);size-=2} while(ctx.measureText(name).width>800&&size>42);
  ctx.fillText(name,96,251,800);
  ctx.fillStyle="#ffdaa2";ctx.font="bold 25px Arial";
  ctx.fillText("ĐANG PHÁT     /     "+String(active+1).padStart(2,"0")+"   ·   "+String(covers.length).padStart(2,"0"),100,940);
  ctx.fillStyle="#fff5e4";
  const title=draft.tracks[active].title.trim().normalize("NFC") || "Tên bài hát";
  let fontSize=62;
  do {ctx.font=typeface(draft.songFont??"Lora",fontSize);fontSize-=2} while(ctx.measureText(title).width>786&&fontSize>28);
  ctx.fillText(title,98,1028,786);
  return (target:CanvasRenderingContext2D, seconds:number)=>{
    target.drawImage(base,0,0);
    target.save();
    // The room reflections and stylus stay fixed as the label spins.
    target.translate(dx+541*scale,dy+520*scale);
    target.scale(scale,scale);
    target.rotate(seconds*2*Math.PI/rotation);
    // Fine rotating groove details stay inside the pickup's radius.
    target.lineWidth=1.6;
    for(let i=0;i<32;i++){
      const a=i*2.4;
      target.strokeStyle=i%2?"#ffedca20":"#00000036";
      target.beginPath();
      target.arc(0,0,210+i*6.5,a,a+.12+(i%5)*.08);
      target.stroke();
    }
    const label=covers[active];
    target.beginPath();target.arc(0,0,150,0,Math.PI*2);target.clip();
    if(label)square(target,label,-150,-150,300);
    else {
      target.textAlign="center";target.font="bold 36px Georgia";target.fillStyle="#f4dbab";
      target.fillText("MinqCa",0,-56);
    }
    target.restore();
    target.save();
    target.translate(dx+541*scale,dy+520*scale);
    target.scale(scale,scale);
    target.beginPath();target.arc(0,0,27,0,Math.PI*2);target.clip();
    target.drawImage(deck,-541,-520,1448,1086);
    target.restore();
  };
}
