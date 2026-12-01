// Pure MegaPost helpers; no private prices or implicit approval.
export const templates = Object.freeze({
  payday: {label:"Payday Sale",headline:"Gawin nating sulit ang Payday mo!",background:"#10234e",accent:"#ffe04f",ink:"#14254b"},
  holiday: {label:"Holiday Sale",headline:"Bigger & Brighter Holidays",background:"#063c48",accent:"#f5d36f",ink:"#15343c"},
  standard: {label:"Single Product",headline:"Special Promotion",background:"#153c9b",accent:"#d7f5ff",ink:"#132f68"},
  weekend: {"label":"Weekend Sale","headline":"Weekend Deals","background":"#11337a","accent":"#b3192b","ink":"#ffffff"},
  flash: {"label":"Flash Sale","headline":"Flash Sale","background":"#342070","accent":"#a11945","ink":"#ffffff"},
  special: {"label":"Special Promotion","headline":"Special Promotion","background":"#123763","accent":"#a41425","ink":"#ffffff"},
  appliance: {"label":"Appliance Promotion","headline":"Appliance Offers","background":"#124568","accent":"#00588a","ink":"#ffffff"},
  furniture: {"label":"Furniture Promotion","headline":"Furniture Offers","background":"#594368","accent":"#77363a","ink":"#ffffff"},
  gadget: {"label":"Gadget Promotion","headline":"Gadget Offers","background":"#30296a","accent":"#184f92","ink":"#ffffff"},
  clearance: {"label":"Clearance Sale","headline":"Clearance Sale","background":"#27385b","accent":"#a62726","ink":"#ffffff"},
  freebie: {"label":"Freebie Promotion","headline":"Special Offer","background":"#13483e","accent":"#075b53","ink":"#ffffff"},
  installment: {"label":"Installment Promotion","headline":"Payment Options","background":"#223d65","accent":"#185083","ink":"#ffffff"}
});
export const layouts=Object.freeze({square:[1080,1080],portrait:[1080,1350],story:[1080,1920],instagramStory:[1080,1920],landscape:[1200,628],highResolutionSquare:[2160,2160]});
export function validApproval(offer,today){
 return !!offer && typeof offer.approval_id==="string" && !!offer.approval_id &&
 !offer.price_conflict && /^\d{4}-\d{2}-\d{2}$/.test(today) &&
 /^\d{4}-\d{2}-\d{2}$/.test(offer.valid_from||"") && /^\d{4}-\d{2}-\d{2}$/.test(offer.valid_to||"") &&
 offer.valid_from<=today && today<=offer.valid_to && typeof offer.advertised_price==="number" &&
 Number.isFinite(offer.advertised_price)&&offer.advertised_price>0&&offer.advertised_price<=9999999999.99 &&
 Math.abs(offer.advertised_price-Math.round(offer.advertised_price*100)/100)<1e-8;
}
export function sameApproval(saved,latest,today){
 return validApproval(saved,today)&&validApproval(latest,today)&&
 ["offer_id","memo_id","barcode","description","campaign","valid_from","valid_to","source_file","source_page","approval_id","advertised_price","memo_srp","display_srp","srp_source","brand","product_description","category","source_kind","offer_terms"].every(k=>saved[k]===latest[k]);
}
// Active, branch-scoped registry offer selected explicitly by the user.
export function selectedPromoPrice(offer,today){
 if(!offer||!offer.offer_id||!offer.memo_id||!offer.barcode||!offer.source_file||!Number.isInteger(offer.source_page)||!(offer.source_page>=1&&(!offer.source_kind||offer.source_kind==="registry")||offer.source_page===0&&offer.source_kind==="legacy"&&/^legacy:[0-9a-f-]{36}$/i.test(offer.offer_id))||
 !/^\d{4}-\d{2}-\d{2}$/.test(today)||!/^\d{4}-\d{2}-\d{2}$/.test(offer.valid_from||"")||!/^\d{4}-\d{2}-\d{2}$/.test(offer.valid_to||"")||
 offer.valid_from>today||today>offer.valid_to)return null;
 const price=offer.tag_price;
 if(typeof price==="number"&&Number.isFinite(price)&&price>0&&price<=9999999999.99&&Math.abs(price-Math.round(price*100)/100)<1e-8)return price;
 return validApproval(offer,today)?offer.advertised_price:null;
}
export function sameSelectedPromo(saved,latest,today){
 const price=selectedPromoPrice(saved,today);
 return price!==null&&price===selectedPromoPrice(latest,today)&&
 ["offer_id","memo_id","barcode","description","campaign","valid_from","valid_to","source_file","source_page","tag_price","price_conflict","approval_id","advertised_price","memo_srp","display_srp","srp_source","brand","product_description","category","source_kind","offer_terms"].every(k=>saved[k]===latest[k]);
}
// A regular artwork is not a promotion. It uses only a positively identified
// Product SRP row; export re-fetches that row in the same authorized branch.
export function selectedArtworkPrice(offer,today){
 if(offer?.source_kind!=="srp")return selectedPromoPrice(offer,today);
 if(!/^srp:[0-9a-f-]{36}$/i.test(offer.offer_id||"")||!offer.memo_id||!offer.barcode||!offer.source_file||
    offer.valid_from||offer.valid_to||offer.source_page!==0)return null;
 const price=offer.display_srp;
 return typeof price==="number"&&Number.isFinite(price)&&price>0&&price<=9999999999.99&&
 Math.abs(price-Math.round(price*100)/100)<1e-8&&price===offer.tag_price?price:null;
}
export function sameSelectedArtwork(saved,latest,today){
 if(saved?.source_kind!=="srp")return sameSelectedPromo(saved,latest,today);
 const price=selectedArtworkPrice(saved,today);
 return !!latest&&latest.source_kind==="srp"&&price!==null&&price===selectedArtworkPrice(latest,today)&&
 ["offer_id","memo_id","barcode","description","brand","category","source_file","source_page","display_srp","tag_price","source_kind"].every(k=>saved[k]===latest[k]);
}
export function safeFileName(barcode){return String(barcode||"product").replace(/[^A-Za-z0-9_-]/g,"_").slice(0,80)||"product";}
// Small dependency-free ZIP STORE writer (CRC-32, UTF-8 filenames); no data is sent to a server.
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
export function storeZip(entries){
 if(!entries.length||entries.length>100)throw Error("ZIP requires 1–100 entries.");
 const parts=[],central=[];let offset=0,centralSize=0;const names=new Set();
 for(const entry of entries){
  if(typeof entry.name!=="string"||!/^[A-Za-z0-9_.-]{1,160}$/.test(entry.name)||entry.name==="."||entry.name===".."||names.has(entry.name))throw Error("Invalid or duplicate ZIP name.");
  names.add(entry.name);const name=new TextEncoder().encode(entry.name),bytes=entry.bytes;
  if(!(bytes instanceof Uint8Array)||bytes.length>50*1024*1024||offset+bytes.length>250*1024*1024)throw Error("ZIP exceeds safe size.");
  const crc=crc32(bytes),local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x800,true);lv.setUint16(12,33,true);lv.setUint32(14,crc,true);lv.setUint32(18,bytes.length,true);lv.setUint32(22,bytes.length,true);lv.setUint16(26,name.length,true);local.set(name,30);
  const c=new Uint8Array(46+name.length),cv=new DataView(c.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(14,33,true);cv.setUint32(16,crc,true);cv.setUint32(20,bytes.length,true);cv.setUint32(24,bytes.length,true);cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);c.set(name,46);
  parts.push(local,bytes);central.push(c);offset+=local.length+bytes.length;centralSize+=c.length;
 }
 const end=new Uint8Array(22),ev=new DataView(end.buffer);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,entries.length,true);ev.setUint16(10,entries.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
 return new Blob([...parts,...central,end],{type:"application/zip"});
}
