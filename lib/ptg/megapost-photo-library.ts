"use client";
import {createClient} from "@/lib/supabase/client";
import {getPtgAppSessionId,invokePtgAuth} from "@/lib/ptg/auth-client";

const endpoint="https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-product-photos";
const key=process.env.NEXT_PUBLIC_MEGAPOST_PHOTO_LIBRARY_KEY;
// Production and staging credentials must not cross project boundaries.
// Staging remains manual-upload-only until an isolated library is provisioned.
export const megaPostPhotoLibraryEnabled=process.env.NEXT_PUBLIC_PTG_ENABLE_MEGAPOST_PHOTO_LIBRARY==="true"&&
 process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/,"")==="https://agknxlowackphvwyvxge.supabase.co"&&!!key;
type Photo={id:string;description:string;barcode_norm:string;brand_norm:string;model_norm:string;is_primary:boolean};
export type SharedPhotoResult={photos:Photo[];match:"barcode"|"model"|"description"|"none";requiresConfirmation:boolean};
async function request(body:Record<string,unknown>){
 if(!megaPostPhotoLibraryEnabled||!key)throw Error("Shared photo library is not configured for this environment.");
 const session=getPtgAppSessionId();
 const auth=await invokePtgAuth("session");const a=auth.account;
 if(!a||a.mustChangePassword||!(a.role==="SYSTEM_ADMIN"||a.role==="BRANCH_ADMIN"||(a.role==="BRANCH_USER"&&a.legacyRole.trim().toUpperCase()==="TEAM LEADER")))throw Error("Studio access required.");
 const {data,error}=await createClient().auth.getSession();
 if(error||!data.session?.access_token||!session||getPtgAppSessionId()!==session)throw Error("PTG session changed.");
 const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json",apikey:key,Authorization:"Bearer "+data.session.access_token,"x-ptg-session-id":session},
  body:JSON.stringify(body),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20000)});
 const result=await response.json();
 if(!response.ok||getPtgAppSessionId()!==session)throw Error("Shared product photo unavailable.");
 return result;
}
export async function resolveMegaPostPhotos(product:{barcode:string;description:string;brand?:string;model?:string}):Promise<SharedPhotoResult>{
 const data=await request({action:"resolve",product});
 if(!Array.isArray(data.photos)||!["barcode","model","description","none"].includes(data.match))throw Error("Invalid shared library receipt.");
 const photos=data.photos.filter((row:Photo)=>typeof row.id==="string"&&/^[0-9a-f-]{36}$/i.test(row.id)).slice(0,20).map((row:Photo)=>({id:row.id,description:String(row.description||""),barcode_norm:String(row.barcode_norm||""),brand_norm:String(row.brand_norm||""),model_norm:String(row.model_norm||""),is_primary:row.is_primary===true}));
 return {photos,match:data.match,requiresConfirmation:data.match!=="barcode"||data.requiresConfirmation===true};
}
export async function getMegaPostPhoto(id:string){
 if(!/^[0-9a-f-]{36}$/i.test(id))throw Error("Invalid photo selection.");
 const data=await request({action:"image",id,thumbnail:false});
 if(!["image/png","image/jpeg","image/webp"].includes(data.mime)||typeof data.base64!=="string"||data.base64.length>2796212||!/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64))throw Error("Invalid shared image response.");
 return "data:"+data.mime+";base64,"+data.base64;
}
