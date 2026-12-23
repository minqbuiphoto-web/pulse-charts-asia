import "@fontsource/dancing-script/700.css";
import "@fontsource/lora/700.css";
import "@fontsource/mali/700.css";
import "@fontsource/lobster/400.css";
import "@fontsource/pacifico/400.css";
import "@fontsource/playfair-display/700.css";
import "@fontsource/quicksand/700.css";
import "@fontsource/be-vietnam-pro/700.css";

export const fonts = [
  {name:"Dancing Script", weight:700},
  {name:"Lora", weight:700},
  {name:"Mali", weight:700},
  {name:"Lobster", weight:400},
  {name:"Pacifico", weight:400},
  {name:"Playfair Display", weight:700},
  {name:"Quicksand", weight:700},
  {name:"Be Vietnam Pro", weight:700},
  {name:"Times New Roman", weight:700},
  {name:"Arial", weight:700},
];
export function typeface(name:string|undefined,size:number){
  const font=fonts.find(f=>f.name===name)??fonts[0];
  return font.weight+' '+size+'px "'+font.name+'", serif';
}

export const isModernScene=(id:number)=>(id>=4&&id<=12)||(id>=21&&id<=24);
export const creditFont=(season:number)=>isModernScene(season)?"Be Vietnam Pro":"Dancing Script";
