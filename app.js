'use strict';
const $=id=>document.getElementById(id), app=$('app'), caps={1:[5],2:[3,3],3:[3,3,3],4:[1,1,1,1]};
let db,state={reports:[],draft:null},screen='home',rid=null,working=null,reportDraft=null,queue=Promise.resolve();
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
function clear(){lazyObserver?.disconnect();app.replaceChildren()}
function timeout(p,ms,message){return new Promise((ok,no)=>{const t=setTimeout(()=>no(Error(message)),ms);Promise.resolve(p).then(v=>{clearTimeout(t);ok(v)},e=>{clearTimeout(t);no(e)})})}
function fileReaderData(blob){return new Promise((ok,no)=>{const r=new FileReader();let done=false;const finish=(fn,v)=>{if(done)return;done=true;clearTimeout(t);fn(v)};const t=setTimeout(()=>{finish(no,Error('Tiempo de lectura agotado'));try{r.abort()}catch(_){}},10000);r.onload=()=>finish(ok,r.result);r.onerror=r.onabort=()=>finish(no,r.error||Error('No se pudo leer la foto'));try{r.readAsDataURL(blob)}catch(e){finish(no,e)}})}
async function bufferData(blob){const buf=await timeout(blob.arrayBuffer(),10000,'Tiempo de lectura de bytes agotado');const u=new Uint8Array(buf);let str='';for(let i=0;i<u.length;i+=16384)str+=String.fromCharCode(...u.subarray(i,i+16384));return 'data:'+(blob.type||'image/jpeg')+';base64,'+btoa(str)}
async function readPhoto(blob){
 if(!(blob instanceof Blob)||!blob.size)throw Error('Foto vacía o inválida');
 try{return await fileReaderData(blob)}catch(e){return bufferData(blob)}
}
async function preview(blob,size=640){
 const data=await readPhoto(blob),image=new Image();
 try{
  await new Promise((ok,no)=>{const t=setTimeout(()=>no(Error('Tiempo de imagen agotado')),10000);image.onload=()=>{clearTimeout(t);ok()};image.onerror=()=>{clearTimeout(t);no(Error('Formato de imagen no legible'))};image.src=data});
  const c=document.createElement('canvas'),scale=Math.min(1,size/Math.max(image.naturalWidth,image.naturalHeight));c.width=Math.max(1,Math.round(image.naturalWidth*scale));c.height=Math.max(1,Math.round(image.naturalHeight*scale));
  try{const ctx=c.getContext('2d');if(!ctx)throw Error('Canvas no disponible');ctx.drawImage(image,0,0,c.width,c.height);const jpeg=c.toDataURL('image/jpeg',.78);if(!jpeg.startsWith('data:image/jpeg;base64,')||jpeg.length<50)throw Error('Miniatura vacía');return jpeg}finally{c.width=c.height=1}
 }finally{image.onload=image.onerror=null;image.removeAttribute('src')}
}
const validThumb=v=>typeof v==='string'&&v.startsWith('data:image/jpeg;base64,')&&v.length>50;
function scheduleThumbSave(){clearTimeout(thumbTimer);thumbTimer=setTimeout(()=>{thumbTimer=null;if(db)persist()},650)}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&thumbTimer){clearTimeout(thumbTimer);thumbTimer=null;if(db)persist()}});
function thumbArray(owner,key){owner.photoThumbs??={};return owner.photoThumbs[key]??(owner.photoThumbs[key]=[])}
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
  const saved=owner.photoThumbs?.[key]?.[index];
  if(!force&&validThumb(saved)){show(saved,n);return}
  const src=await timeout(thumbFor(blob,force),24000,'Tiempo de miniatura agotado');
  rememberThumb(owner,key,blob,index,src);show(src,n);
 }catch(e){fail(n)}}
 if(validThumb(owner.photoThumbs?.[key]?.[index]))void load();else if(lazyObserver){wrap._loadPhoto=()=>void load();lazyObserver.observe(wrap)}else queueMicrotask(()=>void load());return wrap
}
async function recoverPhotos(){render();notice('Miniaturas recargadas. Si una foto falla, tocá Reintentar foto. Los originales no se modifican.')}
function go(s){screen=s;const next=s==='edit'?{rid}:null;if((state.resume?.rid||null)!==(next?.rid||null)){state.resume=next;persist()}render();scrollTo(0,0)}let draftRevision=0;function saveDraft(){state.draft={rid,point:working};state.resume={rid};const rev=++draftRevision;notice('Borrador guardándose…');const job=persist();job.then(()=>{if(rev===draftRevision)notice('Borrador guardado localmente')},()=>{});return job} function saveReportDraft(){state.reportDraft=reportDraft;return persist()}
function photos(parent,owner,key,max,changed,main=false){const groups=owner.photos??(owner.photos={});const thumbs=thumbArray(owner,key);const box=el('fieldset'),legend=el('legend',key==='S'?'Fotos de scouting · 1 grande + 2 pequeñas':key==='cover'?'Fotos de portada':key==='call'?'Captura de llamado':'Cámara '+key+' · '+max+' fotos');box.append(legend);const arr=groups[key]??(groups[key]=[]);const grid=el('div','','photos');arr.forEach((blob,i)=>{const cell=el('div','',''+(main&&i===0?'primary':''));cell.append(img(owner,key,i),el('small',i===0&&main?'Principal':'Foto '+(i+1)),button('Quitar',()=>{arr.splice(i,1);thumbs.splice(i,1);changed();render()},'secondary'));grid.append(cell)});box.append(grid);const input=el('input');input.type='file';input.accept='image/*';input.multiple=max>1;input.disabled=arr.length>=max;input.onchange=async()=>{const files=[...input.files];if(!files.length)return;if(arr.length+files.length>max){notice('Máximo '+max+' fotos.');input.value='';return}const controls=[...app.querySelectorAll('button,input,textarea,select')].filter(e=>!e.disabled);controls.forEach(e=>e.disabled=true);notice('Guardando archivos de foto…');try{const copied=await Promise.all(files.map(copyOriginal));while(thumbs.length<arr.length)thumbs.push(null);arr.push(...copied);thumbs.push(...copied.map(()=>null));await changed();render()}catch(e){notice('Error al guardar fotos: '+(e?.message||e)+'. Revisá el punto antes de continuar.');}finally{controls.forEach(e=>e.disabled=false);input.value=''}};box.append(input);parent.append(box)}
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

function home(){app.append(el('h2','Reportes locales'),row(button('+ VFX',()=>newReport('vfx')),button('+ Scouting',()=>newReport('scout'))));if(state.reportDraft)app.append(button('Continuar portada pendiente',()=>{reportDraft=state.reportDraft;go('report')}));if(state.draft)app.append(button('Continuar punto pendiente',()=>{rid=state.draft.rid;working=state.draft.point;go('edit')}));for(const r of state.reports){const a=el('article');a.append(el('small',r.mode==='vfx'?'VFX · Jornada '+r.day:'SCOUTING'),el('h2',r.title||'Sin título'),el('p',`${r.date} · ${r.points.length} puntos`),button('Abrir reporte',()=>{rid=r.id;go('list')}));app.append(a)}app.append(catalogPanel(),syncSettings());app.append(button('Exportar respaldo completo',exportAll,'secondary'));const input=el('input');input.type='file';input.accept='.json,application/json';input.onchange=async()=>{try{const raw=JSON.parse(await input.files[0].text());const imported=await decode(raw);if(!Array.isArray(imported.reports))throw Error('Formato no reconocido');if(!confirm('Importar como copias nuevas, sin borrar lo existente?'))return;if(!state.sceneCatalog&&imported.sceneCatalog?.format==='set-reporter-scenes-v1')state.sceneCatalog=imported.sceneCatalog;for(const r of imported.reports){r.id=uid();r.points.forEach(p=>p.id=uid());state.reports.push(r)}await persist();render()}catch(e){notice('Importación fallida: '+e.message)}};app.append(el('label','Importar respaldo'),input,el('p','Datos locales. Sincronizá desde el listado de puntos. Exportá respaldos regularmente.','muted'))}
function defaultReportTitle(mode){return mode==='vfx'?'LC_VFX_Rep_Rodaje_###_Locaciones':'LC_VFX_Rep_ScoutTec###_Locaciones'}
function newReport(mode){if(state.reportDraft&&!confirm('Reemplazar portada pendiente?'))return;reportDraft={id:uid(),mode,title:defaultReportTitle(mode),day:'',date:today(),supervisor:'Pablo E. Herrera',locations:'',general:'',drive:'',continuity:'',cameraReport:'',photos:{},points:[]};saveReportDraft();go('report')}
function reportForm(){const r=reportDraft;app.append(button('← Inicio',()=>go('home'),'secondary'),el('h2',r.mode==='vfx'?'Reporte VFX':'Reporte de scouting'));const ch=saveReportDraft;field(app,r,'title','Título',{change:ch});if(r.mode==='vfx')field(app,r,'day','Jornada',{change:ch});field(app,r,'date','Fecha',{type:'date',change:ch});field(app,r,'supervisor','Supervisor',{change:ch});if(r.mode==='scout')field(app,r,'locations','Locaciones (una por línea)',{rows:4,change:ch});field(app,r,'general','Notas generales',{rows:6,change:ch});if(r.mode==='vfx'){for(const [k,l] of [['drive','Link Drive'],['continuity','Reporte continuidad'],['cameraReport','Reporte cámara']])field(app,r,k,l,{change:ch});photos(app,r,'call',1,ch);photos(app,r,'cover',5,ch,true)}app.append(button('Guardar reporte',async()=>{if(!r.title.trim()||!r.date)return notice('Completá título y fecha.');const idx=state.reports.findIndex(x=>x.id===r.id);if(idx<0)state.reports.push(r);else state.reports[idx]=r;rid=r.id;state.reportDraft=null;await persist();go('list')}))}
function list(){const r=report();app.append(button('← Reportes',()=>go('home'),'secondary'),el('h2',r.title),el('p',`${r.date} · ${r.points.length} puntos · guardado local`),row(button('Editar portada',()=>{reportDraft=clone(r);saveReportDraft();go('report')},'secondary'),button('+ Nuevo punto',()=>startPoint())));app.append(button('Publicar en Google Slides',()=>publish(r)),syncSettings(),button('Recuperar fotografías',recoverPhotos,'secondary'));if(state.draft?.rid===rid)app.append(button('Continuar borrador',()=>{working=state.draft.point;go('edit')}));r.points.forEach((p,i)=>{const a=el('article'),head=el('div','','row'),firstKey=Object.keys(p.photos||{}).find(k=>p.photos[k]?.length);if(firstKey){const t=el('div','','thumb');t.append(img(p,firstKey,0));head.append(t)}const info=el('div');info.append(el('strong',`${i+1}. ${p.point}`),el('p',`${p.scene||''} · Local`,'muted'));head.append(info);a.append(head,row(button('Editar',()=>startPoint(p)),button('Duplicar',()=>{const copy=clone(p);copy.id=uid();copy.point+=' (copia)';startPoint(copy)},'secondary')),row(button('↑',async()=>{if(i>0){[r.points[i-1],r.points[i]]=[r.points[i],r.points[i-1]];await persist();render()}},'secondary'),button('↓',async()=>{if(i<r.points.length-1){[r.points[i+1],r.points[i]]=[r.points[i],r.points[i+1]];await persist();render()}},'secondary'),button('Eliminar',async()=>{if(confirm('Eliminar este punto?')){r.points.splice(i,1);await persist();render()}},'danger')));app.append(a)})}
function startPoint(p){if(state.draft&&!confirm('Reemplazar el borrador pendiente?'))return;working=p?clone(p):{id:uid(),point:'',location:'',scene:'',count:report().points.at(-1)?.count||'1',lens:'',serial:'',movement:'',height:'',type:'',notes:'',hdri:false,ball:false,witness:false,offset:'',wcam:'',coords:'',time:new Date().toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'}),photos:{}};saveDraft();go('edit')}
function edit(){const p=working,r=report(),ch=saveDraft;p.camera??='ARRI Alexa 35 RAW 4.6K 27.99 × 19.22 mm';app.append(button('← Puntos (conservar borrador)',()=>go('list'),'secondary'),el('h2','Editar punto'),button('Recuperar fotografías',recoverPhotos,'secondary'));field(app,p,'point','Nombre del punto',{change:ch});sceneField(app,p,r.mode,ch);if(r.mode==='vfx'){const l=el('label','Cantidad de cámaras'),s=el('select');for(let i=1;i<=4;i++){const o=el('option',String(i));o.value=i;s.append(o)}s.value=p.count;s.onchange=()=>{if(Object.entries(p.photos).some(([k,v])=>v.length>(caps[s.value]['ABCD'.indexOf(k)]||0))){s.value=p.count;return notice('Quitá fotos antes de cambiar cantidad de cámaras.')}p.count=s.value;ch();render()};l.append(s);app.append(l);caps[p.count].forEach((n,i)=>photos(app,p,'ABCD'[i],n,ch,p.count==='1'));for(const [k,l] of [['camera','Cámara'],['lens','Lente / Objetivo'],['serial','N° serie del lente'],['movement','Movimiento de cámara'],['height','Altura'],['time','Hora de captura']])field(app,p,k,l,{change:ch});for(const [k,l] of [['hdri','HDRI'],['ball','Bola'],['witness','Witness cam'],['photogrammetry','Fotogrametría'],['lidar','Scan 3D / LiDAR de iPhone'],['measurements','Medidas']])field(app,p,k,l,{type:'checkbox',change:()=>{ch();if(k==='witness')render()}});if(p.witness){field(app,p,'offset','Offset X Y Z (cm)',{change:ch,placeholder:'x3 y4 z13'});field(app,p,'wcam','Modelo Witness',{change:ch})}}else photos(app,p,'S',3,ch,true);field(app,p,'type','Tipo VFX',{change:ch});field(app,p,'notes',r.mode==='scout'?'VFX NOTES':'Notas',{rows:6,change:ch});field(app,p,'coords','GPS (latitud, longitud)',{change:ch});app.append(button('Obtener GPS',()=>{if(!navigator.geolocation)return notice('GPS no disponible.');navigator.geolocation.getCurrentPosition(pos=>{if(screen!=='edit'||working!==p)return;p.coords=pos.coords.latitude.toFixed(6)+', '+pos.coords.longitude.toFixed(6);ch();render()},e=>notice(e.message),{enableHighAccuracy:true,timeout:20000})},'secondary'));const save=async action=>{if(!p.point.trim())return notice('Ingresá el nombre del punto.');const i=r.points.findIndex(x=>x.id===p.id);if(i<0)r.points.push(clone(p));else r.points[i]=clone(p);if(action==='stay'){state.draft={rid,point:p};state.resume={rid};await persist();notice('Punto guardado. Podés seguir editando.');return}state.draft=null;state.resume=null;await persist();if(action==='new')startPoint();else go('list')};app.append(button('Guardar y seguir editando',()=>save('stay')),button('Guardar y volver al listado',()=>save('list'),'secondary'),button('Guardar y crear nuevo punto',()=>save('new'),'secondary'),button('Descartar borrador',async()=>{if(confirm('Descartar cambios sin guardar?')){state.draft=null;state.resume=null;await persist();go('list')}},'danger'))}
function render(){clear();({home,list,report:reportForm,edit}[screen])()}
async function encode(x){if(x instanceof Blob)return {$blob:await readPhoto(x)};if(Array.isArray(x)){const out=[];for(const v of x)out.push(await encode(v));return out}if(x&&typeof x==='object'){const out={};for(const [k,v] of Object.entries(x))out[k]=await encode(v);return out}return x}async function decode(x){if(x?.$blob&&typeof x.$blob==='string'){const [h,b]=x.$blob.split(',');return new Blob([Uint8Array.from(atob(b),c=>c.charCodeAt(0))],{type:h.slice(5).split(';')[0]})}if(Array.isArray(x))return Promise.all(x.map(decode));if(x&&typeof x==='object')return Object.fromEntries(await Promise.all(Object.entries(x).map(async([k,v])=>[k,await decode(v)])));return x}async function exportAll(){await queue;notice('Preparando respaldo…');const blob=new Blob([JSON.stringify(await encode(state))],{type:'application/json'});const u=URL.createObjectURL(blob),a=el('a');a.href=u;a.download='set-reporter-'+today()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),60000);notice('Respaldo generado.')}
function network(){$('network').textContent=navigator.onLine?'● Con conexión':'○ Offline'}window.addEventListener('online',network);window.addEventListener('offline',network);network();const req=indexedDB.open('set-reporter',1);req.onupgradeneeded=()=>req.result.createObjectStore('data');req.onerror=()=>notice('No se pudo abrir almacenamiento local.');req.onsuccess=()=>{db=req.result;const r=db.transaction('data').objectStore('data').get('state');r.onsuccess=()=>{if(r.result)state=r.result;if(state.draft&&state.resume!==null&&state.reports.some(x=>x.id===state.draft.rid)){rid=state.draft.rid;working=state.draft.point;screen='edit'}render()};r.onerror=()=>notice('No se pudieron leer los datos')};

function syncConfig(){let c={};try{c=JSON.parse(localStorage.getItem('setSyncConfig')||'{}')||{}}catch(e){}return {url:c.url||localStorage.getItem('setEndpoint')||'',key:c.key||''}}
function configureSync(){const old=syncConfig();const raw=prompt('URL de Apps Script (/exec)',old.url);if(raw===null)return null;const url=raw.trim();if(!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url))throw Error('URL inválida');const entered=prompt(old.key&&url===old.url?'Nueva clave privada (dejá vacío para conservar la actual)':'Clave privada de sincronización');if(entered===null)return null;const key=entered.trim()||(url===old.url?old.key:'');if(!key)throw Error('Ingresá la clave privada');const config={url,key};localStorage.setItem('setSyncConfig',JSON.stringify(config));localStorage.setItem('setEndpoint',url);notice('Configuración guardada en este dispositivo.');return config}
function syncSettings(){const c=syncConfig();const panel=el('fieldset');panel.append(el('legend','Configuración de sincronización'),el('p',c.url&&c.key?'Credenciales guardadas (VFX y Scouting)':'Conexión sin configurar','muted'),button('Configurar URL y clave',()=>{if(configureSync())render()},'secondary'),button('Olvidar credenciales',()=>{if(confirm('¿Borrar únicamente la URL y la clave guardadas?')){localStorage.removeItem('setSyncConfig');localStorage.removeItem('setEndpoint');render();notice('Credenciales borradas. Los reportes se conservan.')}},'secondary'));return panel}

async function publish(r){if(!navigator.onLine)throw Error('Sin conexión. El reporte sigue guardado.');if(state.draft?.rid===r.id)throw Error('Guardá el punto y volvé al listado antes de publicar.');if(!confirm('Publicar este reporte y reemplazar el Slides en vivo de este modo? Guardá una copia del anterior.'))return;let config=syncConfig();if(!config.url||!config.key){config=configureSync();if(!config)return;}const {url,key}=config;notice('Preparando fotos…');const snapshot=clone(r);for(const p of snapshot.points){p.sceneSlide=sceneSlide(p.scene,snapshot.mode);p.scene=p.sceneSlide;}async function compact(x){if(x instanceof Blob){try{return {$blob:await preview(x,1600)}}catch(e){throw Error('No se pudo leer una fotografía. No se publicó el reporte: '+e.message)}}if(Array.isArray(x)){const out=[];for(const v of x)out.push(await compact(v));return out}if(x&&typeof x==='object'){const out={};for(const k of Object.keys(x))if(k!=='photoThumbs')out[k]=await compact(x[k]);return out}return x}const payload=JSON.stringify(await compact(snapshot));if(payload.length>24000000)throw Error('Reporte demasiado grande para esta versión; no se envió.');const f=document.createElement('form');f.method='POST';f.action=url;f.target='_blank';for(const [k,v] of Object.entries({key,payload})){const i=document.createElement('input');i.type='hidden';i.name=k;i.value=v;f.append(i)}document.body.append(f);const b=button('Enviar reporte a Google',()=>{f.submit();notice('Envío iniciado. Verificá el resultado en la pestaña de Google.');b.remove();f.remove()});app.prepend(b);notice('Reporte preparado. Tocá Enviar reporte a Google.');}

// Update only the application shell. Never clear IndexedDB or localStorage.
const updateStatus=t=>$('updateStatus').textContent=t;
let registration, checking=false, pendingReload=false;
async function reloadSafely(){if(pendingReload)return;pendingReload=true;try{if(!db)throw Error('Esperá a que se abra el almacenamiento local.');await persist();await queue;location.reload()}catch(e){pendingReload=false;updateStatus('No se recargó: '+e.message)}}
async function checkUpdate(force=false){if(checking)return;if(!navigator.onLine){updateStatus('Sin conexión.');return}if(!('serviceWorker' in navigator)){updateStatus('Se requiere HTTPS.');return}checking=true;try{updateStatus('Buscando actualizaciones…');registration=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});await registration.update();const worker=registration.installing;if(worker){await new Promise((resolve,reject)=>{const check=()=>{if(['installed','activating','activated'].includes(worker.state))resolve();if(worker.state==='redundant')reject(Error('No se pudo descargar la versión nueva'))};worker.addEventListener('statechange',check);check()})}if(registration.waiting){registration.waiting.postMessage({type:'SKIP_WAITING'});updateStatus('Nueva versión lista.');return}if(force){const active=registration.active;if(!active)throw Error('Esperá a que se active el servicio offline');const channel=new MessageChannel();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('El servicio offline no respondió')),30000);channel.port1.onmessage=e=>{clearTimeout(timer);e.data.ok?resolve():reject(Error(e.data.error||'Descarga fallida'))};active.postMessage({type:'REFRESH_SHELL'},[channel.port2])});await reloadSafely();return}updateStatus('Comprobación finalizada. Si hay una versión nueva, se activará automáticamente.')}catch(e){updateStatus('Actualización: '+e.message)}finally{checking=false}}
$('checkUpdate').onclick=()=>checkUpdate();$('forceUpdate').onclick=()=>checkUpdate(true);
if('serviceWorker' in navigator){let hadController=!!navigator.serviceWorker.controller;navigator.serviceWorker.addEventListener('controllerchange',()=>{if(hadController){updateStatus('Nueva versión disponible. Tocá Buscar actualizaciones para comprobarla o recargá cuando termines de editar.');$('checkUpdate').onclick=reloadSafely;}hadController=true});checkUpdate();window.addEventListener('online',()=>checkUpdate());document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkUpdate()});}
