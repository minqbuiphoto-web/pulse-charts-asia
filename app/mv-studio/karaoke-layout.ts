export type KaraokeAppearance={fontFamily:string;fontSize:number;gap:number;waitingColor:string;highlightColor:string;outlineColor:string;highlightOutlineColor:string;shadowColor:string;outlineWidth:number;shadowSize:number};
export const defaultKaraoke:KaraokeAppearance={fontFamily:"Arial",fontSize:70,gap:90,waitingColor:"#ffffff",highlightColor:"#ff4314",outlineColor:"#0101d1",highlightOutlineColor:"#ffffff",shadowColor:"#000000",outlineWidth:5,shadowSize:2.5};
export function sanitizeKaraoke(value?:Partial<KaraokeAppearance>):KaraokeAppearance{
 const result={...defaultKaraoke,...value};
 for(const key of ["waitingColor","highlightColor","outlineColor","highlightOutlineColor","shadowColor"] as const)if(!/^#[0-9a-f]{6}$/i.test(result[key]))result[key]=defaultKaraoke[key];
 for(const [key,min,max] of [["fontSize",12,80],["gap",20,240],["outlineWidth",0,6],["shadowSize",0,10]] as const){const v=Number(result[key]);result[key]=Number.isFinite(v)?Math.max(min,Math.min(max,v)):defaultKaraoke[key]}
 return result;
}
// Pure time-based transitions: seeking and paused preview match exported frames.
export function karaokeSchedule<T extends {time:number;end:number;countdown?:boolean;holdUntilNext?:boolean;finalHoldSeconds?:number}>(rows:T[],outputEnd=Infinity){
 const cues=rows.map((row,i)=>{
  const start=Math.max(0,row.time-3,rows[i-1]?.end??0);
  return row.countdown&&start<row.time?start:undefined;
 });
 // Resume alternating lines together at the next verse, after an instrumental gap.
 const startsVerse=rows.map((row,i)=>i===0||(!rows[i-1].holdUntilNext&&(row.time-rows[i-1].end>=3||cues[i]!==undefined)));
 const slots=rows.map((row,index)=>{
  const other=rows[index+1],replacement=rows[index+2];
  const trigger=other&&!startsVerse[index+1]?other.time+Math.min(.2,Math.max(0,other.end-other.time)*.1):row.end;
  const fadeStart=Math.max(row.end,trigger);
  // No active or waiting line may outlive the last end timestamp in its phrase.
  const phraseEnd=!other||startsVerse[index+1]?row.end:!replacement||startsVerse[index+2]?other.end:Infinity;
  const transitionEnd=Math.min(phraseEnd,fadeStart+.35,replacement?.time??Infinity,row.holdUntilNext?Infinity:cues[index+1]??Infinity,cues[index+2]??Infinity,outputEnd);
  // Hold the completed sweep independently of the next line's countdown.
  const holdEnd=row.holdUntilNext?Math.min(other?.time??row.end+Math.max(0,row.finalHoldSeconds??0),outputEnd):0;
  const showEnd=Math.max(transitionEnd,holdEnd);
  return {...row,index,cueStart:cues[index],fadeStart:Math.min(Math.max(fadeStart,holdEnd),showEnd),showEnd};
 });
 let verseStart=0;
 return slots.map((row,index)=>{
  if(startsVerse[index])verseStart=index;
  const showStart=index-verseStart<2?rows[verseStart].time:Math.min(row.time,Math.max(rows[index-1].time,slots[index-2].showEnd));
  const visibleFrom=Math.max(showStart,cues[index-1]!==undefined?rows[index-1].time:0);
  return {...row,showStart:visibleFrom,fadeIn:Math.min(.2,Math.max(0,(row.cueStart??row.time)-visibleFrom))};
 });
}
export function karaokeOpacity(row:{showStart:number;showEnd:number;fadeStart:number;fadeIn:number},time:number){
 const enter=row.fadeIn>0?Math.min(1,(time-row.showStart)/row.fadeIn):1;
 const leave=row.showEnd>row.fadeStart?Math.min(1,(row.showEnd-time)/(row.showEnd-row.fadeStart)):1;
 return Math.max(0,Math.min(enter,leave));
}
