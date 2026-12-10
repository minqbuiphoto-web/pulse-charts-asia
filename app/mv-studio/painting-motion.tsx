export type WindPoint={x:number; y:number; radius:number};
export type PaintingMotion={text:string; points:WindPoint[]};
export type SceneNotes=Partial<Record<"landscape"|"vertical",(PaintingMotion|null)[]>>;
export const emptyMotion:PaintingMotion={text:"",points:[]};

function fold(s:string){return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/đ/g,"d")}
export function describedWeather(text:string){
  const words=fold(text);
  for(const [name,kind] of [["tuyet","snow"],["mua","rain"],["suong","fog"],["hoa roi","petals"],["la roi","leaves"],["bui sang","dust"]] as const){
    if(new RegExp("\\b"+name+"\\b").test(words)&&!words.includes("khong "+name)&&!words.includes("khong co "+name))return kind;
  }
}
export function MotionEditor({url,vertical,value,change,radius,setRadius}:{
  url:string;vertical:boolean;value:PaintingMotion;change:(plan:PaintingMotion)=>void;radius:number;setRadius:(r:number)=>void;
}){
  return <div className="painting-editor">
    <label>Mô tả chuyển động của tranh<textarea value={value.text} onChange={e=>change({...value,text:e.target.value})} placeholder="Tóc bay nhẹ sang trái, vạt áo lay chậm, ánh đèn ổn định"/></label>
    <small>Chấm vào tóc, vạt áo hoặc lá trên tranh. Mô tả hướng trái, phải, lên, xuống và mức nhẹ, mạnh, nhanh, chậm. Có thể thêm tuyết, mưa hoặc sương.</small>
    <label>Bán kính vùng lay · {radius}% <input type="range" min={2} max={18} value={radius} onChange={e=>setRadius(+e.target.value)}/></label>
    <button type="button" aria-label="Chọn vùng chuyển động trên tranh" className="painting-map" style={{aspectRatio:vertical?"9/16":"16/9"}} onClick={e=>{
      const r=e.currentTarget.getBoundingClientRect();
      change({...value,points:[...value.points,{x:e.detail?(e.clientX-r.left)/r.width:.5,y:e.detail?(e.clientY-r.top)/r.height:.5,radius}]});
    }}><img src={url} alt="" draggable={false}/>{value.points.map((p,i)=><i key={i} style={{left:p.x*100+"%",top:p.y*100+"%",width:p.radius*2*(vertical?1:9/16)+"%"}}/>)}</button>
    {!!value.points.length&&<button type="button" onClick={()=>change({...value,points:value.points.slice(0,-1)})}>Bỏ vùng vừa chọn</button>}
  </div>;
}
export function preparePainting(ctx:CanvasRenderingContext2D,plan:PaintingMotion){
  const {width,height}=ctx.canvas,original=ctx.getImageData(0,0,width,height);
  const words=fold(plan.text),strength=/manh/.test(words)?0.15:/nhe|khe/.test(words)?0.065:0.1;
  const cycles=/cham/.test(words)?2:/nhanh/.test(words)?5:3;
  const dx=/trai/.test(words)?-1:/phai/.test(words)?1:0.45,dy=/xuong/.test(words)?1:/len/.test(words)?-1:0.85;
  const weights=new Float32Array(width*height);
  for(const p of plan.points){
    const r=p.radius*Math.min(width,height)/100,cx=p.x*width,cy=p.y*height;
    for(let y=Math.max(0,Math.floor(cy-r));y<Math.min(height,cy+r);y++){
      for(let x=Math.max(0,Math.floor(cx-r));x<Math.min(width,cx+r);x++){
        const falloff=Math.max(0,1-((x-cx)**2+(y-cy)**2)/(r*r));
        const i=y*width+x;weights[i]=Math.max(weights[i],falloff**2*r*strength);
      }
    }
  }
  const moving:number[]=[];let left=width,right=0,top=height,bottom=0;
  for(let i=0;i<weights.length;i++)if(weights[i]>.005){
    moving.push(i);const x=i%width,y=Math.floor(i/width);
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  const output=new ImageData(new Uint8ClampedArray(original.data),width,height);
  return (progress:number)=>{
    const phase=progress*2*Math.PI*cycles;
    for(const i of moving){
      const x=i%width,y=Math.floor(i/width),lag=(y+.3*x)/Math.min(width,height)*11;
      const offset=weights[i]*(Math.sin(phase-lag)+.22*Math.sin(2*phase-1.3*lag));
      const u=Math.max(0,Math.min(width-1.001,x-dx*offset)),v=Math.max(0,Math.min(height-1.001,y-dy*offset));
      const ix=Math.floor(u),iy=Math.floor(v),fx=u-ix,fy=v-iy,a=(iy*width+ix)*4,b=a+width*4;
      for(let c=0;c<3;c++)output.data[i*4+c]=(1-fy)*((1-fx)*original.data[a+c]+fx*original.data[a+4+c])+fy*((1-fx)*original.data[b+c]+fx*original.data[b+4+c]);
    }
    if(moving.length)ctx.putImageData(output,0,0,left,top,right-left+1,bottom-top+1);
  };
}
