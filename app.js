'use strict';
const $=id=>document.getElementById(id), app=$('app'), caps={1:[5],2:[3,3],3:[3,3,3],4:[1,1,1,1]};
let db,state={reports:[],draft:null},screen='home',rid=null,working=null,reportDraft=null,queue=Promise.resolve(),preparedSend=null;
const uid=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2);const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const clone=x=>x instanceof Blob?x:Array.isArray(x)?x.map(clone):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,clone(v)])):x;const report=()=>state.reports.find(r=>r.id===rid);const notice=t=>$('notice').textContent=t;const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Coalesce writes: large reports no longer enqueue an entire copy on every keystroke.
let revision=0,savedRevision=0,writing=false,waiters=[];
function persist(){
 const target=++revision;
 queue=new Promise((resolve,reject)=>waiters.push({target,resolve,reject}));
 queue.catch(e=>notice('Error de guardado: '+(e?.message||e)));
 if(!writing)void drainWrites();
 return queue;
}
async function drainWrites(){
 writing=true;
 try{
  while(savedRevision<revision){
   const target=revision,snapshot=clone(state);
   try{await new Promise((ok,no)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(snapshot,'state');tx.oncomplete=ok;tx.onerror=()=>no(tx.error||Error('La escritura falló'));tx.onabort=()=>no(tx.error||Error('Escritura cancelada'))})}
   catch(e){const failed=waiters;waiters=[];failed.forEach(w=>w.reject(e));return}
   savedRevision=target;const done=waiters.filter(w=>w.target<=target);waiters=waiters.filter(w=>w.target>target);done.forEach(w=>w.resolve());
  }
 }finally{writing=false;if(waiters.length)void drainWrites()}
}
function el(tag,text,cls){const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e}function button(text,fn,cls=''){const b=el('button',text,cls);b.onclick=async()=>{try{await fn()}catch(e){notice('Error: '+(e?.message||String(e)))}};return b}function row(...items){const e=el('div','','row');e.append(...items);return e}function field(parent,obj,key,label,{type='text',rows=0,change=()=>{},placeholder=''}={}){const l=el('label',label),i=el(rows?'textarea':'input');if(rows)i.rows=rows;else i.type=type;i.placeholder=placeholder;if(type==='checkbox'){i.checked=!!obj[key];l.prepend(i)}else{i.value=obj[key]??'';l.append(i)}i.oninput=()=>{obj[key]=type==='checkbox'?i.checked:i.value;change()};parent.append(l);return i}
// Durable JPEG thumbnails live alongside the original files. No Blob URLs,
 // no global serial queue, and no IndexedDB reads during navigation.
const previewCache=new WeakMap();
let thumbTimer=null;
const lazyObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){lazyObserver.unobserve(e.target);e.target._loadPhoto?.()}},{rootMargin:'350px'}):null;
function clear(){lazyObserver?.disconnect();if(preparedSend){preparedSend.form.remove();preparedSend=null}app.replaceChildren()}
function timeout(p,ms,message){return new Promise((ok,no)=>{const t=setTimeout(()=>no(Error(message)),ms);Promise.resolve(p).then(v=>{clearTimeout(t);ok(v)},e=>{clearTimeout(t);no(e)})})}
function fileReaderData(blob){return new Promise((ok,no)=>{const r=new FileReader();let done=false;const finish=(fn,v)=>{if(done)return;done=true;clearTimeout(t);fn(v)};const t=setTimeout(()=>{finish(no,Error('Tiempo de lectura agotado'));try{r.abort()}catch(_){}},10000);r.onload=()=>finish(ok,r.result);r.onerror=r.onabort=()=>finish(no,r.error||Error('No se pudo leer la foto'));try{r.readAsDataURL(blob)}catch(e){finish(no,e)}})}
async function bufferData(blob){const buf=await timeout(blob.arrayBuffer(),10000,'Tiempo de lectura de bytes agotado');const u=new Uint8Array(buf);let str='';for(let i=0;i<u.length;i+=16384)str+=String.fromCharCode(...u.subarray(i,i+16384));return 'data:'+(blob.type||'image/jpeg')+';base64,'+btoa(str)}
async function readPhoto(blob){
 if(!(blob instanceof Blob)||!blob.size)throw Error('Foto vacía o inválida');
 try{return await fileReaderData(blob)}catch(e){return bufferData(blob)}
}
// Different resolutions for fast navigation and for readable camera-monitor images.
const HD_MAX=2560,HD_QUALITY=.94,THUMB_MAX=640,THUMB_QUALITY=.78,EXPORT_PROFILE=2;
const validThumb=v=>typeof v==='string'&&v.startsWith('data:image/jpeg;base64,')&&v.length>50;
// JPEG SOF dimensions, without decoding the full image. Existing cached copies are readable too.
function jpegDimensions(data){
 if(!validThumb(data))return null;
 try{
  const b=atob(data.slice(data.indexOf(',')+1,data.indexOf(',')+1+131072));
  if(b.charCodeAt(0)!==255||b.charCodeAt(1)!==216)return null;
  let p=2;
  while(p+3<b.length){
   if(b.charCodeAt(p++)!==255)return null;
   while(b.charCodeAt(p)===255)p++;
   const m=b.charCodeAt(p++);if(m===217||m===218)return null;
   if(m===1||(m>=208&&m<=215))continue;
   const len=(b.charCodeAt(p)<<8)|b.charCodeAt(p+1);
   if(len<2||p+len>b.length)return null;
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(m)&&len>=7){
    const height=(b.charCodeAt(p+3)<<8)|b.charCodeAt(p+4),width=(b.charCodeAt(p+5)<<8)|b.charCodeAt(p+6);
    return width&&height?{width,height}:null;
   }p+=len;
  }
 }catch(_){}return null;
}
async function jpegVariants(data,specs){
 const image=new Image();
 try{
  await new Promise((ok,no)=>{const t=setTimeout(()=>no(Error('Tiempo de imagen agotado')),10000);image.onload=()=>{clearTimeout(t);ok()};image.onerror=()=>{clearTimeout(t);no(Error('Formato de imagen no legible'))};image.src=data});
  if(!image.naturalWidth||!image.naturalHeight)throw Error('Imagen sin dimensiones');
  return specs.map(({max,quality})=>{
   const c=document.createElement('canvas'),scale=Math.min(1,max/Math.max(image.naturalWidth,image.naturalHeight));
   const width=Math.max(1,Math.round(image.naturalWidth*scale)),height=Math.max(1,Math.round(image.naturalHeight*scale));c.width=width;c.height=height;
   try{const ctx=c.getContext('2d');if(!ctx)throw Error('Canvas no disponible');ctx.drawImage(image,0,0,width,height);const jpeg=c.toDataURL('image/jpeg',quality);if(!validThumb(jpeg))throw Error('JPEG vacío');return {data:jpeg,width,height,quality}}finally{c.width=c.height=1}
  });
 }finally{image.onload=image.onerror=null;image.removeAttribute('src')}
}
async function jpegVersions(data,sizes){return (await jpegVariants(data,sizes.map(max=>({max,quality:max<=THUMB_MAX?THUMB_QUALITY:HD_QUALITY})))).map(v=>v.data)}
async function preview(blob,size=THUMB_MAX){return (await jpegVersions(await readPhoto(blob),[size]))[0]}
async function highResPhoto(original){const [v]=await jpegVariants(await readPhoto(original),[{max:HD_MAX,quality:HD_QUALITY}]);return v}
function exportInfo(v){return {profile:EXPORT_PROFILE,width:v.width,height:v.height,quality:v.quality}}
async function prepareNewPhoto(file){
 const original=await copyOriginal(file);
 try{const [large,small]=await jpegVariants(await readPhoto(original),[{max:HD_MAX,quality:HD_QUALITY},{max:THUMB_MAX,quality:THUMB_QUALITY}]);return {original,exportJPEG:large.data,thumb:small.data,info:exportInfo(large)}}
 catch(e){return {original,exportJPEG:null,thumb:null,info:null,error:e?.message||String(e)}}
}
// GPS is read locally from original EXIF bytes, never from resized JPEGs.
// A missing GPS tag is not a location of (0,0).
function gpsFromImageBytes(bytes){
 const u=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
 const v=new DataView(u.buffer,u.byteOffset,u.byteLength),end=u.length;
 const ascii=(p,n)=>p>=0&&p+n<=end?String.fromCharCode(...u.subarray(p,p+n)):'';
 function tiff(start,limit){
  if(start<0||start+8>limit)return null;
  const endian=ascii(start,2);if(!['II','MM'].includes(endian))return null;
  const le=endian==='II',ok=(p,n)=>Number.isSafeInteger(p)&&p>=start&&p+n<=limit;
  const short=p=>{if(!ok(p,2))throw Error('EXIF truncado');return v.getUint16(p,le)};
  const long=p=>{if(!ok(p,4))throw Error('EXIF truncado');return v.getUint32(p,le)};
  if(short(start+2)!==42)return null;
  function entries(off){
   const pos=start+off,num=short(pos);
   if(num>4096||!ok(pos+2,num*12))throw Error('IFD inválido');
   const map=new Map();
   for(let i=0;i<num;i++){const p=pos+2+i*12;map.set(short(p),{type:short(p+2),count:long(p+4),p:p+8})}
   return map;
  }
  function values(entry,type,count){
   if(!entry||entry.type!==type||entry.count!==count)return null;
   const width={2:1,4:4,5:8}[type],n=width*count,p=n<=4?entry.p:start+long(entry.p);
   if(!ok(p,n))return null;
   if(type===2)return ascii(p,n).replace(/\0/g,'').toUpperCase();
   if(type===4)return long(p);
   return Array.from({length:count},(_,i)=>{const q=p+i*8,den=long(q+4);return den?long(q)/den:NaN});
  }
  try{
   const offset=values(entries(long(start+4)).get(0x8825),4,1);if(!offset)return null;
   const gps=entries(offset),lat=values(gps.get(2),5,3),lon=values(gps.get(4),5,3),ns=values(gps.get(1),2,2),ew=values(gps.get(3),2,2);
   if(!lat||!lon||!['N','S'].includes(ns)||!['E','W'].includes(ew))return null;
   const decimal=(a,max)=>a.every(Number.isFinite)&&a[0]<=max&&a[1]<60&&a[2]<60?a[0]+a[1]/60+a[2]/3600:NaN;
   const latitude=decimal(lat,90)*(ns==='S'?-1:1),longitude=decimal(lon,180)*(ew==='W'?-1:1);
   if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
   return {latitude,longitude};
  }catch(_){return null}
 }
 function exif(start,limit){return tiff(ascii(start,6)==='Exif\0\0'?start+6:start,limit)}
 try{
  if(end>=2&&u[0]===255&&u[1]===216){
   for(let p=2;p+4<=end;){if(u[p++]!==255)break;while(p<end&&u[p]===255)p++;const m=u[p++];if(m===217||m===218)break;if(m===1||(m>=208&&m<=215))continue;if(p+2>end)break;const len=v.getUint16(p);if(len<2||p+len>end)break;if(m===225&&ascii(p+2,6)==='Exif\0\0'){const gps=exif(p+2,p+len);if(gps)return gps}p+=len}
  }else if(ascii(0,2)==='II'||ascii(0,2)==='MM')return tiff(0,end);
  else if(end>=8&&u[0]===137&&ascii(1,3)==='PNG'){
   for(let p=8;p+12<=end;){const n=v.getUint32(p);if(p+12+n>end)break;if(ascii(p+4,4)==='eXIf')return exif(p+8,p+8+n);p+=12+n}
  }else if(ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'){
   for(let p=12;p+8<=end;){const n=v.getUint32(p+4,true);if(p+8+n>end)break;if(ascii(p,4)==='EXIF')return exif(p+8,p+8+n);p+=8+n+(n%2)}
  }else if(ascii(4,4)==='ftyp'){
   // HEIF/HEIC stores EXIF as an item in the ISO BMFF meta container.
   function* boxes(start,limit){for(let p=start;p+8<=limit;){let n=v.getUint32(p),h=8;const type=ascii(p+4,4);if(n===1){if(p+16>limit)break;n=v.getUint32(p+8)*4294967296+v.getUint32(p+12);h=16}else if(n===0)n=limit-p;if(!Number.isSafeInteger(n)||n<h||p+n>limit)break;yield {type,start:p+h,end:p+n};p+=n}}
   const meta=[...boxes(0,end)].find(b=>b.type==='meta');if(!meta||meta.start+4>meta.end)return null;
   const children=[...boxes(meta.start+4,meta.end)],iinf=children.find(b=>b.type==='iinf'),iloc=children.find(b=>b.type==='iloc'),idat=children.find(b=>b.type==='idat');
   if(!iinf||!iloc)return null;
   const infoStart=iinf.start+(u[iinf.start]===0?6:8);let id=null;
   for(const b of boxes(infoStart,iinf.end)){if(b.type!=='infe')continue;const p=b.start,version=u[p];if(version===2&&p+12<=b.end&&ascii(p+8,4)==='Exif'){id=v.getUint16(p+4);break}if(version===3&&p+14<=b.end&&ascii(p+10,4)==='Exif'){id=v.getUint32(p+4);break}}
   if(id===null)return null;
   let p=iloc.start;const version=u[p];if(version>2||p+6>iloc.end)return null;p+=4;
   const a=u[p++],b=u[p++],os=a>>4,ls=a&15,bs=b>>4,is=version>=1?b&15:0;
   function read(n){if(n>8||p+n>iloc.end)throw Error('iloc inválido');let x=0;for(let i=0;i<n;i++)x=x*256+u[p++];if(!Number.isSafeInteger(x))throw Error('iloc fuera de rango');return x}
   const count=read(version<2?2:4);if(count>65535)return null;
   for(let i=0;i<count;i++){
    const item=read(version<2?2:4),method=version>=1?read(2)&15:0,ref=read(2),base=read(bs),num=read(2);
    const chunks=[];let total=0;
    for(let j=0;j<num;j++){if(is)read(is);const offset=read(os),length=read(ls);if(item!==id)continue;if(ref||method>1||method===1&&!idat)return null;const from=(method===1?idat.start:0)+base+offset,limit=method===1?idat.end:end;if(!Number.isSafeInteger(from)||from<0||!length||from+length>limit||total+length>4*1024*1024)return null;chunks.push(u.subarray(from,from+length));total+=length}
    if(item===id&&total>=8){const exifBytes=new Uint8Array(total);let n=0;for(const chunk of chunks){exifBytes.set(chunk,n);n+=chunk.length}const offset=new DataView(exifBytes.buffer).getUint32(0)+4;if(offset+8>total)return null;return gpsFromImageBytes(exifBytes.subarray(offset))}
   }
  }
 }catch(_){}
 return null;
}
function gpsString(lat,lon){return Number(lat).toFixed(6)+', '+Number(lon).toFixed(6)}
async function firstPhotoGps(original){
 try{const gps=gpsFromImageBytes(await timeout(original.arrayBuffer(),10000,'No se pudo leer EXIF'));return gps?{status:'found',coords:gpsString(gps.latitude,gps.longitude)}:{status:'missing'}}
 catch(_){return {status:'unreadable'}}
}
// Scan each newly imported batch in selection order; only the first usable GPS wins.
const GPS_SCAN_VERSION=1;
const isPointPhoto=key=>['A','B','C','D','S'].includes(key);
function canAutoGps(p){return !p.coords&&p.gpsSource!=='manual'&&p.gpsSource!=='device'}
async function findPhotoGps(originals){
 let unreadable=false;
 for(const original of originals){
  const result=await firstPhotoGps(original);
  if(result.coords)return result;
  if(result.status==='unreadable')unreadable=true;
 }
 return {status:unreadable?'unreadable':'missing'};
}
function applyPhotoGps(p,result){
 if(!canAutoGps(p))return false;
 p.gpsScanVersion=GPS_SCAN_VERSION;
 p.gpsAutoStatus=result.status;
 if(result.coords){p.coords=result.coords;p.gpsSource='photo'}
 return true;
}
function gpsMessage(p){
 if(p.gpsSource==='photo'&&p.coords)return 'GPS automático · primera foto con coordenadas disponibles.';
 if(p.gpsSource==='device'&&p.coords)return 'GPS del dispositivo · obtenido manualmente.';
 if(p.gpsSource==='manual'||p.coords)return p.coords?'GPS ingresado manualmente.':'GPS borrado manualmente.';
 if(p.gpsAutoStatus==='missing')return 'Las fotos revisadas no tienen GPS. Se buscará en las próximas fotos, o podés tocar Obtener GPS.';
 if(p.gpsAutoStatus==='unreadable')return 'No se encontró GPS y alguna foto no se pudo leer. Se buscará en las próximas fotos, o podés tocar Obtener GPS.';
 return 'Se completará con la primera foto del punto que tenga coordenadas EXIF.';
}
// Recover older points without GPS once. Older versions did not record the order
// between cameras, so use the displayed group order only for these legacy points.
const legacyGpsJobs=new WeakMap();
function pointOriginals(p){
 return ['A','B','C','D','S'].flatMap(key=>Array.isArray(p.photos?.[key])?p.photos[key]:[]);
}
function ensureExistingPointGps(p){
 if(!canAutoGps(p)||p.gpsScanVersion===GPS_SCAN_VERSION)return Promise.resolve(false);
 if(legacyGpsJobs.has(p))return legacyGpsJobs.get(p);
 const originals=pointOriginals(p);if(!originals.length)return Promise.resolve(false);
 const job=(async()=>{
  const result=await findPhotoGps(originals);
  // Never modify an abandoned editor or apply a result to changed photographs.
  const current=pointOriginals(p);
  if(screen!=='edit'||working!==p||!canAutoGps(p)||current.length!==originals.length||current.some((v,i)=>v!==originals[i]))return false;
  return applyPhotoGps(p,result);
 })().finally(()=>legacyGpsJobs.delete(p));
 legacyGpsJobs.set(p,job);
 return job;
}
function recoverLegacyGps(p,ch,input,hint){
 if(!canAutoGps(p)||p.gpsScanVersion===GPS_SCAN_VERSION||!pointOriginals(p).length)return;
 hint.textContent='Buscando coordenadas en las fotos guardadas…';
 // Save any recovered data only while this is still the active editor.
 void ensureExistingPointGps(p).then(changed=>{
  if(!changed||screen!=='edit'||working!==p)return;
  const field=input.isConnected?input:document.getElementById('pointGps');
  const status=hint.isConnected?hint:document.getElementById('pointGpsStatus');
  if(field)field.value=p.coords||'';
  if(status)status.textContent=gpsMessage(p);
  ch();
 }).catch(e=>notice('No se pudo recuperar GPS: '+(e?.message||e)));
}
async function scanNewPointPhotos(p,originals){
 if(!canAutoGps(p)||!originals.length)return;
 notice('Buscando GPS en las fotos nuevas…');
 applyPhotoGps(p,await findPhotoGps(originals));
}

function scheduleThumbSave(){clearTimeout(thumbTimer);thumbTimer=setTimeout(()=>{thumbTimer=null;if(db)persist()},650)}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&thumbTimer){clearTimeout(thumbTimer);thumbTimer=null;if(db)persist()}});
function thumbArray(owner,key){owner.photoThumbs??={};return owner.photoThumbs[key]??(owner.photoThumbs[key]=[])}
function exportArray(owner,key){owner.photoExports??={};return owner.photoExports[key]??(owner.photoExports[key]=[])}
function exportInfoArray(owner,key){owner.photoExportInfo??={};return owner.photoExportInfo[key]??(owner.photoExportInfo[key]=[])}
function rememberThumb(owner,key,blob,index,src){const arr=owner.photos?.[key]||[];const i=arr[index]===blob?index:arr.indexOf(blob);if(i<0)return;const thumbs=thumbArray(owner,key);if(thumbs[i]!==src){thumbs[i]=src;scheduleThumbSave()}}
async function copyOriginal(file){
 if(!(file instanceof Blob)||!file.size)throw Error('Archivo de foto vacío');
 let bytes;try{bytes=await timeout(file.arrayBuffer(),10000,'Tiempo de copia agotado')}catch(e){const data=await fileReaderData(file);const b64=data.slice(data.indexOf(',')+1);bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0))}
 return new Blob([bytes],{type:file.type||'image/jpeg'});
}
function thumbFor(blob,force=false){
 if(!(blob instanceof Blob))return Promise.reject(Error('Original no disponible'));
 if(force)previewCache.delete(blob);
 if(previewCache.has(blob))return previewCache.get(blob);
 const job=preview(blob,640);previewCache.set(blob,job);
 job.catch(()=>{if(previewCache.get(blob)===job)previewCache.delete(blob)});return job;
}
function img(owner,key,index){
 const blob=owner.photos?.[key]?.[index],i=el('img'),wrap=el('div','','photo-preview');
 const status=el('small','Cargando foto…','photo-status'),retry=button('Reintentar foto',()=>load(true),'secondary photo-retry');retry.hidden=true;wrap.append(i,status,retry);i.alt='Fotografía';i.hidden=true;
 let attempt=0;
 const fail=(n)=>{if(n!==attempt)return;i.hidden=true;status.textContent='No se pudo mostrar. Original conservado.';status.hidden=false;retry.hidden=false};
 const show=(src,n)=>{if(n!==attempt)return; i.onload=()=>{if(n!==attempt)return;i.hidden=false;status.hidden=true;retry.hidden=true};i.onerror=()=>fail(n);i.src=src;if(i.complete&&i.naturalWidth>0)i.onload()};
 async function load(force=false){const n=++attempt;retry.hidden=true;status.hidden=false;status.textContent='Cargando foto…';try{
  const saved=owner.photoThumbs?.[key]?.[index],exportJPEG=owner.photoExports?.[key]?.[index];
  if(!force&&validThumb(saved)){show(saved,n);return}
  if(!force&&validThumb(exportJPEG)){const [small]=await jpegVersions(exportJPEG,[640]);rememberThumb(owner,key,blob,index,small);show(small,n);return}
  const src=await timeout(thumbFor(blob,force),24000,'Tiempo de miniatura agotado');
  rememberThumb(owner,key,blob,index,src);show(src,n);
 }catch(e){const usable=[owner.photoThumbs?.[key]?.[index],owner.photoExports?.[key]?.[index]].find(validThumb);if(usable)show(usable,n);else fail(n)}}
 if(validThumb(owner.photoThumbs?.[key]?.[index]))void load();else if(lazyObserver){wrap._loadPhoto=()=>void load();lazyObserver.observe(wrap)}else queueMicrotask(()=>void load());return wrap
}
async function recoverPhotos(){render();notice('Miniaturas recargadas. Si una foto falla, tocá Reintentar foto. Los originales no se modifican.')}
function go(s){screen=s;const next=s==='edit'?{rid}:null;if((state.resume?.rid||null)!==(next?.rid||null)){state.resume=next;persist()}render();scrollTo(0,0)}let draftRevision=0;function saveDraft(){state.draft={rid,point:working};state.resume={rid};const rev=++draftRevision;notice('Borrador guardándose…');const job=persist();job.then(()=>{if(rev===draftRevision)notice('Borrador guardado localmente')},()=>{});return job} function saveReportDraft(){state.reportDraft=reportDraft;return persist()}
function photoQualityLabel(owner,key,i){
 const stored=owner.photoExports?.[key]?.[i],info=owner.photoExportInfo?.[key]?.[i],thumb=owner.photoThumbs?.[key]?.[i];
 if(validThumb(stored)){
  const d=info?.width&&info?.height?info:jpegDimensions(stored);
  const resolution=d?d.width+' × '+d.height+' px':'';
  if(info?.profile===EXPORT_PROFILE)return resolution?(Math.max(d.width,d.height)<1280?'Resolución baja: ':'Slides: ')+resolution:'Copia para Slides';
  return 'Copia anterior'+(resolution?' · '+resolution:'')+' · se revisará al publicar';
 }
 return validThumb(thumb)?'Sin copia HD · se intentará leer el original':'Calidad pendiente de comprobar';
}
function photos(parent,owner,key,max,changed,main=false){
 const groups=owner.photos??(owner.photos={}),thumbs=thumbArray(owner,key),exports=exportArray(owner,key),infos=exportInfoArray(owner,key);
 const box=el('fieldset'),legend=el('legend',key==='S'?'Fotos de scouting · 1 grande + 2 pequeñas':key==='cover'?'Fotos de portada':key==='call'?'Captura de llamado':'Cámara '+key+' · '+max+' fotos');box.append(legend);
 const arr=groups[key]??(groups[key]=[]),grid=el('div','','photos');
 function align(){for(const x of [thumbs,exports,infos])while(x.length<arr.length)x.push(null)}
 arr.forEach((blob,i)=>{
  const cell=el('div','',main&&i===0?'primary':'');const replace=el('input');replace.type='file';replace.accept='image/*';replace.hidden=true;
  replace.onchange=async()=>{const file=replace.files?.[0];if(!file)return;
   try{await withOutputLock(async()=>{
    notice('Preparando reemplazo en alta calidad…');
    const next=await prepareNewPhoto(file);if(next.error||!validThumb(next.exportJPEG))throw Error('No se pudo preparar una copia de calidad. Se conserva la foto anterior.');
    if(arr[i]!==blob)throw Error('La foto cambió; volvé a seleccionar el reemplazo.');
    if(isPointPhoto(key))await ensureExistingPointGps(owner);
    align();const old=[arr[i],thumbs[i],exports[i],infos[i]];
    const gpsBefore={};for(const k of ['coords','gpsSource','gpsScanVersion','gpsAutoStatus'])gpsBefore[k]=owner[k];
    if(isPointPhoto(key))await scanNewPointPhotos(owner,[next.original]);
    arr[i]=next.original;thumbs[i]=next.thumb;exports[i]=next.exportJPEG;infos[i]=next.info;
    try{await changed()}catch(e){[arr[i],thumbs[i],exports[i],infos[i]]=old;for(const [k,v] of Object.entries(gpsBefore)){if(v===undefined)delete owner[k];else owner[k]=v}throw e}
    render();notice('Foto reemplazada en la misma posición. Copia para Slides: '+next.info.width+' × '+next.info.height+' px.');
   })}catch(e){notice('No se reemplazó la foto: '+(e?.message||e))}finally{replace.value=''}
  };
  cell.append(img(owner,key,i),el('small',i===0&&main?'Principal':'Foto '+(i+1)),el('small',photoQualityLabel(owner,key,i),'quality-label'),replace,button('Reemplazar foto',()=>replace.click(),'secondary'),button('Quitar',()=>{arr.splice(i,1);thumbs.splice(i,1);exports.splice(i,1);infos.splice(i,1);changed();render()},'secondary'));
  grid.append(cell)
 });box.append(grid);
 const input=el('input');input.type='file';input.accept='image/*';input.multiple=max>1;input.disabled=arr.length>=max;
 input.onchange=async()=>{const files=[...input.files];if(!files.length)return;if(arr.length+files.length>max){notice('Máximo '+max+' fotos.');input.value='';return}
  try{await withOutputLock(async()=>{
   const prepared=[];for(let n=0;n<files.length;n++){notice('Preparando foto '+(n+1)+' de '+files.length+'…');prepared.push(await prepareNewPhoto(files[n]))}
   // Chronological across uploads: if earlier pictures had no GPS, try every new original.
   if(isPointPhoto(key)){
    await ensureExistingPointGps(owner);
    await scanNewPointPhotos(owner,prepared.map(x=>x.original));
   }
   align();arr.push(...prepared.map(x=>x.original));thumbs.push(...prepared.map(x=>x.thumb));exports.push(...prepared.map(x=>x.exportJPEG));infos.push(...prepared.map(x=>x.info));
   await changed();render();if(prepared.some(x=>x.error))notice('Fotos guardadas. Alguna no pudo preparar su copia de exportación; revisá sus miniaturas.')
  })}catch(e){notice('Error al guardar fotos: '+(e?.message||e)+'. Revisá el punto antes de continuar.')}finally{input.value=''}
 };box.append(input);parent.append(box)
}
// Catalog stays on this device and is included in backups, not in GitHub.
const sceneKey=v=>String(v||'').trim().toUpperCase().replace(/^ESCENAS?\s*/,'').replace(/\s+/g,'').replace(/\.$/,'');
function sceneMatches(value,mode){
 const raw=String(value||'').trim().replace(/^escenas?\s*/i,'');
 if(!raw)return [];
 const items=mode==='vfx'?[raw.split(/[,;]|\s+plano\s+/i)[0]]:raw.split(/[,;/+\n]|\s+y\s+/i);
 return items.map(sceneKey).filter(Boolean).map(key=>({key,text:state.sceneCatalog?.scenes?.[key]||'',location:state.sceneCatalog?.locations?.[key]||'',locationSource:state.sceneCatalog?.locationSources?.[key]||'script'}));
}
function sceneSlide(value,mode){
 const raw=String(value||'').trim().replace(/^escenas?\s*/i,'');
 if(!raw)return '';
 const matches=sceneMatches(value,mode);
 let header;
 if(mode==='vfx'){const parts=raw.split(/[,;]|\s+plano\s+/i);const id=parts.shift().trim().replace(/\.$/,''),plan=parts.join(',').trim().replace(/^plano\s*/i,'');header='Escena '+id+(plan?', plano '+plan:'')+'.'}
 else header=(matches.length>1?'Escenas ':'Escena ')+raw.replace(/\.$/,'')+'.';
 const descriptions=matches.filter(m=>m.text).map(m=>matches.length>1?m.key+': '+m.text:m.text);
 return [header,...descriptions].join('\n\n');
}
function catalogPanel(){
 const box=el('fieldset');box.append(el('legend','Catálogo de escenas · offline'),el('p',state.sceneCatalog?state.sceneCatalog.project+' · '+Object.keys(state.sceneCatalog.scenes).length+' escenas · '+Object.keys(state.sceneCatalog.locations||{}).length+' locaciones':'Todavía no hay un catálogo cargado.','muted'));
 const input=el('input');input.type='file';input.accept='.json,application/json';input.onchange=async()=>{try{const f=input.files[0];if(!f)return;const data=JSON.parse(await f.text());if(data.format!=='set-reporter-scenes-v1'||!data.scenes||typeof data.scenes!=='object'||Array.isArray(data.scenes))throw Error('Archivo de escenas no reconocido');const entries=Object.entries(data.scenes);if(!entries.length||entries.length>10000||entries.some(([k,v])=>!/^\d{3,4}[A-Z0-9]*$/.test(k)||typeof v!=='string'||!v.trim()||v.length>600))throw Error('El catálogo contiene entradas inválidas');if(state.sceneCatalog&&!confirm('¿Reemplazar el catálogo local? Los reportes se conservan.'))return;const locations=data.locations??{};if(typeof locations!=='object'||Array.isArray(locations)||Object.entries(locations).some(([k,v])=>!Object.hasOwn(data.scenes,k)||typeof v!=='string'||!v.trim()||v.length>600))throw Error('El catálogo contiene locaciones inválidas');const locationSources=Object.fromEntries(Object.keys(locations).filter(k=>data.locationSources?.[k]==='plan').map(k=>[k,'plan']));state.sceneCatalog={format:data.format,project:String(data.project||'Escenas'),scenes:Object.fromEntries(entries),sources:data.sources||[],locations:Object.fromEntries(Object.entries(locations)),locationSources,catalogVersion:data.catalogVersion||1};await persist();render();notice('Catálogo guardado. Disponible sin internet.')}catch(e){notice('No se pudo importar catálogo: '+e.message)}};
 box.append(el('label','Importar catálogo de escenas (.json)'),input);return box
}
// Keep manual edits when reopening a point or changing only the shot number.
function locationForScene(value,mode){
 const items=sceneMatches(value,mode),known=items.filter(m=>m.location);
 return {key:items.map(m=>m.key).join('|'),value:[...new Set(known.map(m=>m.location))].join(' / '),fromPlan:known.some(m=>m.locationSource==='plan'),missing:items.length-known.length};
}
function fillSceneLocation(p,mode,{initial=false,force=false}={}){
 const d=locationForScene(p.scene,mode),before=[p.location,p.locationMode,p.locationScene];
 // Existing reports may already have a manually chosen scouting location.
 if(initial&&p.location&&p.locationMode!=='auto'&&!force){
  if(!p.locationMode)p.locationMode='manual';
  if(p.locationScene===undefined)p.locationScene=d.key;
 }else if(force&&d.value){
  p.location=d.value;p.locationMode='auto';p.locationScene=d.key;
 }else if(p.locationMode==='manual'&&(p.locationScene===d.key||!d.value)){
  // Same scene, or no valid replacement: never lose a manual correction.
 }else if(d.value){
  p.location=d.value;p.locationMode='auto';p.locationScene=d.key;
 }else if(!initial&&p.locationMode==='auto'){
  p.location='';p.locationScene=d.key;
 }
 return before.some((v,i)=>v!==[p.location,p.locationMode,p.locationScene][i]);
}
function sceneField(parent,p,mode,ch){
 const i=field(parent,p,'scene',mode==='scout'?'Escena / escenas':'Escena / plano',{change:()=>{update();ch()},placeholder:mode==='scout'?'106':'106, 2'});
 const desc=el('div','','scene-description');desc.setAttribute('aria-live','polite');parent.append(desc);
 const loc=field(parent,p,'location','Locación',{placeholder:'Se completa a partir de la escena',change:()=>{p.locationMode='manual';p.locationScene=locationForScene(p.scene,mode).key;locationHint();ch()}});
 const hint=el('small','','muted');hint.setAttribute('aria-live','polite');parent.append(hint);
 const useScript=button('Restaurar locación de la escena',()=>{if(fillSceneLocation(p,mode,{force:true})){loc.value=p.location||'';ch()}locationHint()},'secondary');useScript.hidden=true;parent.append(useScript);
 function locationHint(){
  const d=locationForScene(p.scene,mode);
  useScript.hidden=!(p.locationMode==='manual'&&d.value&&p.location!==d.value);
  if(!d.key)hint.textContent='';
  else if(!state.sceneCatalog?.locations||!Object.keys(state.sceneCatalog.locations).length)hint.textContent='Importá el catálogo actualizado desde Inicio para autocompletar.';
  else if(!d.value)hint.textContent='Sin encabezado de locación en el catálogo. Podés escribirlo a mano.';
  else if(p.locationMode==='manual')hint.textContent='Locación editada manualmente.';
  else if(d.fromPlan)hint.textContent='Incluye locación del plan de rodaje (subdivisión sin encabezado propio en el guion).';
  else if(d.missing)hint.textContent='Algunas escenas no tienen encabezado en el catálogo.';
  else hint.textContent='';
  hint.hidden=!hint.textContent;
 }
 function update(initial=false){
  desc.replaceChildren();const items=sceneMatches(i.value,mode);
  if(items.length){
   if(!state.sceneCatalog)desc.append(el('small','Importá el catálogo de escenas desde Inicio.'));
   else for(const {key,text} of items)desc.append(el('p',text?(items.length>1?key+' · ':'')+text:'Escena '+key+' no encontrada en el catálogo.',text?'':'muted'));
  }
  const changed=fillSceneLocation(p,mode,{initial});
  loc.value=p.location||'';locationHint();return changed;
 }
 if(update(true))ch();
}

// Delete only the selected local report, including its own drafts; never call the backend.
async function deleteLocalReport(id){
 const r=state.reports.find(x=>x.id===id);if(!r)return;
 const hasDraft=state.draft?.rid===id||state.reportDraft?.id===id;
 const title=r.title||'Sin título';
 if(!confirm('¿Eliminar el reporte «'+title+'» ('+(r.date||'sin fecha')+') de este dispositivo?\n\nSe borrarán sus '+r.points.length+' puntos y sus fotos locales.'+(hasDraft?' También se borrarán sus borradores pendientes.':'')+'\n\nNo se borrará ninguna presentación publicada en Google Slides ni sus fotos de Drive. Esta acción no se puede deshacer desde la app; exportá un respaldo antes si lo necesitás.'))return;
 return withOutputLock(async()=>{
  const before={reports:state.reports,draft:state.draft,reportDraft:state.reportDraft,resume:state.resume};
  state.reports=state.reports.filter(x=>x.id!==id);
  if(state.draft?.rid===id)state.draft=null;
  if(state.reportDraft?.id===id)state.reportDraft=null;
  if(state.resume?.rid===id)state.resume=null;
  try{await persist()}catch(e){Object.assign(state,before);throw Error('No se eliminó el reporte: '+(e?.message||e))}
  if(rid===id){rid=null;working=null}
  if(reportDraft?.id===id)reportDraft=null;
  render();notice('Reporte eliminado de este dispositivo. Google Slides y Drive no se modificaron.');
 });
}
function home(){app.append(el('h2','Reportes locales'),row(button('+ VFX',()=>newReport('vfx')),button('+ Scouting',()=>newReport('scout'))));if(state.reportDraft)app.append(button('Continuar portada pendiente',()=>{reportDraft=state.reportDraft;go('report')}));if(state.draft)app.append(button('Continuar punto pendiente',()=>{rid=state.draft.rid;working=state.draft.point;go('edit')}));for(const r of state.reports){const a=el('article');a.append(el('small',r.mode==='vfx'?'VFX · Jornada '+r.day:'SCOUTING'),el('h2',r.title||'Sin título'),el('p',`${r.date} · ${r.points.length} puntos`),button('Abrir reporte',()=>{rid=r.id;go('list')}),button('Eliminar reporte',()=>deleteLocalReport(r.id),'danger'));app.append(a)}app.append(catalogPanel(),syncSettings());app.append(button('Exportar respaldo completo',exportAll,'secondary'));const input=el('input');input.type='file';input.accept='.json,application/json';input.onchange=async()=>{try{const raw=JSON.parse(await input.files[0].text());const imported=await decode(raw);if(!Array.isArray(imported.reports))throw Error('Formato no reconocido');if(!confirm('Importar como copias nuevas, sin borrar lo existente?'))return;if(!state.sceneCatalog&&imported.sceneCatalog?.format==='set-reporter-scenes-v1')state.sceneCatalog=imported.sceneCatalog;for(const r of imported.reports){r.id=uid();r.points.forEach(p=>p.id=uid());state.reports.push(r)}await persist();render()}catch(e){notice('Importación fallida: '+e.message)}};app.append(el('label','Importar respaldo'),input,el('p','Datos locales. Sincronizá desde el listado de puntos. Exportá respaldos regularmente.','muted'))}
function defaultReportTitle(mode){return mode==='vfx'?'LC_VFX_Rep_Rodaje_###_Locaciones':'LC_VFX_Rep_ScoutTec###_Locaciones'}
function newReport(mode){if(state.reportDraft&&!confirm('Reemplazar portada pendiente?'))return;reportDraft={id:uid(),mode,title:defaultReportTitle(mode),day:'',date:today(),supervisor:'Pablo E. Herrera',locations:'',general:'',drive:'',continuity:'',cameraReport:'',photos:{},points:[]};saveReportDraft();go('report')}
function reportForm(){const r=reportDraft;app.append(button('← Inicio',()=>go('home'),'secondary'),el('h2',r.mode==='vfx'?'Reporte VFX':'Reporte de scouting'));const ch=saveReportDraft;field(app,r,'title','Título',{change:ch});if(r.mode==='vfx')field(app,r,'day','Jornada',{change:ch});field(app,r,'date','Fecha',{type:'date',change:ch});field(app,r,'supervisor','Supervisor',{change:ch});if(r.mode==='scout')field(app,r,'locations','Locaciones (una por línea)',{rows:4,change:ch});field(app,r,'general','Notas generales',{rows:6,change:ch});if(r.mode==='vfx'){for(const [k,l] of [['drive','Link Drive'],['continuity','Reporte continuidad'],['cameraReport','Reporte cámara']])field(app,r,k,l,{change:ch});photos(app,r,'call',1,ch);photos(app,r,'cover',5,ch,true)}app.append(button('Guardar reporte',async()=>{if(!r.title.trim()||!r.date)return notice('Completá título y fecha.');const idx=state.reports.findIndex(x=>x.id===r.id);if(idx<0)state.reports.push(r);else state.reports[idx]=r;rid=r.id;state.reportDraft=null;await persist();go('list')}))}
function list(){const r=report();app.append(button('← Reportes',()=>go('home'),'secondary'),el('h2',r.title),el('p',`${r.date} · ${r.points.length} puntos · guardado local`),row(button('Editar portada',()=>{reportDraft=clone(r);saveReportDraft();go('report')},'secondary'),button('+ Nuevo punto',()=>startPoint())));app.append(button('Publicar en Google Slides',()=>publish(r)),syncSettings(),button('Recuperar fotografías',recoverPhotos,'secondary'));if(state.draft?.rid===rid)app.append(button('Continuar borrador',()=>{working=state.draft.point;go('edit')}));r.points.forEach((p,i)=>{const a=el('article'),head=el('div','','row'),firstKey=Object.keys(p.photos||{}).find(k=>p.photos[k]?.length);if(firstKey){const t=el('div','','thumb');t.append(img(p,firstKey,0));head.append(t)}const info=el('div');info.append(el('strong',`${i+1}. ${p.point}`),el('p',`${p.scene||''} · Local`,'muted'));head.append(info);a.append(head,row(button('Editar',()=>startPoint(p)),button('Duplicar',()=>{const copy=clone(p);copy.id=uid();copy.point+=' (copia)';startPoint(copy)},'secondary')),row(button('↑',async()=>{if(i>0){[r.points[i-1],r.points[i]]=[r.points[i],r.points[i-1]];await persist();render()}},'secondary'),button('↓',async()=>{if(i<r.points.length-1){[r.points[i+1],r.points[i]]=[r.points[i],r.points[i+1]];await persist();render()}},'secondary'),button('Eliminar',async()=>{if(confirm('Eliminar este punto?')){r.points.splice(i,1);await persist();render()}},'danger')));app.append(a)})}
function startPoint(p){if(state.draft&&!confirm('Reemplazar el borrador pendiente?'))return;working=p?clone(p):{id:uid(),point:'',location:'',scene:'',count:report().points.at(-1)?.count||'1',lens:'',serial:'',movement:'',height:'',type:'',notes:'',hdri:false,ball:false,witness:false,offset:'',wcam:'',coords:'',time:new Date().toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'}),photos:{}};saveDraft();go('edit')}
function edit(){const p=working,r=report(),ch=saveDraft;p.camera??='ARRI Alexa 35 RAW 4.6K 27.99 × 19.22 mm';app.append(button('← Puntos (conservar borrador)',()=>go('list'),'secondary'),el('h2','Editar punto'),button('Recuperar fotografías',recoverPhotos,'secondary'));field(app,p,'point','Nombre del punto',{change:ch});sceneField(app,p,r.mode,ch);if(r.mode==='vfx'){const l=el('label','Cantidad de cámaras'),s=el('select');for(let i=1;i<=4;i++){const o=el('option',String(i));o.value=i;s.append(o)}s.value=p.count;s.onchange=()=>{if(Object.entries(p.photos).some(([k,v])=>v.length>(caps[s.value]['ABCD'.indexOf(k)]||0))){s.value=p.count;return notice('Quitá fotos antes de cambiar cantidad de cámaras.')}p.count=s.value;ch();render()};l.append(s);app.append(l);caps[p.count].forEach((n,i)=>photos(app,p,'ABCD'[i],n,ch,p.count==='1'));for(const [k,l] of [['camera','Cámara'],['lens','Lente / Objetivo'],['serial','N° serie del lente'],['movement','Movimiento de cámara'],['height','Altura'],['time','Hora de captura']])field(app,p,k,l,{change:ch});for(const [k,l] of [['hdri','HDRI'],['ball','Bola'],['witness','Witness cam'],['photogrammetry','Fotogrametría'],['lidar','Scan 3D / LiDAR de iPhone'],['measurements','Medidas']])field(app,p,k,l,{type:'checkbox',change:()=>{ch();if(k==='witness')render()}});if(p.witness){field(app,p,'offset','Offset X Y Z (cm)',{change:ch,placeholder:'x3 y4 z13'});field(app,p,'wcam','Modelo Witness',{change:ch})}}else photos(app,p,'S',3,ch,true);field(app,p,'type','Tipo VFX',{change:ch});field(app,p,'notes',r.mode==='scout'?'VFX NOTES':'Notas',{rows:6,change:ch});const gpsHint=el('small',gpsMessage(p),'muted');gpsHint.id='pointGpsStatus';const gpsInput=field(app,p,'coords','GPS (latitud, longitud)',{change:()=>{p.gpsSource='manual';gpsHint.textContent=gpsMessage(p);ch()},placeholder:'Ej. -32.946820, -60.639320'});gpsInput.id='pointGps';app.append(gpsHint,button('Obtener GPS',()=>{if(!navigator.geolocation)return notice('GPS no disponible.');navigator.geolocation.getCurrentPosition(pos=>{if(screen!=='edit'||working!==p)return;p.coords=gpsString(pos.coords.latitude,pos.coords.longitude);p.gpsSource='device';ch();render()},e=>notice(e.message),{enableHighAccuracy:true,timeout:20000})},'secondary'));recoverLegacyGps(p,ch,gpsInput,gpsHint);const save=async action=>{if(!p.point.trim())return notice('Ingresá el nombre del punto.');if(canAutoGps(p)&&legacyGpsJobs.has(p)){notice('Terminando de buscar GPS…');await legacyGpsJobs.get(p);if(screen!=='edit'||working!==p)return;}const i=r.points.findIndex(x=>x.id===p.id);if(i<0)r.points.push(clone(p));else r.points[i]=clone(p);if(action==='stay'){state.draft={rid,point:p};state.resume={rid};await persist();notice('Punto guardado. Podés seguir editando.');return}state.draft=null;state.resume=null;await persist();if(action==='new')startPoint();else go('list')};app.append(button('Guardar y seguir editando',()=>save('stay')),button('Guardar y volver al listado',()=>save('list'),'secondary'),button('Guardar y crear nuevo punto',()=>save('new'),'secondary'),button('Descartar borrador',async()=>{if(confirm('Descartar cambios sin guardar?')){state.draft=null;state.resume=null;await persist();go('list')}},'danger'))}
function render(){clear();({home,list,report:reportForm,edit}[screen])()}
// Stable JPEG copies are authoritative for Slides, while backup prefers original bytes.
function photoLabel(owner,group,index,context){
 const groupName=group==='S'?'Scouting':group==='cover'?'Portada':group==='call'?'Llamado':'Cámara '+group;
 return (owner.point||owner.title||context||'Reporte')+' · '+groupName+' · foto '+(index+1);
}
function photoCount(node){
 if(!node||typeof node!=='object'||node instanceof Blob)return 0;
 if(Array.isArray(node))return node.reduce((n,v)=>n+photoCount(v),0);
 let n=0;for(const [key,v] of Object.entries(node)){
  if(key==='photoThumbs'||key==='photoExports'||key==='photoExportInfo')continue;
  if(key==='photos'&&v&&typeof v==='object'){for(const arr of Object.values(v))if(Array.isArray(arr))n+=arr.length}
  else n+=photoCount(v);
 }return n
}
async function photoForOutput(owner,key,index,backup=false){
 const original=owner.photos[key][index],stored=owner.photoExports?.[key]?.[index],thumbnail=owner.photoThumbs?.[key]?.[index],info=owner.photoExportInfo?.[key]?.[index];
 const storedDims=info?.width&&info?.height?{width:info.width,height:info.height}:jpegDimensions(stored);
 // The old v0.5.0 copy (1600 px) should NOT prevent upgrading a still-readable original.
 if(!backup&&validThumb(stored)&&info?.profile===EXPORT_PROFILE)return {data:stored,source:'stored',dimensions:storedDims};
 let reason='';
 try{
  if(backup){
   const data=await readPhoto(original);if(typeof data!=='string'||!/^data:[^,]*;base64,/.test(data)||data.length<45)throw Error('Datos de foto inválidos');
   return {data,source:'original'};
  }
  const v=await highResPhoto(original);
  // Don't degrade an existing better copy if an imported backup contains only a reduced original.
  if(validThumb(stored)&&storedDims&&Math.max(storedDims.width,storedDims.height)>Math.max(v.width,v.height))return {data:stored,source:'export-recovery',dimensions:storedDims};
  if(owner.photos[key][index]===original){exportArray(owner,key)[index]=v.data;exportInfoArray(owner,key)[index]=exportInfo(v);scheduleThumbSave()}
  return {data:v.data,source:'original',dimensions:{width:v.width,height:v.height}};
 }catch(e){reason=e?.message||String(e)}
 if(validThumb(stored))return {data:stored,source:'export-recovery',dimensions:storedDims};
 if(validThumb(thumbnail))return {data:thumbnail,source:'thumbnail',dimensions:jpegDimensions(thumbnail)};
 const pending=original instanceof Blob?previewCache.get(original):null;
 if(pending){try{const data=await timeout(pending,24000,'Tiempo de miniatura agotado');if(validThumb(data))return {data,source:'thumbnail',dimensions:jpegDimensions(data)}}catch(_){}}
 return {data:null,reason};
}
async function preparePackage(root,{backup=false,progress=()=>{}}={}){
 const stats={total:photoCount(root),processed:0,recovered:[],lowResolution:[],missing:[]};
 async function walk(node,context=''){
  if(node instanceof Blob)return {$blob:await readPhoto(node)};
  if(Array.isArray(node)){const arr=[];for(const v of node)arr.push(await walk(v,context));return arr}
  if(!node||typeof node!=='object')return node;
  const out={},label=node.point||node.title||context;
  for(const [k,v] of Object.entries(node)){
   if(!backup&&(k==='photoThumbs'||k==='photoExports'||k==='photoExportInfo'))continue;
   if(k==='photos'&&v&&typeof v==='object'&&!Array.isArray(v)){
    out[k]={};
    for(const [group,arr] of Object.entries(v)){
     if(!Array.isArray(arr))throw Error('Grupo de fotos inválido: '+label+' / '+group);
     const photos=[];for(let i=0;i<arr.length;i++){
      const name=photoLabel(node,group,i,context);progress(stats.processed+1,stats.total,name);
      const result=await photoForOutput(node,group,i,backup);stats.processed++;
      if(!result.data){stats.missing.push({name,reason:result.reason});photos.push(null);continue}
      if(result.source==='thumbnail'||result.source==='export-recovery')stats.recovered.push({name,source:result.source,dimensions:result.dimensions});
      else if(!backup&&result.dimensions&&Math.max(result.dimensions.width,result.dimensions.height)<1280)stats.lowResolution.push({name,source:'low-resolution',dimensions:result.dimensions});
      photos.push({$blob:result.data});
     }out[k][group]=photos;
    }
   }else out[k]=await walk(v,label);
  }return out;
 }
 return {data:await walk(root),stats};
}
function displayPhotoList(items){return items.slice(0,12).map(x=>'• '+x.name+(x.dimensions?' · '+x.dimensions.width+' × '+x.dimensions.height+' px':'')+(x.source==='thumbnail'?' (miniatura)':x.source==='export-recovery'?' (copia anterior)':x.source==='low-resolution'?' (resolución baja)':'')).join('\n')+(items.length>12?'\n… y '+(items.length-12)+' más':'')}
function ensureRecoverable(stats,backup=false){
 if(stats.missing.length)throw Error('No se pudo recuperar '+stats.missing.length+' foto(s), ni desde sus copias. '+(backup?'No se generó el respaldo.':'No se publicó el reporte.')+'\n'+displayPhotoList(stats.missing)+'\nUsá Reemplazar foto en esos puntos si tenés los originales.');
 const review=[...stats.recovered,...(stats.lowResolution||[])];
 if(review.length&&!confirm((backup?'Safari no pudo leer todos los originales. El respaldo conservará las copias recuperables.':'Revisá estas fotos antes de publicar: podrían no tener toda la definición del original.')+'\n\n'+displayPhotoList(review)+'\n\n'+(backup?'¿Continuar sin modificar los originales guardados?':'Podés cancelar y usar Reemplazar foto en los puntos indicados. ¿Publicar igualmente?')))return false;
 return true;
}
// Large reports can be reduced without reducing the number of pixels or touching stored images.
function outgoingPhotos(data){
 const owners=[data,...(data.points||[])],out=[];
 for(const owner of owners)for(const arr of Object.values(owner.photos||{}))for(const pic of arr||[])if(validThumb(pic?.$blob))out.push(pic);
 return out
}
async function fitUpload(data,maxBytes=24000000,ask=confirm,progress=notice){
 let payload=JSON.stringify(data);if(payload.length<=maxBytes)return {payload,compressed:false};
 if(!ask('El reporte pesa '+(payload.length/1000000).toFixed(1)+' MB y supera el límite de 24 MB. ¿Reducir un poco la calidad JPEG solo para este envío, manteniendo la resolución en píxeles? Las copias guardadas no se modificarán.'))return null;
 const pics=outgoingPhotos(data).map(pic=>({pic,original:pic.$blob})).sort((a,b)=>b.original.length-a.original.length);
 let length=payload.length;
 for(const quality of [.88,.82]){
  for(let i=0;i<pics.length&&length>maxBytes;i++){
   const {pic,original}=pics[i],d=jpegDimensions(original);
   // Don't compress low-resolution placeholders/miniatures a second time.
   if((d&&Math.max(d.width,d.height)<1280)||original.length<100000)continue;
   progress('Reduciendo peso sin achicar fotos · '+(i+1)+'/'+pics.length+'…');
   const [v]=await jpegVariants(original,[{max:Infinity,quality}]);
   if(v.data.length<pic.$blob.length){length+=v.data.length-pic.$blob.length;pic.$blob=v.data}
  }
  if(length<=maxBytes)break;
 }
 payload=JSON.stringify(data);
 if(payload.length>maxBytes)throw Error('El reporte sigue superando 24 MB. No se redujo su resolución ni se publicó. Dividí el reporte en dos o reducí la cantidad de fotos.');
 return {payload,compressed:true};
}
async function decode(x){if(x?.$blob&&typeof x.$blob==='string'){const [h,b]=x.$blob.split(',');return new Blob([Uint8Array.from(atob(b),c=>c.charCodeAt(0))],{type:h.slice(5).split(';')[0]})}if(Array.isArray(x))return Promise.all(x.map(decode));if(x&&typeof x==='object')return Object.fromEntries(await Promise.all(Object.entries(x).map(async([k,v])=>[k,await decode(v)])));return x}
let outputBusy=false;
async function withOutputLock(fn){
 if(outputBusy)throw Error('Ya se está preparando un archivo.');
 outputBusy=true;const controls=[...document.querySelectorAll('button,input,textarea,select')].filter(e=>!e.disabled);controls.forEach(e=>e.disabled=true);
 try{return await fn()}finally{controls.forEach(e=>e.disabled=false);outputBusy=false}
}
async function exportAll(){return withOutputLock(async()=>{
 await queue.catch(()=>{});notice('Preparando respaldo…');
 const {data,stats}=await preparePackage(state,{backup:true,progress:(n,total,name)=>notice('Respaldo · foto '+n+' de '+total+'\n'+name)});
 if(!ensureRecoverable(stats,true)){notice('Respaldo cancelado. Tus datos no se modificaron.');return}
 const blob=new Blob([JSON.stringify(data)],{type:'application/json'}),u=URL.createObjectURL(blob),a=el('a');a.href=u;a.download='set-reporter-'+today()+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),60000);notice('Respaldo generado.'+(stats.recovered.length?' Incluye '+stats.recovered.length+' foto(s) recuperada(s).':''))
})}
function network(){$('network').textContent=navigator.onLine?'● Con conexión':'○ Offline'}window.addEventListener('online',network);window.addEventListener('offline',network);network();const req=indexedDB.open('set-reporter',1);req.onupgradeneeded=()=>req.result.createObjectStore('data');req.onerror=()=>notice('No se pudo abrir almacenamiento local.');req.onsuccess=()=>{db=req.result;const r=db.transaction('data').objectStore('data').get('state');r.onsuccess=()=>{if(r.result)state=r.result;if(state.draft&&state.resume!==null&&state.reports.some(x=>x.id===state.draft.rid)){rid=state.draft.rid;working=state.draft.point;screen='edit'}render()};r.onerror=()=>notice('No se pudieron leer los datos')};

function syncConfig(){let c={};try{c=JSON.parse(localStorage.getItem('setSyncConfig')||'{}')||{}}catch(e){}return {url:c.url||localStorage.getItem('setEndpoint')||'',key:c.key||''}}
function configureSync(){const old=syncConfig();const raw=prompt('URL de Apps Script (/exec)',old.url);if(raw===null)return null;const url=raw.trim();if(!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url))throw Error('URL inválida');const entered=prompt(old.key&&url===old.url?'Nueva clave privada (dejá vacío para conservar la actual)':'Clave privada de sincronización');if(entered===null)return null;const key=entered.trim()||(url===old.url?old.key:'');if(!key)throw Error('Ingresá la clave privada');const config={url,key};localStorage.setItem('setSyncConfig',JSON.stringify(config));localStorage.setItem('setEndpoint',url);notice('Configuración guardada en este dispositivo.');return config}
function syncSettings(){const c=syncConfig();const panel=el('fieldset');panel.append(el('legend','Configuración de sincronización'),el('p',c.url&&c.key?'Credenciales guardadas (VFX y Scouting)':'Conexión sin configurar','muted'),button('Configurar URL y clave',()=>{if(configureSync())render()},'secondary'),button('Olvidar credenciales',()=>{if(confirm('¿Borrar únicamente la URL y la clave guardadas?')){localStorage.removeItem('setSyncConfig');localStorage.removeItem('setEndpoint');render();notice('Credenciales borradas. Los reportes se conservan.')}},'secondary'));return panel}

async function publish(r){
 if(!navigator.onLine)throw Error('Sin conexión. El reporte sigue guardado.');
 if(state.draft?.rid===r.id)throw Error('Guardá el punto y volvé al listado antes de publicar.');
 if(state.reportDraft?.id===r.id)throw Error('Guardá los cambios de la portada antes de publicar.');
 if(!confirm('Publicar este reporte y reemplazar el Slides en vivo de este modo? Guardá una copia del anterior.'))return;
 let config=syncConfig();if(!config.url||!config.key){config=configureSync();if(!config)return;}
 const {url,key}=config;
 return withOutputLock(async()=>{
  if(preparedSend){preparedSend.form.remove();preparedSend.button.remove();preparedSend=null}
  await queue.catch(()=>{});notice('Preparando fotos…');
  const {data,stats}=await preparePackage(r,{progress:(n,total,name)=>notice('Preparando foto '+n+' de '+total+'\n'+name)});
  if(!ensureRecoverable(stats)){notice('Publicación cancelada. El reporte local se conserva.');return}
  for(const p of data.points){p.sceneSlide=sceneSlide(p.scene,data.mode);p.scene=p.sceneSlide;}
  const fitted=await fitUpload(data);if(!fitted){notice('Publicación cancelada. El reporte local se conserva.');return}const {payload}=fitted;
  const f=document.createElement('form');f.method='POST';f.action=url;f.target='_blank';
  for(const [k,v] of Object.entries({key,payload})){const i=document.createElement('input');i.type='hidden';i.name=k;i.value=v;f.append(i)}
  document.body.append(f);
  const b=button('Enviar reporte a Google',()=>{f.submit();notice('Envío iniciado. Verificá el resultado en la pestaña de Google.');b.remove();f.remove();preparedSend=null});
  preparedSend={form:f,button:b};app.prepend(b);
  notice('Reporte preparado. '+(fitted.compressed?'Peso reducido sin achicar las fotos. ':'')+(stats.recovered.length?stats.recovered.length+' foto(s) recuperada(s). ':'')+'Tocá Enviar reporte a Google.');
 })
}

// Update only the application shell. Never clear IndexedDB or localStorage.
const updateStatus=t=>$('updateStatus').textContent=t;
let registration, checking=false, pendingReload=false;
async function reloadSafely(){if(pendingReload)return;pendingReload=true;try{if(!db)throw Error('Esperá a que se abra el almacenamiento local.');await persist();await queue;location.reload()}catch(e){pendingReload=false;updateStatus('No se recargó: '+e.message)}}
async function checkUpdate(force=false){if(checking)return;if(!navigator.onLine){updateStatus('Sin conexión.');return}if(!('serviceWorker' in navigator)){updateStatus('Se requiere HTTPS.');return}checking=true;try{updateStatus('Buscando actualizaciones…');registration=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});await registration.update();const worker=registration.installing;if(worker){await new Promise((resolve,reject)=>{const check=()=>{if(['installed','activating','activated'].includes(worker.state))resolve();if(worker.state==='redundant')reject(Error('No se pudo descargar la versión nueva'))};worker.addEventListener('statechange',check);check()})}if(registration.waiting){registration.waiting.postMessage({type:'SKIP_WAITING'});updateStatus('Nueva versión lista.');return}if(force){const active=registration.active;if(!active)throw Error('Esperá a que se active el servicio offline');const channel=new MessageChannel();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('El servicio offline no respondió')),30000);channel.port1.onmessage=e=>{clearTimeout(timer);e.data.ok?resolve():reject(Error(e.data.error||'Descarga fallida'))};active.postMessage({type:'REFRESH_SHELL'},[channel.port2])});await reloadSafely();return}updateStatus('Comprobación finalizada. Si hay una versión nueva, se activará automáticamente.')}catch(e){updateStatus('Actualización: '+e.message)}finally{checking=false}}
$('checkUpdate').onclick=()=>checkUpdate();$('forceUpdate').onclick=()=>checkUpdate(true);
if('serviceWorker' in navigator){let hadController=!!navigator.serviceWorker.controller;navigator.serviceWorker.addEventListener('controllerchange',()=>{if(hadController){updateStatus('Nueva versión disponible. Tocá Buscar actualizaciones para comprobarla o recargá cuando termines de editar.');$('checkUpdate').onclick=reloadSafely;}hadController=true});checkUpdate();window.addEventListener('online',()=>checkUpdate());document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkUpdate()});}
