"use client";
import {useEffect,useRef,useState} from "react";
import {parseCampaignReference,type CampaignReference} from "@/lib/ptg/campaign-reference.mjs";
import {getPtgAppSessionId} from "@/lib/ptg/auth-client";
export default function CampaignReferenceReview({branch=""}:{branch?:string}){
 const [packet,setPacket]=useState<CampaignReference>(),[message,setMessage]=useState("");
 const generation=useRef(0);
 useEffect(()=>{generation.current++;setPacket(undefined);setMessage("");return()=>{generation.current++;};},[branch]);
 useEffect(()=>{const session=getPtgAppSessionId();const check=()=>{if(getPtgAppSessionId()!==session){generation.current++;setPacket(undefined);setMessage("Session changed. Reopen the reference.");}};window.addEventListener("focus",check);window.addEventListener("storage",check);return()=>{window.removeEventListener("focus",check);window.removeEventListener("storage",check);};},[]);
 async function open(file?:File){
  const run=++generation.current,session=getPtgAppSessionId();setPacket(undefined);setMessage("");if(!file)return;
  try{if(file.size>250000||!session)throw Error("Sign in and choose a campaign JSON file up to 250 KB.");const value=parseCampaignReference(JSON.parse(await file.text()),branch);if(run!==generation.current||session!==getPtgAppSessionId())return;setPacket(value);}
  catch(e){if(run===generation.current)setMessage(e instanceof Error?e.message:"Reference unavailable.");}
 }
 return <details><summary>Campaign reference review</summary><p>Open the JSON packet downloaded from Sales Tracker. This is an operator-supplied reference, not proof of authorization, publication, approved promotion or attributed sales. It is not uploaded or saved.</p><label>Campaign reference file<input type="file" accept=".json,application/json" onChange={e=>void open(e.target.files?.[0])}/></label>{message&&<p role="status">{message}</p>}{packet&&<><p><strong>{packet.title}</strong> · {packet.startsOn} to {packet.endsOn}</p><p>Campaign ID: <code>{packet.campaignId}</code></p><p>Referenced branches: {packet.branches.map(b=>b.name+" ("+b.code+")").join(", ")}</p><button type="button" onClick={()=>void navigator.clipboard.writeText(packet.campaignId).then(()=>setMessage("Campaign ID copied. Include it in the project or import review reference.")).catch(()=>setMessage("Select the ID to copy it."))}>Copy campaign reference ID</button>{packet.memoLinks.length>0&&<ul>{packet.memoLinks.map((l,i)=><li key={i}>{l.label} · {l.url}</li>)}</ul>}<button type="button" onClick={()=>{generation.current++;setPacket(undefined);setMessage("");}}>Clear reference</button></>}</details>;
}
