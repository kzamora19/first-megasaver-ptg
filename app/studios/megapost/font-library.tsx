"use client";
import type {Design} from "./editor";
import "@fontsource/anton/400.css";
import "@fontsource/archivo-black/400.css";
import "@fontsource/bebas-neue/400.css";
import "@fontsource/bangers/400.css";
import "@fontsource/oswald/400.css";
import "@fontsource/oswald/700.css";
import "@fontsource/league-spartan/400.css";
import "@fontsource/league-spartan/700.css";
import "@fontsource/league-spartan/900.css";
import "@fontsource/barlow-condensed/400.css";
import "@fontsource/barlow-condensed/400-italic.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/700-italic.css";
import "@fontsource/barlow-condensed/900.css";
import "@fontsource/barlow-condensed/900-italic.css";
import "@fontsource/montserrat/400.css";
import "@fontsource/montserrat/400-italic.css";
import "@fontsource/montserrat/700.css";
import "@fontsource/montserrat/700-italic.css";
import "@fontsource/montserrat/900.css";
import "@fontsource/montserrat/900-italic.css";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/400-italic.css";
import "@fontsource/poppins/700.css";
import "@fontsource/poppins/700-italic.css";
import "@fontsource/poppins/900.css";
import "@fontsource/poppins/900-italic.css";
import "@fontsource/roboto-condensed/400.css";
import "@fontsource/roboto-condensed/400-italic.css";
import "@fontsource/roboto-condensed/700.css";
import "@fontsource/roboto-condensed/700-italic.css";
import "@fontsource/roboto-condensed/900.css";
import "@fontsource/roboto-condensed/900-italic.css";
import "@fontsource/nunito/400.css";
import "@fontsource/nunito/400-italic.css";
import "@fontsource/nunito/700.css";
import "@fontsource/nunito/700-italic.css";
import "@fontsource/nunito/900.css";
import "@fontsource/nunito/900-italic.css";
import "@fontsource/lato/400.css";
import "@fontsource/lato/400-italic.css";
import "@fontsource/lato/700.css";
import "@fontsource/lato/700-italic.css";
import "@fontsource/lato/900.css";
import "@fontsource/lato/900-italic.css";
import "@fontsource/playfair-display/400.css";
import "@fontsource/playfair-display/400-italic.css";
import "@fontsource/playfair-display/700.css";
import "@fontsource/playfair-display/700-italic.css";
import "@fontsource/playfair-display/900.css";
import "@fontsource/playfair-display/900-italic.css";
import "@fontsource/pacifico/400.css";
import "@fontsource/lobster/400.css";
import "@fontsource/dancing-script/400.css";
import "@fontsource/dancing-script/700.css";
import "@fontsource/russo-one/400.css";

export const fontGroups=[
  {
    "label": "Bold promotional",
    "fonts": [
      "Anton",
      "Archivo Black",
      "Bebas Neue",
      "Bangers",
      "Oswald",
      "League Spartan",
      "Barlow Condensed"
    ]
  },
  {
    "label": "Clean and modern",
    "fonts": [
      "Montserrat",
      "Poppins",
      "Roboto Condensed",
      "Nunito",
      "Lato"
    ]
  },
  {
    "label": "Elegant and decorative",
    "fonts": [
      "Playfair Display",
      "Pacifico",
      "Lobster",
      "Dancing Script",
      "Russo One"
    ]
  },
  {
    "label": "Classic and system fonts",
    "fonts": [
      "Arial Black",
      "Arial",
      "Impact",
      "Georgia",
      "Trebuchet MS",
      "Verdana",
      "Tahoma",
      "Times New Roman",
      "Courier New",
      "Segoe UI",
      "sans-serif",
      "serif",
      "cursive"
    ]
  }
];
export const textFonts=fontGroups.flatMap(group=>group.fonts);
const bundledFonts=new Set(["Anton","Archivo Black","Bebas Neue","Bangers","Oswald","League Spartan","Barlow Condensed","Montserrat","Poppins","Roboto Condensed","Nunito","Lato","Playfair Display","Pacifico","Lobster","Dancing Script","Russo One"]);
export function fontStack(font:string){
 const family=["sans-serif","serif","cursive","monospace"].includes(font)?font:JSON.stringify(font);
 return family+", Arial, sans-serif";
}
export function FontOptions(){return <>{fontGroups.map(group=><optgroup key={group.label} label={group.label}>{group.fonts.map(font=><option key={font} value={font} style={{fontFamily:fontStack(font)}}>{font}</option>)}</optgroup>)}</>;}
export function FontSample({font,weight=700,italic=false}:{font:string;weight?:number;italic?:boolean}){
 return <p aria-label="Font preview" style={{fontFamily:fontStack(font),fontWeight:weight,fontStyle:italic?"italic":"normal",fontSize:22,lineHeight:1.25,overflowWrap:"anywhere",margin:"5px 0"}}>Mega Sale · ₱12,999</p>;
}
export async function loadArtworkFonts(design:Design){
 // CSS is bundled at build time; request only fonts actually used by the artwork.
 const selections=[{font:design.font,italic:false,bold:true},...Object.values(design.textEditing?.styles??{}).filter(s=>!!s).map(s=>({font:s!.font??design.font,italic:!!s!.italic,bold:s!.bold!==false})),...(design.textEditing?.wordarts??[]).map(a=>({font:a.style.font??"Arial Black",italic:!!a.style.italic,bold:a.style.bold!==false}))];
 const jobs=new Map<string,Promise<FontFace[]>>();
 for(const entry of selections){
  if(!bundledFonts.has(entry.font))continue;
  // Existing native artwork uses 700/800/900; include them when bold is selected.
  for(const weight of entry.bold?[700,800,900]:[400]){
   const spec=(entry.italic?"italic ":"")+weight+" 32px "+JSON.stringify(entry.font);
   if(!jobs.has(spec))jobs.set(spec,document.fonts.load(spec,"Mega Sale 0123456789 ₱"));
  }
 }
 const results=await Promise.all(jobs.values());
 if(results.some(faces=>faces.length===0))throw Error("A selected artwork font is unavailable. Choose another font or reload MegaPost.");
}
