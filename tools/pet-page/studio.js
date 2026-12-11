/*!
 * Pet Studio — 基于 Anime2.5DRig 的完整设计台
 * ============================================================================
 * 页面结构、画布拖动、锚点、图层、参数等交互均来自
 * Anime2.5DRig 原始实现（MIT License）；这里只把它接成桌宠表情动作设计器：
 *   - 默认载入当前形象的 model.psd
 *   - 表情动作参数保存到该形象的 expressions.json
 *   - 锚点/图层/默认参数保存到该形象的 rig.json
 */
(function(){
'use strict';
const APP_VERSION='1.0.0';
const RT=window.RigRuntime;
const MC=window.MotionCore;
const QUERY=new URLSearchParams(location.search);
const API='/api/deskpet';
const SKIN=QUERY.get('skin')||'builtin';
const $=id=>document.getElementById(id);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
function smooth(t){t=clamp(t,0,1);return t*t*(3-2*t);}
const round2=v=>Math.round(v*1000)/1000;
$('appVersion').textContent='v'+APP_VERSION.replace(/\.0$/,'');

// ---------- small helpers ----------
const statusEl=$('appStatus');let statusTimer=null;
function status(message,error=false){
  statusEl.textContent=message;statusEl.classList.toggle('error',error);statusEl.classList.remove('fade');
  clearTimeout(statusTimer);if(!error)statusTimer=setTimeout(()=>statusEl.classList.add('fade'),6000);
}
function download(blob,name){
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.style.display='none';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function baseFileName(){return RT.safeFileName(modelName||skinName,'avatar');}

/* ── 桌宠形象库接线 ─────────────────────────────────────────────── */
let skinMeta=null,serverState=null,exprDoc=null,skinName='';
async function apiJson(path,opts={}){
  const r=await fetch(API+path,Object.assign({cache:'no-store'},opts));
  const j=await r.json().catch(()=>({ok:false,error:'返回内容不是 JSON（HTTP '+r.status+'）'}));
  if(!r.ok||!j.ok)throw new Error(j.error||('HTTP '+r.status));
  return j;
}
async function loadSkinContext(){
  const [stateJ,listJ]=await Promise.all([
    apiJson('/pet/studio/state?skin='+encodeURIComponent(SKIN)),
    apiJson('/pet/skin/list'),
  ]);
  serverState=stateJ.state;
  exprDoc=serverState.expressions||{schema:'deskpet-expressions/v1',presets:[]};
  const list=Array.isArray(listJ.skins)?listJ.skins:[];
  skinMeta=list.find(s=>s.id===SKIN)||{id:SKIN,name:SKIN==='builtin'?'默认小鱼':SKIN,psd:'model.psd'};
  skinName=skinMeta.name||skinMeta.id||SKIN;
  $('exprSkinName').textContent=skinName;
  document.title=skinName+' — 桌宠形象设计台';
  renderExpressionLibrary();
}
function psdUrlForSkin(){
  const psd=(skinMeta&&skinMeta.psd)||'model.psd';
  return API+'/pet/skin/asset/'+encodeURIComponent(SKIN)+'/'+encodeURIComponent(psd);
}
function psdNameForSkin(){
  return ((skinMeta&&skinMeta.psd)||'model.psd');
}
function serverRigToSettings(rig){
  rig=rig&&typeof rig==='object'?rig:{};
  const idByName=new Map(layers.map(L=>[L.name,L.id]));
  const savedLayers=Array.isArray(rig.layers)?rig.layers.slice():[];
  /* 🔴 2026-11-07：显式按 order 排序后再还原。
   *   以前只靠数组顺序 —— 来回存几次、中途有层被过滤掉，顺序就会漂。
   *   order 缺省（老 rig）时保持原数组顺序。 */
  if(savedLayers.some(x=>x&&Number.isFinite(Number(x.order)))){
    savedLayers.sort((a,b)=>Number(a&&a.order)-Number(b&&b.order));
  }
  return {
    format:RT.SETTINGS_FORMAT,version:RT.SETTINGS_VERSION,app:'桌宠表情设计台 '+APP_VERSION,
    modelId,modelName,params:Object.assign({},DEFAULTS,rig.params||{}),preset:null,
    layers:savedLayers.map((x)=>({
      id:idByName.get(String(x&&x.name||''))||('missing:'+String(x&&x.name||'')),
      visible:x&&x.visible!==false,opacity:Number(x&&x.opacity),depth:Number(x&&x.depth),
    })).filter(x=>!x.id.startsWith('missing:')&&Number.isFinite(x.opacity)&&Number.isFinite(x.depth)),
    anchors:rig.anchors&&typeof rig.anchors==='object'?JSON.parse(JSON.stringify(rig.anchors)):{},
  };
}
function siteToServerRig(){
  return {
    schema:'deskpet-rig/v1',
    anchors:JSON.parse(JSON.stringify(anchorOffsets||{})),
    layers:layers.map((L,i)=>({name:L.name,visible:L.visible!==false,opacity:round2(L.opacity),depth:round2(L.depth),order:i})),
    params:Object.assign({},T),
  };
}
async function persistStudio({quiet=false,saveRig=true}={}){
  if(!layers.length)throw new Error('还没载入形象，不能保存');
  const rig=saveRig?siteToServerRig():(serverState&&serverState.rig)||siteToServerRig();
  const body={skinId:SKIN,expressions:exprDoc,rig};
  const j=await apiJson('/pet/studio/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  serverState=j.state;
  exprDoc=serverState.expressions||exprDoc;
  if(saveRig){savedSettings=comparableSettings();updateDirty();}
  if(!quiet)status('已保存到「'+skinName+'」');
  return j.state;
}

/* 🔴🔴 2026-11-07 主人：「设计表情可以移动层级关系但是保存不了」
 *   根因：设计台原来**根本没有保存图层调整的按钮** —— 唯一会写 rig 的路径是
 *   「保存表情动作」，而那个必须先给表情起个名字，否则什么都不存。
 *   移动完图层顺序，关掉窗口就全丢了。
 *   ⇒ 这里加一个只存 rig 的入口：图层顺序/显隐/透明度/深度/锚点/参数。 */
async function saveRigOnly(){
  if(!layers.length){status('还没载入形象，不能保存',true);return;}
  const b=$('btnSaveRig');if(b)b.disabled=true;
  try{
    await persistStudio({quiet:false});
    await refreshActiveSkinHint();
  }catch(err){status('保存失败：'+err.message,true);}
  finally{updateDirty();}
}

/* 保存到哪、她现在穿没穿：不是当前形象时给一个「换用」按钮。 */
let activeSkinId='';
async function refreshActiveSkinHint(){
  try{
    const j=await apiJson('/pet/skin/list');
    activeSkinId=String(j.activeSkinId||j.current||'');
    const b=$('btnUseSkin');
    if(!b)return;
    if(activeSkinId&&activeSkinId!==SKIN){
      const other=(j.skins||[]).find(s=>s.id===activeSkinId);
      const otherName=other?other.name:(activeSkinId==='builtin'?'默认小鱼':activeSkinId);
      b.hidden=false;
      b.textContent='换用「'+skinName+'」（她现在穿的是「'+otherName+'」）';
    }else{b.hidden=true;}
  }catch{/* 读不到就不提示，不影响保存 */}
}


// ---------- WebGL ----------
const cv=$('cv');
const gl=cv.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true,preserveDrawingBuffer:false});
if(!gl){$('dropStatus').textContent='这个浏览器无法使用 WebGL，请开启硬件加速。';return;}
let renderer;
try{renderer=window.RigRenderer.create(gl);}catch(err){$('dropStatus').textContent='渲染初始化失败：'+err.message;return;}
// ---------- model state (rebuilt per PSD) ----------
let modelId='',modelName='',currentRig=null,contextLost=false,lastFrame=null,dirty=true;
let layers=[],A=null,baseAnchors=null,anchorOffsets={},CW=768,CH=768,FS=1,NP=null,BP=null,FC=null,CHEST=null,hasEyeClose2=false;
let lastPsd=null,lastPre=null,anchorMode=false,anchorPreview=null,highlightLayer=null;
const bounce={x:0,v:0,dy:0};
function invalidate(){dirty=true;}

function makeThumb(img){
  if(typeof document==='undefined')return '';
  try{
    const s=Math.min(1,64/Math.max(img.width,img.height)),tw=Math.max(1,Math.round(img.width*s)),th=Math.max(1,Math.round(img.height*s));
    const full=document.createElement('canvas');full.width=img.width;full.height=img.height;full.getContext('2d').putImageData(img,0,0);
    const t=document.createElement('canvas');t.width=tw;t.height=th;const ctx=t.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(full,0,0,tw,th);
    return t.toDataURL('image/png');
  }catch(err){return '';}
}
function prepareLayers(rig){
  const prepared=[],W=rig.canvas.w;
  const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE),maxViewport=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  if(rig.canvas.w>maxViewport[0]||rig.canvas.h>maxViewport[1]||rig.canvas.w>maxTexture||rig.canvas.h>maxTexture)throw new Error('这台设备的渲染尺寸（'+Math.min(maxViewport[0],maxTexture)+'px）不够大，请缩小 PSD');
  try{
    for(const Lr of rig.layers){
      if(Lr.w>maxTexture||Lr.h>maxTexture)throw new Error('图片部件超过这台设备的上限 '+maxTexture+'px');
      const L=Object.assign({visible:true,opacity:1},Lr,{id:String(Lr.z)+':'+Lr.name});
      delete L.img;
      L.defaultDepth=L.depth;L.defaultOpacity=L.opacity;
      prepared.push(L);
      const cell=(L.phys?30:42)*Math.max(0.6,W/768);
      const {nx,ny}=RT.meshSize(L.w,L.h,cell),nv=(nx+1)*(ny+1);
      const base=new Float32Array(nv*2),uv=new Float32Array(nv*2);
      let k=0;
      for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){base[k]=L.x+L.w*i/nx;base[k+1]=L.y+L.h*j/ny;uv[k]=i/nx;uv[k+1]=j/ny;k+=2;}
      const idx=new Uint16Array(nx*ny*6);let q=0;
      for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const a=j*(nx+1)+i,b=a+1,c=a+nx+1,d=c+1;idx[q++]=a;idx[q++]=b;idx[q++]=c;idx[q++]=b;idx[q++]=d;idx[q++]=c;}
      L.base=base;L.cur=new Float32Array(base);
      L.bn=Rigger.baseName(L.name.replace(/_(l|r)$/,''));
      if(L.strands&&L.strands.length){
        const S=L.strands,nS=S.length;
        let spacing=120;
        if(nS>1){const ds=[];for(let s=1;s<nS;s++)ds.push(S[s].x-S[s-1].x);ds.sort((a,b)=>a-b);spacing=ds[ds.length>>1];}
        const sig=Math.max(1,spacing*0.6);
        L.sw=new Float32Array(nv*nS);L.su=new Float32Array(nv);
        L.spr=S.map((s,i)=>({stiff:{x:0,v:0,dx:0},soft:{x:0,v:0,dx:0},phase:i*1.37+L.z}));
        for(let v=0;v<nv;v++){
          const x=base[v*2],y=base[v*2+1];let tot=0;
          for(let s=0;s<nS;s++){const w=Math.exp(-Math.pow((x-S[s].x)/sig,2));L.sw[v*nS+s]=w;tot+=w;}
          let rY=0,tY=0;
          if(tot>1e-6){for(let s=0;s<nS;s++){L.sw[v*nS+s]/=tot;rY+=L.sw[v*nS+s]*S[s].rootY;tY+=L.sw[v*nS+s]*S[s].tipY;}}
          else{L.sw[v*nS]=1;rY=S[0].rootY;tY=S[0].tipY;}
          L.su[v]=clamp((y-rY)/Math.max(1,tY-rY),0,1);
        }
      }
      const image=(typeof ImageData!=='undefined')?new ImageData(Lr.img.data,Lr.img.width,Lr.img.height):Lr.img;
      L.thumb=makeThumb(image);
      renderer.upload(L,{positions:L.cur,uvs:uv,indices:idx,image});
    }
    return prepared;
  }catch(err){prepared.forEach(renderer.dispose);throw err;}
}
// Front-hair block weights depend on the face anchor, so they follow anchor edits.
function buildBangWeights(L){
  if(L.bn!=='front hair'||!L.su){L.bw=null;return;}
  const fw=A.face.x1-A.face.x0,fcx=A.face.cx,f=36,b1=fcx-fw*0.22,b2=fcx+fw*0.22,nv=L.base.length/2;
  L.bw=new Float32Array(nv*3);
  for(let v=0;v<nv;v++){const x=L.base[v*2],s1=smooth((x-b1)/f+0.5),s2=smooth((x-b2)/f+0.5);L.bw[v*3]=1-s1;L.bw[v*3+1]=s1*(1-s2);L.bw[v*3+2]=s2;}
}
function applyAnchors(){
  if(!baseAnchors)return;
  const a=JSON.parse(JSON.stringify(baseAnchors)),o=anchorOffsets,off=k=>o[k]||{};
  a.face.cx+=off('face').dx||0;a.face.cy+=off('face').dy||0;
  for(const s of ['L','R']){const e=a['eye'+s];if(!e)continue;e.icx+=off('eye'+s).dx||0;e.icy+=off('eye'+s).dy||0;e.closeY+=off('eye'+s+'Close').dy||0;}
  const m=off('mouth');for(const k of ['cx','x0','x1'])a.mouth[k]+=m.dx||0;for(const k of ['cy','y0','y1'])a.mouth[k]+=m.dy||0;
  a.neckPivot.cx+=off('neck').dx||0;a.neckPivot.cy+=off('neck').dy||0;
  A=a;FS=A.faceScale;NP=A.neckPivot;BP=A.bodyPivot;FC={x:A.face.cx,y:A.face.cy};
  const ch=off('chest'),fh=A.face.y1-A.face.y0;
  CHEST={cx:NP.cx+(ch.dx||0),cy:A.neckBottom+fh*0.60+(ch.dy||0),rx:Math.max(1,(A.face.x1-A.face.x0)*0.60),ry:Math.max(1,fh*0.45)};
  for(const L of layers)buildBangWeights(L);
  const n=Object.keys(anchorOffsets).length;
  $('anchorSummary').textContent=n?n+' 个位置已手动调整':'全部使用自动识别的位置';
  renderOverlay();invalidate();
}
function applyRig(rig){
  if(contextLost)throw new Error('等渲染恢复后再载入');
  const prepared=prepareLayers(rig);
  layers.forEach(renderer.dispose);layers=prepared;currentRig=rig;
  CW=rig.canvas.w;CH=rig.canvas.h;
  baseAnchors=JSON.parse(JSON.stringify(rig.anchors));anchorOffsets={};
  applyAnchors();
  Object.assign(bounce,{x:0,v:0,dy:0});lastFrame=null;blinkT=-1;blinkVariant=1;irisBounceT=-1;
  hasEyeClose2=layers.some(L=>L.bn==='eye_close2');maskFailed=false;
  cv.width=CW;cv.height=CH;
  $('overlay').setAttribute('viewBox','0 0 '+CW+' '+CH);
  resetView();fit();
  expandedLayers.clear();renderLayerList();
  $('drop').classList.add('hidden');
  document.querySelectorAll('[data-model-action]').forEach(b=>b.disabled=false);
  invalidate();
}

// ---------- PSD loading ----------
const dropEl=$('drop'),dropStatus=$('dropStatus');
let loadTicket=0,loaderWorker=null,loadController=null,cancelWorker=null;
function setLoading(on){$('btnCancelLoad').hidden=!on;$('loadProgress').hidden=!on;}
function cancelLoad(){
  loadTicket++;loadController?.abort();loadController=null;
  loaderWorker?.terminate();loaderWorker=null;
  cancelWorker?.(new DOMException('中止','AbortError'));cancelWorker=null;
  setLoading(false);
  dropEl.classList.toggle('hidden',!!layers.length);dropStatus.textContent='';
}
function loadProgress(message){dropStatus.textContent=message;status(message);}
async function parseModel(buffer,generic,ticket){
  if(location.protocol!=='file:'&&typeof Worker!=='undefined'){
    return new Promise((resolve,reject)=>{
      cancelWorker=reject;loaderWorker=new Worker('/api/deskpet/pet/studio/engine/psd-worker.js');
      loaderWorker.onmessage=ev=>{
        if(ticket!==loadTicket)return;
        if(ev.data.progress){loadProgress(ev.data.progress);return;}
        loaderWorker.terminate();loaderWorker=null;cancelWorker=null;
        if(ev.data.error)reject(new Error(ev.data.error));else resolve(ev.data);
      };
      loaderWorker.onerror=ev=>{ev.preventDefault?.();loaderWorker?.terminate();loaderWorker=null;cancelWorker=null;reject(new Error('PSD 解析无法开始（可能内存不足）。请用 localhost 重新打开，或缩小 PSD。'));};
      loaderWorker.postMessage({buffer,generic},[buffer]);
    });
  }
  // Direct file opening cannot reliably start a worker. Keep that workflow usable.
  await new Promise(r=>setTimeout(r,20));
  if(ticket!==loadTicket)throw new DOMException('中止','AbortError');
  const id=RT.fingerprint(buffer);
  const options={useImageData:true,skipThumbnail:true,skipCompositeImageData:true};
  Rigger.validatePsd(agPsd.readPsd(new Uint8Array(buffer),{...options,skipLayerImageData:true}));
  const psd=agPsd.readPsd(new Uint8Array(buffer),{...options,skipCompositeImageData:false}),pre=Rigger.cleanPsdLayers(psd);
  return {psd,pre,rig:Rigger.buildRig(psd,{generic}),id};
}
/** source(signal) resolves to an ArrayBuffer or {buffer, name}. */
async function loadModel(source,name,opts={}){
  cancelLoad();const ticket=loadTicket;
  loadController=new AbortController();const signal=loadController.signal;
  setLoading(true);
  dropEl.classList.remove('hidden');loadProgress(name+' 载入中…');
  try{
    if(!window.agPsd)throw new Error('ag-psd 没有载入，请刷新 Studio 页面');
    if(!window.Rigger)throw new Error('Rigger 引擎没有载入，请刷新 Studio 页面');
    const got=await source(signal);
    let buf=got,displayName=name;
    if(got&&!(got instanceof ArrayBuffer)&&got.buffer instanceof ArrayBuffer){buf=got.buffer;displayName=got.name||name;}
    RT.validateHeader(buf);
    await customGenericReady;
    if(ticket!==loadTicket)return;
    const parsed=await parseModel(buf,genericOpts().generic,ticket);
    if(ticket!==loadTicket)return;
    setAnchorMode(false);
    applyRig(parsed.rig);
    modelId=parsed.id||'';modelName=displayName;lastPsd=parsed.psd;lastPre=parsed.pre;
    $('modelName').textContent=skinName;$('modelName').title=displayName;
    document.title=skinName+' — 桌宠表情设计台';
    resetParams();
    if(opts.restore===false){savedSettings=comparableSettings();updateDirty();}
    else restoreSettings(true);
    history.reset(historySnapshot());savedSettings=comparableSettings();updateHistoryButtons();updateDirty();
    dropStatus.textContent='';
    status('已载入 '+displayName);
    refreshActiveSkinHint();

  }catch(err){
    if(ticket!==loadTicket||err.name==='AbortError')return;
    dropStatus.textContent='出错：'+err.message;status(dropStatus.textContent,true);
    dropEl.classList.toggle('hidden',!!layers.length);
  }finally{
    if(ticket===loadTicket){setLoading(false);loadController=null;}
  }
}
$('btnCancelLoad').addEventListener('click',()=>{cancelLoad();status('已停止载入');});
let customGeneric=null;
async function loadCustomGeneric(){
  /* 桌面版直接用 GenericParts 内置通用五官；不再请求网站根目录下的 eye_close.psd。 */
  return null;
  if(typeof fetch==='undefined'||!window.agPsd||!window.Rigger||location.protocol==='file:')return;
  async function grab(url){
    try{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
      let buffer;
      try{const r=await fetch(url,{signal:controller.signal});if(!r.ok)return null;buffer=await r.arrayBuffer();}finally{clearTimeout(timer);}
      RT.validateHeader(buffer);
      const psd=window.agPsd.readPsd(new Uint8Array(buffer),{useImageData:true,skipThumbnail:true,skipCompositeImageData:true});
      return window.Rigger.flattenPsdToImg(psd);
    }catch(err){return null;}
  }
  const [eye,mouth]=await Promise.all([grab('eye_close.psd'),grab('mouth_close.psd')]);
  const g={};
  if(eye){const s=window.Rigger.splitImgLR(eye);if(s){g.eyeL=s.l;g.eyeR=s.r;}}
  if(mouth)g.mouth=mouth;
  if(g.eyeL||g.mouth)customGeneric=g;
}
const customGenericReady=loadCustomGeneric();
function genericOpts(){
  const GP=window.GenericParts;
  const base=GP?{eyeL:GP.get('eyeL'),eyeR:GP.get('eyeR'),mouth:GP.get('mouth')}:{};
  const g=Object.assign({},base,customGeneric||{});
  return (g.eyeL||g.mouth)?{generic:g}:{};
}
function fetchSource(path){
  return async signal=>{
    const r=await fetch(path,{signal});
    if(!r.ok)throw new Error(path+' 找不到（HTTP '+r.status+'）');
    if(Number(r.headers.get('Content-Length'))>RT.MAX_FILE_BYTES)throw new Error('PSD 不能超过 128MB');
    return r.arrayBuffer();
  };
}
(function(){const miss=[];
  if(!window.agPsd)miss.push('ag-psd.min.js');if(!window.Rigger)miss.push('rigger.js');if(!window.GenericParts)miss.push('genericparts.js');
  if(miss.length)dropStatus.textContent='⚠ 引擎文件 '+miss.join(', ')+' 没有载入，请刷新页面';
})();
// ---------- parameters ----------
const P={angleX:0,angleY:0,angleZ:0,eyeOpenL:1,eyeOpenR:1,eyeX:0,eyeY:0,brow:0,
  mouthOpen:0,mouthForm:0,mouthCY:0,body:0,physAmp:2,soft:2,
  browAngL:0,browAngR:0,browAngSym:0,bangL:0,bangC:0,bangR:0,
  armY:0,armPos:0,bust:2.5,bustY:1,irisScale:1,mouthEase:0.72,eyeEase:0.3,
  fhAmp:2,fhSoft:0.4,eyeCY:0,eyeCAng:0,mouthCAng:0,eyeScaleL:1,eyeScaleR:1,mouthScale:1,accAmp:1};
const DEFAULTS=Object.assign({},P);
const T=Object.assign({},P);
const cur=Object.assign({},P);
const auto={idle:true,blink:true,rand:true,talk:true,mouse:true,phys:true};

const sliders={pAngleX:'angleX',pAngleY:'angleY',pAngleZ:'angleZ',pEyeL:'eyeOpenL',pEyeR:'eyeOpenR',
  pEyeX:'eyeX',pEyeY:'eyeY',pBrow:'brow',pMouthOpen:'mouthOpen',pMouthForm:'mouthForm',
  pBody:'body',pMouthCY:'mouthCY',
  pBrowAngL:'browAngL',pBrowAngR:'browAngR',pBrowAngSym:'browAngSym',
  pBangL:'bangL',pBangC:'bangC',pBangR:'bangR',pArmY:'armY',pArmPos:'armPos',
  pIrisScale:'irisScale',pMouthEase:'mouthEase',pEyeEase:'eyeEase',
  pFhAmp:'fhAmp',pFhSoft:'fhSoft',
  pEyeScaleL:'eyeScaleL',pEyeScaleR:'eyeScaleR',pMouthScale:'mouthScale'};
const sliderOf={};
const parameterRanges={};
const PARAM_RANGES_FALLBACK=MC&&MC.PARAM_RANGES?MC.PARAM_RANGES:{bust:[0,4],bustY:[-3,3],physAmp:[0,3],soft:[0,3],eyeCY:[-1,1],eyeCAng:[-1,1],mouthCAng:[-1,1],accAmp:[0,3]};
// Attach a number box to every range row. onValue(value, final) is called on edits.
function bindRange(el,onValue){
  const v=el.parentNode.querySelector('.val'),label=el.parentNode.querySelector('label');label.htmlFor=el.id;
  const number=document.createElement('input');number.type='number';number.className='val';number.min=el.min;number.max=el.max;number.step=el.step;number.value=el.value;
  number.setAttribute('aria-label',label.textContent+'的数值');v.replaceWith(number);
  const range=[Number(el.min),Number(el.max)];
  el.addEventListener('input',()=>{number.value=el.value;onValue(Number(el.value),false);});
  el.addEventListener('change',()=>onValue(Number(el.value),true));
  number.addEventListener('input',()=>{if(number.value!==''&&Number.isFinite(number.valueAsNumber)){el.value=RT.clamp(number.valueAsNumber,...range);onValue(Number(el.value),false);}});
  number.addEventListener('change',()=>{if(number.value!==''&&Number.isFinite(number.valueAsNumber))el.value=RT.clamp(number.valueAsNumber,...range);number.value=el.value;onValue(Number(el.value),true);});
  return {number,range,set(value){el.value=RT.clamp(value,...range);number.value=el.value;return Number(el.value);}};
}
for(const id in sliders){
  const el=$(id),key=sliders[id];
  const b=bindRange(el,(value,final)=>{
    T[key]=value;
    if(activePreset){activePreset=null;highlightPresets();}
    invalidate();if(key==='bustY')renderOverlay();
    if(final)commitHistory();
  });
  sliderOf[key]=b;parameterRanges[key]=b.range;
  el.addEventListener('dblclick',()=>{T[key]=b.set(DEFAULTS[key]);invalidate();commitHistory();});
  el.title='双击恢复默认值';T[key]=Number(el.value);
}
function setSlider(key,val){
  const b=sliderOf[key];if(!b)return;
  T[key]=b.set(val);invalidate();
}

const PRESET_ORDER=['neutral','smile','usume','surprise','jito','winkL','winkR'];
const presets={
  neutral:{eyeOpenL:1,eyeOpenR:1,brow:0,mouthOpen:0,mouthForm:0,irisScale:1},
  smile:{eyeOpenL:0,eyeOpenR:0,brow:0.45,mouthOpen:0,mouthForm:0.9,irisScale:1},
  usume:{eyeOpenL:0.5,eyeOpenR:0.5,brow:0.35,mouthOpen:1,mouthForm:0.8,irisScale:1},
  surprise:{eyeOpenL:1,eyeOpenR:1,brow:1,mouthOpen:0.75,mouthForm:-0.1,irisScale:0.7},
  jito:{eyeOpenL:0.4,eyeOpenR:0.4,brow:-0.6,mouthOpen:0,mouthForm:-0.4,irisScale:1},
  winkL:{eyeOpenL:0,eyeOpenR:1,brow:0.2,mouthOpen:0.4,mouthForm:0.7,irisScale:1},
  winkR:{eyeOpenL:1,eyeOpenR:0,brow:0.2,mouthOpen:0.4,mouthForm:0.7,irisScale:1}};
let activePreset=null;
function highlightPresets(){document.querySelectorAll('[data-preset]').forEach(b=>{const on=b.dataset.preset===activePreset;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});}
function togglePreset(name){
  if(!presets[name])return;
  if(activePreset===name){activePreset=null;for(const k in presets.neutral)setSlider(k,presets.neutral[k]);}
  else{for(const k in presets[name])setSlider(k,presets[name][k]);activePreset=name;}
  highlightPresets();commitHistory();
}
function clearPreset(){if(!activePreset)return;togglePreset(activePreset);}
document.querySelectorAll('[data-preset]').forEach(b=>b.addEventListener('click',()=>togglePreset(b.dataset.preset)));
function resetParams(){
  activePreset=null;highlightPresets();
  for(const key in sliderOf)setSlider(key,DEFAULTS[key]);
  Object.assign(cur,T);
}
$('btnSavePsd').addEventListener('click',()=>{
  const st=$('utilStatus');
  if(!lastPsd){st.textContent='请先载入 PSD';return;}
  try{
    st.textContent='正在导出…';
    const out=window.agPsd.writePsd(lastPsd,{generateThumbnail:false});
    const blob=new Blob([out],{type:'application/octet-stream'});
    download(blob,baseFileName()+'_clean.psd');
    st.textContent='轻量 PSD 已保存（'+(blob.size/1e6).toFixed(1)+'MB / 已清理并裁剪）';
  }catch(err){st.textContent='导出失败：'+err.message;}
});
// ---------- 我的表情动作（保存到当前形象） ----------
const EXPR_ACTION_LABELS={click:'点击她时',pat:'摸她时',speak:'她说话时',idle:'待机时'};
function makeExpressionId(){return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);}
function expressionAction(p){
  const list=p&&p.bindings&&Array.isArray(p.bindings.actions)?p.bindings.actions:[];
  return list.find(x=>EXPR_ACTION_LABELS[x])||'click';
}
function renderExpressionLibrary(){
  const box=$('exprList');if(!box)return;
  box.replaceChildren();
  const list=exprDoc&&Array.isArray(exprDoc.presets)?exprDoc.presets:[];
  if(!list.length){const p=document.createElement('p');p.className='section-hint';p.textContent='还没有保存的表情动作。调好表情后，在上面输入名字保存。';box.append(p);return;}
  list.forEach((p)=>{
    const card=document.createElement('div');card.className='expr-card';
    const top=document.createElement('div');top.className='expr-top';
    const name=document.createElement('b');name.className='expr-name';name.textContent=p.name||p.id;name.title=p.name||p.id;
    top.append(name);
    const actions=document.createElement('div');actions.className='expr-actions';
    const mk=(text,title,fn)=>{const b=document.createElement('button');b.type='button';b.className='btn compact';b.textContent=text;if(title)b.title=title;b.addEventListener('click',fn);actions.append(b);return b;};
    mk('应用','把保存的表情动作套到当前预览',()=>applyExpression(p));
    mk('重命名','给这个表情动作换个名字',()=>beginRename(p,name));
    const del=mk('删除','从当前形象的表情动作库删除',()=>{});
    let confirm=false;
    del.addEventListener('click',()=>{
      if(!confirm){confirm=true;del.textContent='确认删除';del.classList.add('danger');setTimeout(()=>{if(confirm){confirm=false;del.textContent='删除';del.classList.remove('danger');}},2600);return;}
      deleteExpression(p);
    });
    top.append(actions);card.append(top);
    const meta=document.createElement('p');meta.className='expr-meta';meta.textContent='用途：'+EXPR_ACTION_LABELS[expressionAction(p)];
    card.append(meta);box.append(card);
  });
}
async function persistExpressionChange(msg){
  try{await persistStudio({quiet:true,saveRig:false});renderExpressionLibrary();if(msg)status(msg+'，已保存到「'+skinName+'」');}
  catch(err){status('保存表情失败：'+err.message,true);}
}
function applyExpression(p){
  if(!layers.length){status('先载入 PSD，再应用表情',true);return;}
  activePreset=null;highlightPresets();
  for(const [k,v] of Object.entries(p.params||{})){
    if(sliderOf[k])setSlider(k,v);
    else if(k in T)T[k]=v;
  }
  Object.assign(cur,T);commitHistory();status('已应用表情「'+(p.name||p.id)+'」');
}
function beginRename(p,nameEl){
  const input=document.createElement('input');input.type='text';input.className='expr-rename';input.maxLength=60;input.value=p.name||p.id;
  nameEl.replaceWith(input);input.focus();input.select();let done=false;
  const finish=(save)=>{if(done)return;done=true;const v=input.value.trim();if(save&&v&&v!==p.name){p.name=v;persistExpressionChange('已重命名');}else renderExpressionLibrary();};
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();finish(true);}else if(e.key==='Escape'){e.preventDefault();finish(false);}});
  input.addEventListener('blur',()=>finish(true));
}
function deleteExpression(p){
  exprDoc.presets=exprDoc.presets.filter(x=>x.id!==p.id);persistExpressionChange('已删除表情');
}
async function saveExpression(){
  const input=$('exprName'),st=$('exprStatus');const name=input.value.trim();
  if(!name){st.textContent='先给表情动作起个名字。';input.focus();return;}
  if(!layers.length){st.textContent='先载入 PSD，再保存表情动作。';return;}
  const action=$('exprAction').value;
  const existing=exprDoc.presets.find(x=>x.name===name);
  const params={};for(const k in T)params[k]=round2(T[k]);
  const rec={
    id:existing?existing.id:makeExpressionId(),name,params,hold:existing?existing.hold:1800,
    bindings:{personas:[],moods:[],actions:[EXPR_ACTION_LABELS[action]?action:'click']},
  };
  if(existing)Object.assign(existing,rec);else exprDoc.presets.push(rec);
  try{
    await persistStudio({quiet:true});
    st.textContent='已保存到「'+skinName+'」的表情动作库。';
    renderExpressionLibrary();
  }catch(err){st.textContent='保存失败：'+err.message;}
}
$('btnSaveExpr').addEventListener('click',saveExpression);
$('exprName').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveExpression();}});

// ---------- settings, history, dirty state ----------
function settingsSnapshot(){
  return {format:RT.SETTINGS_FORMAT,version:RT.SETTINGS_VERSION,app:'桌宠表情设计台 '+APP_VERSION,modelId,modelName,params:{...T},preset:activePreset,
    layers:layers.map(L=>({id:L.id,visible:L.visible,opacity:L.opacity,depth:L.depth})),anchors:JSON.parse(JSON.stringify(anchorOffsets))};
}
function comparableSettings(){const s=settingsSnapshot();delete s.modelName;delete s.app;return JSON.stringify(s);}
function defaultLayerOrder(){return layers.slice().sort((a,b)=>a.z-b.z).map(L=>L.id);}
function applySettings(value,opts={}){
  const data=RT.settings(value,modelId,parameterRanges,layers.map(L=>L.id),DEFAULTS,{anyModel:!!opts.anyModel,anchorLimit:Math.max(CW,CH)});
  activePreset=null;
  for(const [key,n] of Object.entries(data.params)){
    if(sliderOf[key])setSlider(key,n);
    else if(key in T)T[key]=n;
  }
  activePreset=data.preset;highlightPresets();
  Object.assign(cur,T);
  const byId=new Map(layers.map(L=>[L.id,L])),records=new Map(data.layers.map(r=>[r.id,r]));
  layers=RT.mergeLayerOrder(defaultLayerOrder(),data.layers.map(r=>r.id)).map(id=>{
    const L=byId.get(id),r=records.get(id);
    if(r){L.visible=r.visible;L.opacity=r.opacity;L.depth=r.depth;}
    else{L.visible=true;L.opacity=L.defaultOpacity;L.depth=L.defaultDepth;}
    return L;
  });
  anchorOffsets=data.anchors;applyAnchors();
  renderLayerList();invalidate();
  return data;
}
function layerDiffNote(data){const n=data.missingLayers+data.unknownLayers;return n?'（有 '+n+' 个图层和当前 PSD 对不上，已保持初始值）':'';}
function restoreSettings(quiet=false){
  try{
    if(!serverState||!serverState.rig){if(!quiet)status('当前形象还没有保存过调整');return false;}
    const data=applySettings(serverRigToSettings(serverState.rig),{anyModel:true});
    $('utilStatus').textContent='已恢复保存的调整'+layerDiffNote(data);
    if(!quiet){commitHistory();savedSettings=comparableSettings();updateDirty();}
    return true;
  }catch(err){$('utilStatus').textContent='恢复调整失败：'+err.message;return false;}
}
$('btnExportSettings').addEventListener('click',async()=>{
  try{
    const r=await fetch(API+'/pet/studio/export?skin='+encodeURIComponent(SKIN));
    if(!r.ok)throw new Error('HTTP '+r.status);
    download(await r.blob(),baseFileName()+'-studio.json');
    status('设置 JSON 已导出');
  }catch(err){status('导出设置失败：'+err.message,true);}
});
$('btnImportSettings').addEventListener('click',()=>$('settingsInput').click());
async function importSettingsFile(f){
  try{
    if(!layers.length)throw new Error('先载入 PSD');
    if(f.size>1024*1024)throw new Error('设置 JSON 不能超过 1MB');
    const value=JSON.parse(await f.text());
    if(value&&value.schema==='deskpet-studio-settings/v1'){
      const j=await apiJson('/pet/studio/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({skinId:SKIN,settings:value})});
      serverState=j.state;exprDoc=serverState.expressions||exprDoc;renderExpressionLibrary();
      restoreSettings(true);savedSettings=comparableSettings();updateDirty();
      status('设置已导入并保存到「'+skinName+'」');
      return;
    }
    const data=applySettings(value,{anyModel:true});commitHistory();
    status('设置已载入'+layerDiffNote(data));
  }catch(err){status('导入设置失败：'+err.message,true);}
}
$('settingsInput').addEventListener('change',ev=>{const f=ev.target.files[0];ev.target.value='';if(f)importSettingsFile(f);});

const history=RT.createHistory(150);
let savedSettings='',unsaved=false;
function historySnapshot(){
  const p={};for(const k in T)p[k]=round2(T[k]);
  return JSON.stringify({p,preset:activePreset,a:anchorOffsets,l:layers.map(L=>[L.id,L.visible,round2(L.opacity),round2(L.depth)])});
}
function commitHistory(){
  if(!layers.length)return;
  history.push(historySnapshot());updateHistoryButtons();
  /* 🔴 2026-11-07：以前这里**不更新脏状态** ⇒ 移动图层/改透明度后
   *   unsaved 一直是 false ⇒ 「保存调整」永远是灰的、关窗口也不警告
   *   ⇒ 主人以为存上了，其实全丢了。 */
  updateDirty();
}
function restoreHistory(snap,label){
  if(!snap)return;
  const s=JSON.parse(snap);
  for(const k in s.p)setSlider(k,s.p[k]);
  activePreset=s.preset;highlightPresets();
  anchorOffsets=s.a||{};applyAnchors();
  const byId=new Map(layers.map(L=>[L.id,L]));
  layers=s.l.map(([id,visible,opacity,depth])=>Object.assign(byId.get(id),{visible,opacity,depth}));
  renderLayerList();invalidate();updateHistoryButtons();
  status(label);
}
function undo(){if(history.canUndo)restoreHistory(history.undo(),'已撤销');}
function redo(){if(history.canRedo)restoreHistory(history.redo(),'已重做');}
function updateHistoryButtons(){$('btnUndo').disabled=!history.canUndo;$('btnRedo').disabled=!history.canRedo;}
$('btnUndo').addEventListener('click',undo);$('btnRedo').addEventListener('click',redo);
function updateDirty(){
  unsaved=!!layers.length&&comparableSettings()!==savedSettings;
  /* 有改动才让「保存调整」可点 —— 没改动点了也不该有反应。 */
  const b=$('btnSaveRig');if(b)b.disabled=!unsaved;
}
$('btnSaveRig').addEventListener('click',saveRigOnly);
$('btnUseSkin').addEventListener('click',async()=>{
  try{
    await apiJson('/pet/skin/use',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:SKIN})});
    status('换好了 —— 她现在穿的是「'+skinName+'」');
    await refreshActiveSkinHint();
  }catch(err){status('换形象失败：'+err.message,true);}
});
/* Ctrl+S 直接存调整（跟大多数编辑器一致；主人不用去找按钮）。 */
window.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&String(e.key||'').toLowerCase()==='s'){e.preventDefault();saveRigOnly();}
});
window.addEventListener('beforeunload',e=>{if(unsaved){e.preventDefault();e.returnValue='';}});

// ---------- dialogs (README) ----------
function mdToHtml(md){
  const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const inline=s=>esc(s)
    .replace(/\*\*(.+?)\*\*/g,'<b>$1</b>')
    .replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g,(_,text,url)=>/^(https?:\/\/|#)/i.test(url)||/^[\w\-./]+\.md(#[\w-]*)?$/.test(url)?'<a href="'+url+'" target="_blank" rel="noopener">'+text+'</a>':text);
  const lines=md.split(/\r?\n/);
  let html='',inCode=false,list=null,inTable=false;
  const closeList=()=>{if(list){html+='</'+list+'>';list=null;}};
  for(const l of lines){
    if(l.startsWith('```')){closeList();html+=inCode?'</code></pre>':'<pre><code>';inCode=!inCode;continue;}
    if(inCode){html+=esc(l)+'\n';continue;}
    if(/^\|/.test(l.trim())){
      closeList();
      if(/^\|[\s\-|:]+\|?$/.test(l.trim()))continue;
      const cells=l.trim().split('|').slice(1,-1).map(c=>inline(c.trim()));
      if(!inTable){html+='<table><tr>'+cells.map(c=>'<th>'+c+'</th>').join('')+'</tr>';inTable=true;}
      else html+='<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
      continue;
    }else if(inTable){html+='</table>';inTable=false;}
    const ul=/^\s*[-*] /.test(l),ol=/^\s*\d+\. /.test(l);
    if(ul||ol){const tag=ul?'ul':'ol';if(list!==tag){closeList();html+='<'+tag+'>';list=tag;}
      html+='<li>'+inline(l.replace(/^\s*([-*]|\d+\.) /,''))+'</li>';continue;}
    closeList();
    const h=l.match(/^(#{1,4}) (.*)/);
    if(h){html+='<h'+h[1].length+'>'+inline(h[2])+'</h'+h[1].length+'>';continue;}
    if(/^> /.test(l)){html+='<blockquote>'+inline(l.slice(2))+'</blockquote>';continue;}
    if(l.trim()!=='')html+='<p>'+inline(l)+'</p>';
  }
  if(inCode)html+='</code></pre>';closeList();if(inTable)html+='</table>';
  return html;
}
let dialogFocus=null;
function openDialog(id,focusId){
  dialogFocus=document.activeElement;$(id).classList.add('show');$(focusId).focus();
}
function closeDialog(){
  const open=document.querySelector('.overlay-dialog.show');if(!open)return;
  open.classList.remove('show');dialogFocus?.focus?.();
}
let readmeLoaded=false;
const README_CN=`# 使用说明

## 1. 当前形象

页面会自动载入你从形象卡打开的那个形象。标题栏和保存区都会显示它的名字。

## 2. 调整表情

- 拖动空白处平移，滚轮缩放，双击恢复整体显示。
- 右侧每个参数都可以拖滑块，也可以直接输入数字；双击参数恢复默认值。
- 点「编辑锚点」后，可以直接拖动脸上的圆点修正眼睛、嘴巴、脖子、胸口的位置。
- 图层可以拖动缩略图排序，也可以点 ↑↓；点 ▸ 调整透明度和深度。

## 3. 保存表情动作

1. 先把表情或姿势调好。
2. 在「我的表情动作」里输入名字，比如「开心」。
3. 选择用途：点击她时、摸她时、她说话时、待机时。
4. 点「保存表情动作」。

保存位置会显示当前形象的名字。刷新或重开插件后仍然保留。已保存的项目可以应用、重命名、删除。

## 4. 高级工具

- 导出设置 JSON：备份当前形象的全部设置。
- 导入设置 JSON：恢复备份或换电脑迁移。
- 保存轻量 PSD：另存一份更小的 PSD 工作文件。`;
async function openReadme(){
  openDialog('readmeOverlay','readmeClose');
  if(readmeLoaded)return;
  $('readmeBody').innerHTML=mdToHtml(README_CN);readmeLoaded=true;
}
$('btnReadme').addEventListener('click',openReadme);
$('readmeClose').addEventListener('click',closeDialog);
document.querySelectorAll('.overlay-dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d)closeDialog();}));

// ---------- layer list ----------
const expandedLayers=new Set();let dragLayerIndex=-1;
function layerRole(L){
  const parts=[];
  const role=window.Rigger.roleLabel?window.Rigger.roleLabel(L.bn):null;
  parts.push(role||(L.unknown?'未分类 → '+(L.group==='head'?'头':'身体')+'跟随':L.bn));
  if(L.side)parts.push(L.side==='L'?'左':'右');
  if(L.strands&&L.strands.length)parts.push((L.phys==='sway'?'摆动':'发束')+L.strands.length);
  if(L.synthetic)parts.push('自动生成');
  return parts.join(' · ');
}
function moveLayer(from,to){
  if(from===to||from<0||to<0||from>=layers.length||to>=layers.length)return;
  const [L]=layers.splice(from,1);layers.splice(to,0,L);
  renderLayerList();invalidate();commitHistory();
}
function renderLayerList(){
  const container=$('layers');container.replaceChildren();
  layers.forEach((L,i)=>{
    const card=document.createElement('div');card.className='layer-card';card.classList.toggle('is-hidden',!L.visible);card.dataset.index=i;
    const top=document.createElement('div');top.className='layer-top';
    const thumb=document.createElement('img');thumb.className='layer-thumb';thumb.alt='';thumb.draggable=true;thumb.title='拖动排序';
    if(L.thumb)thumb.src=L.thumb;
    thumb.addEventListener('dragstart',e=>{dragLayerIndex=i;card.classList.add('dragging');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/x-anime25d-layer',String(i));});
    thumb.addEventListener('dragend',()=>{dragLayerIndex=-1;card.classList.remove('dragging');container.querySelectorAll('.drag-over').forEach(c=>c.classList.remove('drag-over'));});
    card.addEventListener('dragover',e=>{if(dragLayerIndex<0)return;e.preventDefault();card.classList.add('drag-over');});
    card.addEventListener('dragleave',()=>card.classList.remove('drag-over'));
    card.addEventListener('drop',e=>{if(dragLayerIndex<0)return;e.preventDefault();e.stopPropagation();moveLayer(dragLayerIndex,i);});
    const visible=document.createElement('input');visible.type='checkbox';visible.checked=L.visible;visible.setAttribute('aria-label',(L.source||L.name)+'显示');
    visible.addEventListener('change',()=>{L.visible=visible.checked;card.classList.toggle('is-hidden',!L.visible);invalidate();commitHistory();});
    const text=document.createElement('div');text.className='layer-text';
    const name=document.createElement('span');name.className='layer-name';name.textContent=L.source||L.name;name.title=(L.source||L.name)+(L.source&&L.source!==L.name?' → '+L.name:'');
    const role=document.createElement('span');role.className='layer-role';role.classList.toggle('unknown',!!L.unknown);role.textContent=layerRole(L);
    text.append(name,role);
    top.append(thumb,visible,text);
    for(const d of [-1,1]){
      const b=document.createElement('button');b.type='button';b.className='ord';b.textContent=d<0?'↑':'↓';
      b.setAttribute('aria-label',(L.source||L.name)+(d<0?'移到后层':'移到前层'));b.disabled=i+d<0||i+d>=layers.length;
      b.addEventListener('click',()=>{moveLayer(i,i+d);container.children[i+d]?.querySelector(d<0?'.ord':'.ord:nth-of-type(2)')?.focus();});
      top.append(b);
    }
    const more=document.createElement('button');more.type='button';more.className='more';
    const open=expandedLayers.has(L.id);more.textContent=open?'▾':'▸';more.setAttribute('aria-expanded',String(open));more.setAttribute('aria-label',(L.source||L.name)+'的详情');
    top.append(more);card.append(top);
    const details=document.createElement('div');details.className='layer-details';details.hidden=!open;
    more.addEventListener('click',()=>{const now=!expandedLayers.has(L.id);if(now)expandedLayers.add(L.id);else expandedLayers.delete(L.id);details.hidden=!now;more.textContent=now?'▾':'▸';more.setAttribute('aria-expanded',String(now));});
    for(const [key,label,max] of [['opacity','不透明度',1],['depth','深度',2]]){
      const row=document.createElement('div');row.className='row';const caption=document.createElement('label');caption.textContent=label;
      const range=document.createElement('input');range.type='range';range.min='0';range.max=String(max);range.step='0.01';range.value=L[key];range.id='layer-'+i+'-'+key;caption.htmlFor=range.id;range.setAttribute('aria-label',(L.source||L.name)+'的'+label);
      const value=document.createElement('input');value.type='number';value.min='0';value.max=String(max);value.step='0.01';value.value=L[key];value.setAttribute('aria-label',(L.source||L.name)+'的'+label+'的数值');
      range.addEventListener('input',()=>{L[key]=Number(range.value);value.value=range.value;invalidate();});
      range.addEventListener('change',commitHistory);
      value.addEventListener('input',()=>{if(value.value!==''&&Number.isFinite(value.valueAsNumber)){L[key]=RT.clamp(value.valueAsNumber,0,max);range.value=L[key];invalidate();}});
      value.addEventListener('change',()=>{if(value.value!==''&&Number.isFinite(value.valueAsNumber))L[key]=RT.clamp(value.valueAsNumber,0,max);range.value=L[key];value.value=L[key];invalidate();commitHistory();});
      row.append(caption,range,value);details.append(row);
    }
    card.append(details);
    card.addEventListener('mouseenter',()=>{highlightLayer=L.id;renderOverlay();});
    card.addEventListener('mouseleave',()=>{if(highlightLayer===L.id){highlightLayer=null;renderOverlay();}});
    container.append(card);
  });
  if(!layers.length){const p=document.createElement('p');p.className='section-hint';p.textContent='载入 PSD 后显示';container.append(p);}
}

// ---------- preview: fit, zoom & pan ----------
const stage=$('stage'),vp=$('viewport'),view={z:1,x:0,y:0};let fitScale=1,baseLeft=0,baseTop=0;
function fit(){
  const W=stage.clientWidth,H=stage.clientHeight;
  fitScale=Math.max(1e-3,Math.min(W/CW,H/CH));
  const w=CW*fitScale,h=CH*fitScale;baseLeft=(W-w)/2;baseTop=(H-h)/2;
  vp.style.width=w+'px';vp.style.height=h+'px';applyView();
}
function applyView(){
  vp.style.transform='translate('+(baseLeft+view.x)+'px,'+(baseTop+view.y)+'px) scale('+view.z+')';
  const isFit=view.z===1&&!view.x&&!view.y;
  $('btnZoom').textContent=isFit?'全体':Math.round(fitScale*view.z*100)+'%';
  renderOverlay();
}
function resetView(){view.z=1;view.x=0;view.y=0;applyView();}
function zoomAt(factor,cx,cy){
  const z2=clamp(view.z*factor,0.5,16);
  const lx=(cx-baseLeft-view.x)/view.z,ly=(cy-baseTop-view.y)/view.z;
  view.x=cx-baseLeft-z2*lx;view.y=cy-baseTop-z2*ly;view.z=z2;applyView();
}
window.addEventListener('resize',fit);
if(typeof ResizeObserver!=='undefined')new ResizeObserver(fit).observe(stage);
$('btnZoom').addEventListener('click',resetView);
const pointers=new Map();let pinch=null;
function stagePoint(e){const r=stage.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
function panTarget(e){return layers.length&&!e.target.closest('#drop,#stageTools,#overlay .handle,button');}
stage.addEventListener('wheel',e=>{
    if(!layers.length||e.target.closest('#drop'))return;
    e.preventDefault();const p=stagePoint(e),dy=e.deltaMode===1?e.deltaY*16:e.deltaY;
    zoomAt(Math.exp(-dy*0.0015),p.x,p.y);
  },{passive:false});
  stage.addEventListener('pointerdown',e=>{
    if(!panTarget(e)||(e.pointerType==='mouse'&&e.button!==0&&e.button!==1))return;
    stage.setPointerCapture(e.pointerId);pointers.set(e.pointerId,stagePoint(e));
    if(pointers.size===2){const [a,b]=[...pointers.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),m:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}};}
    stage.classList.add('panning');
  });
  stage.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const prev=pointers.get(e.pointerId),p=stagePoint(e);pointers.set(e.pointerId,p);
    if(pointers.size===1){view.x+=p.x-prev.x;view.y+=p.y-prev.y;applyView();}
    else if(pointers.size===2&&pinch){
      const [a,b]=[...pointers.values()],d=Math.hypot(a.x-b.x,a.y-b.y),m={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
      view.x+=m.x-pinch.m.x;view.y+=m.y-pinch.m.y;zoomAt(d/Math.max(1,pinch.d),m.x,m.y);pinch={d,m};
    }
  });
  const endPointer=e=>{pointers.delete(e.pointerId);if(pointers.size<2)pinch=null;if(!pointers.size)stage.classList.remove('panning');};
  stage.addEventListener('pointerup',endPointer);stage.addEventListener('pointercancel',endPointer);
  stage.addEventListener('dblclick',e=>{if(panTarget(e))resetView();});

// ---------- overlay: anchors & layer highlight ----------
const overlay=$('overlay'),SVG_NS='http://www.w3.org/2000/svg';
function svg(tag,attrs){const el=document.createElementNS(SVG_NS,tag);for(const k in attrs)el.setAttribute(k,attrs[k]);return el;}
function anchorHandles(){
  const out=[];if(!A)return out;
  out.push({key:'face',label:'脸的中心',x:A.face.cx,y:A.face.cy,axes:['dx','dy']});
  for(const s of ['L','R']){
    const e=A['eye'+s];if(!e)continue;const name=s==='L'?'左眼':'右眼';
    out.push({key:'eye'+s,label:name,x:e.icx,y:e.icy,axes:['dx','dy'],place:'above'});
    out.push({key:'eye'+s+'Close',label:name+' 闭眼位置',x:s==='L'?e.x0-4:e.x1+4,y:e.closeY,axes:['dy'],cls:'close',guide:[e.x0,e.x1],place:s==='L'?'left':'right'});
  }
  out.push({key:'mouth',label:'嘴',x:A.mouth.cx,y:A.mouth.cy,axes:['dx','dy']});
  out.push({key:'neck',label:'脖子旋转轴',x:NP.cx,y:NP.cy,axes:['dx','dy']});
  if(layers.some(L=>L.bn==='topwear'))out.push({key:'chest',label:'胸',x:CHEST.cx,y:CHEST.cy+T.bustY*70*FS,axes:['dx','dy'],cls:'chest'});
  return out;
}
let dragAnchor=null;
function psdPerPx(){const r=overlay.getBoundingClientRect();return r.width>0?CW/r.width:1;}
function renderOverlay(){
  overlay.replaceChildren();
  if(!layers.length)return;
  const u=psdPerPx();
  // Sizes are given in PSD units per screen pixel so handles stay the same size at any zoom.
  if(highlightLayer){const L=layers.find(x=>x.id===highlightLayer);if(L)overlay.append(svg('rect',{class:'layer-box',x:L.x,y:L.y,width:L.w,height:L.h,'stroke-width':1.5*u}));}
  if(!anchorMode)return;
  for(const h of anchorHandles()){
    if(h.guide)overlay.append(svg('line',{class:'guide',x1:h.guide[0],x2:h.guide[1],y1:h.y,y2:h.y,'stroke-width':u,'stroke-dasharray':4*u+' '+4*u}));
    const g=svg('g',{class:'handle'+(h.cls?' '+h.cls:''),tabindex:'0',role:'button','aria-label':h.label+'（拖动或方向键移动）','data-key':h.key});
    if(dragAnchor&&dragAnchor.key===h.key)g.classList.add('dragging');
    g.append(svg('circle',{cx:h.x,cy:h.y,r:7*u,'stroke-width':2*u}));
    const place=h.place||'right';
    const tx=svg('text',{x:place==='left'?h.x-11*u:place==='above'?h.x:h.x+11*u,y:place==='above'?h.y-12*u:h.y+4*u,'font-size':12*u,'stroke-width':3*u,
      'text-anchor':place==='left'?'end':place==='above'?'middle':'start'});
    tx.textContent=h.label;g.append(tx);
    g.addEventListener('pointerdown',e=>startAnchorDrag(e,h));
    g.addEventListener('keydown',e=>nudgeAnchor(e,h));
    overlay.append(g);
  }
}
function toPsd(e){const r=overlay.getBoundingClientRect();return {x:(e.clientX-r.left)/r.width*CW,y:(e.clientY-r.top)/r.height*CH};}
function startAnchorDrag(e,h){
  if(e.button!==undefined&&e.button!==0)return;
  e.preventDefault();e.stopPropagation();
  const id=e.pointerId,start=toPsd(e),base=Object.assign({dx:0,dy:0},anchorOffsets[h.key]);
  dragAnchor={key:h.key};
  if(h.cls==='close')anchorPreview=h.key.slice(3,4);
  // Handles are re-created on every move, so follow the pointer on window.
  const move=ev=>{
    if(ev.pointerId!==id)return;
    const p=toPsd(ev),o={};
    if(h.axes.includes('dx'))o.dx=Math.round(base.dx+p.x-start.x);
    if(h.axes.includes('dy'))o.dy=Math.round(base.dy+p.y-start.y);
    setAnchorOffset(h.key,o);
  };
  const up=ev=>{
    if(ev.pointerId!==id)return;
    window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);
    dragAnchor=null;anchorPreview=null;commitHistory();renderOverlay();invalidate();
    overlay.querySelector('[data-key="'+h.key+'"]')?.focus({preventScroll:true});
  };
  window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
}
function setAnchorOffset(key,o){
  const clean=RT.anchors({[key]:o},Math.max(CW,CH));
  if(clean[key])anchorOffsets[key]=clean[key];else delete anchorOffsets[key];
  applyAnchors();
}
function nudgeAnchor(e,h){
  const step=e.shiftKey?10:1,d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key];
  if(!d)return;
  e.preventDefault();e.stopPropagation();
  const o=Object.assign({dx:0,dy:0},anchorOffsets[h.key]);
  if(h.axes.includes('dx'))o.dx+=d[0];if(h.axes.includes('dy'))o.dy+=d[1];
  if(!h.axes.includes('dx'))delete o.dx;
  setAnchorOffset(h.key,o);commitHistory();
  overlay.querySelector('[data-key="'+h.key+'"]')?.focus();
}
function setAnchorMode(on){
  on=!!on&&layers.length>0;
  if(anchorMode===on)return;
  anchorMode=on;anchorPreview=null;
  for(const id of ['btnAnchorMode','btnAnchorMode2'])$(id).setAttribute('aria-pressed',String(on));
  $('anchorHint').hidden=!on;
  if(!on)Object.assign(cur,T);
  renderOverlay();invalidate();
  if(on)status('锚点编辑中 — 保持静止来调整基准点');
}
$('btnAnchorMode').addEventListener('click',()=>setAnchorMode(!anchorMode));
$('btnAnchorMode2').addEventListener('click',()=>setAnchorMode(!anchorMode));
$('btnResetAnchors').addEventListener('click',()=>{anchorOffsets={};applyAnchors();commitHistory();status('锚点已恢复自动识别的位置');});

// ---------- mouse follow ----------
const mouse={x:0,y:0,in:false};
cv.addEventListener('mousemove',e=>{const p=MC?MC.mouseFromEvent(e,cv.getBoundingClientRect()):{x:0,y:0};mouse.x=p.x;mouse.y=p.y;mouse.in=true;});
cv.addEventListener('mouseleave',()=>mouse.in=false);

// ---------- animation ----------
let blinkT=-1,blinkVariant=1,blinkBounceStarted=false,irisBounceT=-1,nextBlink=performance.now()+1800;
const rnd={ax:0,ay:0,az:0,bd:0,ex:0,ey:0};let nextRnd=0;
let talkOn=false,talkV=0,talkTgt=0,nextTalkState=0,nextSyl=0;

function fadeAlpha(L,e,alt){
  if(!L.fade)return 1;
  if(L.fade==='eyeOpen'){const v=L.side==='L'?e.eyeOpenL:e.eyeOpenR;return smooth((v-(0.10+e.eyeEase*0.45))/0.15);}
  if(L.fade==='eyeClose'||L.fade==='eyeClose2'){
    const alternate=blinkVariant===2&&alt[L.side];
    if((L.fade==='eyeClose2')!==alternate)return 0;
    const v=L.side==='L'?e.eyeOpenL:e.eyeOpenR;return 1-smooth((v-(0.10+e.eyeEase*0.45))/0.15);
  }
  if(L.fade==='mouthOpen')return smooth((e.mouthOpen-(0.05+e.mouthEase*0.35))/0.12);
  if(L.fade==='mouthClose')return 1-smooth((e.mouthOpen-(0.05+e.mouthEase*0.35))/0.12);
  return 1;
}
const FRONTISH={'front hair':1,'side hair':1,'ahoge':1};
function deform(L,e){
  const b=L.base,o=L.cur,n=b.length;
  const isHead=L.group==='head';
  const az=e.angleZ*0.07,cz=Math.cos(az),sz=Math.sin(az);
  const ab=e.body*0.028,cb=Math.cos(ab),sb=Math.sin(ab);
  const bn=L.bn,eyeSide=L.side,EA=eyeSide==='L'?A.eyeL:(eyeSide==='R'?A.eyeR:null);
  const vOpen=eyeSide==='L'?e.eyeOpenL:e.eyeOpenR;
  const mo=e.mouthOpen,mHalfW=(A.mouth.x1-A.mouth.x0)/2;
  const nS=L.strands?L.strands.length:0;
  const bcx=L.x+L.w/2,bcy=L.y+L.h/2;
  const kind=L.phys==='sway'?'acc':FRONTISH[bn]?'fh':'bh';
  const physOn=nS&&auto.phys&&L.su;
  const ampK=kind==='acc'?e.accAmp*1.4:kind==='fh'?e.fhAmp:e.physAmp;
  const softK=kind==='acc'?0.8:kind==='fh'?e.fhSoft:e.soft;
  const powA=kind==='acc'?1.2:kind==='fh'?1.8:2.1;
  for(let k=0;k<n;k+=2){
    let x=b[k],y=b[k+1];
    const vi=k>>1;
    // --- closed-eye / mouth scale ---
    if(EA&&(bn==='eye_close'||bn==='eye_close2')){
      const sE=eyeSide==='L'?e.eyeScaleL:e.eyeScaleR;
      if(sE!==1){const cxE=(EA.x0+EA.x1)/2,cyE=(EA.y0+EA.y1)/2;x=cxE+(x-cxE)*sE;y=cyE+(y-cyE)*sE;}
    }
    if(bn==='mouth_open'||bn==='mouth_close'){
      const sM=e.mouthScale;
      if(sM!==1){x=A.mouth.cx+(x-A.mouth.cx)*sM;y=A.mouth.cy+(y-A.mouth.cy)*sM;}
    }
    // --- local features ---
    if(L.fade==='eyeOpen'&&EA){
      if(bn==='irides'){
        const isc=e.irisScale,ibx=e.irisBounceX||1,iby=e.irisBounceY||1;
        x=EA.icx+(x-EA.icx)*isc*ibx;y=EA.icy+(y-EA.icy)*isc*iby;
        x+=e.eyeX*11*FS;y+=e.eyeY*6*FS;
        const tl=smooth((0.32-vOpen)/0.32);   // iris stays round until nearly closed
        y=EA.closeY+(y-EA.closeY)*(1-0.80*tl);
      }else{
        y=EA.closeY+(y-EA.closeY)*(1-0.85*(1-vOpen));   // lid compression
      }
    }
    if((L.fade==='eyeClose'||L.fade==='eyeClose2')&&EA){
      y-=vOpen*3;y+=e.eyeCY*14*FS;
      const thE=e.eyeCAng*0.3*(eyeSide==='L'?1:-1);
      if(thE){const ct=Math.cos(thE),st=Math.sin(thE),rx=x-bcx,ry=y-bcy;x=bcx+rx*ct-ry*st;y=bcy+rx*st+ry*ct;}
    }
    if(bn==='eyebrow'){
      y+=(-e.brow*9+(1-vOpen)*3.5)*FS;
      const th=(eyeSide==='L'?(e.browAngL+e.browAngSym):(e.browAngR-e.browAngSym))*0.30;
      if(th){const ct=Math.cos(th),st=Math.sin(th),rx=x-bcx,ry=y-bcy;x=bcx+rx*ct-ry*st;y=bcy+rx*st+ry*ct;}
    }
    if(L.fade==='mouthOpen'){
      y=A.mouth.y0+(y-A.mouth.y0)*(0.5+0.5*mo);
      const q=Math.pow(Math.abs(x-A.mouth.cx)/(mHalfW+4),1.5);
      y-=e.mouthForm*6*FS*(q-0.35);
    }
    if(L.fade==='mouthClose'){
      y+=e.mouthCY*14*FS;
      const thM=e.mouthCAng*0.35;
      if(thM){const ct=Math.cos(thM),st=Math.sin(thM),rx=x-A.mouth.cx,ry=y-A.mouth.cy;x=A.mouth.cx+rx*ct-ry*st;y=A.mouth.cy+rx*st+ry*ct;}
    }
    if(bn==='face'&&y>A.mouth.cy)y+=mo*6*FS*smooth((y-A.mouth.cy)/Math.max(1,A.face.y1-A.mouth.cy));
    // --- head transform ---
    let hw=isHead?1:(L.group==='body'?0.16:0);   // body subtly follows head XYZ
    if(bn==='neck')hw=0.55*smooth((A.neckBottom-y)/Math.max(1,A.neckBottom-A.neckTop));
    if(hw>0){
      const rx=x-NP.cx,ry=y-NP.cy,rx2=rx*cz-ry*sz,ry2=rx*sz+ry*cz;
      x+=(rx2-rx)*hw;y+=(ry2-ry)*hw;
      const dd=L.depth;
      x+=hw*FS*(e.angleX*(14+40*(dd-1))+e.angleX*(NP.cy-y)*0.028);
      y+=hw*FS*(-e.angleY*(9+30*(dd-1))-e.angleY*(dd-1)*(y-FC.y)*0.05);
    }
    // --- breathing ---
    y-=(L.group==='body'?e.breath*2.0:e.breathHead*1.6)*FS;
    if(bn==='topwear'&&y<CHEST.cy)y-=e.breath*2.2*FS*smooth((CHEST.cy-y)/(CHEST.ry*2));   // shoulders rise
    if(bn==='topwear')x=NP.cx+(x-NP.cx)*(1+e.breath*0.003);
    // --- bust jiggle ---
    if(bn==='topwear'){
      const gx=(x-CHEST.cx)/CHEST.rx,gy=(y-(CHEST.cy+e.bustY*70*FS))/CHEST.ry;
      y+=bounce.dy*e.bust*Math.exp(-gx*gx-gy*gy);
    }
    // --- arms ---
    if(bn==='handwear'){
      const w=smooth((y-L.y)/L.h*1.15);
      y-=e.armY*30*FS*w;y+=e.armPos*40*FS;x+=e.armY*6*FS*w*(x<NP.cx?1:-1);
    }
    // --- bang blocks ---
    if(L.bw){const m=Math.pow(L.su[vi],1.4)*22*FS;x+=(e.bangL*L.bw[vi*3]+e.bangC*L.bw[vi*3+1]+e.bangR*L.bw[vi*3+2])*m;}
    // --- strand physics: stiff root, fluffy tips (front hair / accessories have their own params) ---
    if(physOn){
      const u=kind==='fh'?Math.min(1,L.su[vi]*1.6):L.su[vi];
      const amp=Math.pow(u,powA)*ampK,softMix=Math.min(1,Math.pow(u,1.2)*softK);
      let dx=0;
      for(let s=0;s<nS;s++){const w=L.sw[vi*nS+s];if(w<0.001)continue;const sp=L.spr[s];dx+=w*(sp.stiff.dx*(1-softMix)+sp.soft.dx*softMix);}
      x+=dx*amp;y+=Math.abs(dx)*amp*0.12;
    }
    o[k]=x;o[k+1]=y;
  }
  // --- body rotation (around bottom center) ---
  if(Math.abs(ab)>1e-4){
    for(let k=0;k<n;k+=2){const rx=o[k]-BP.cx,ry=o[k+1]-BP.cy;o[k]=BP.cx+rx*cb-ry*sb;o[k+1]=BP.cy+rx*sb+ry*cb;}
  }
}
function updateSprings(e,t,dt,wind){
  const headDX=(e.angleX*14+e.angleZ*0.07*(NP.cy-FC.y))*FS;
  const bodyDX=e.body*0.028*(BP.cy-NP.cy)*0.35+e.angleX*14*0.16*FS;
  for(const L of layers){
    if(!L.spr)continue;
    const base=L.group==='head'?headDX:bodyDX,windScale=L.phys==='sway'&&L.group!=='head'?2.5:1;
    for(const sp of L.spr){
      const w=wind?(1.8*Math.sin(t*0.8+sp.phase)+1.0*Math.sin(t*1.9+sp.phase*2.3))*windScale:0;
      const txv=base+w*FS;
      RT.spring(sp.stiff,txv,70,9,dt);sp.stiff.dx=-(sp.stiff.x-txv)*2.2;
      RT.spring(sp.soft,txv,16,1.3,dt);sp.soft.dx=-(sp.soft.x-txv)*3.0;
    }
  }
  const bustTgt=(e.breath*3.0-e.angleY*6.0+e.body*4.0)*FS;
  RT.spring(bounce,bustTgt,140,4.2,dt);bounce.dy=-(bounce.x-bustTgt)*3.0;
}
// Still pose used while editing anchors: handles line up with the drawing.
function restPose(dt){
  const e=Object.assign({},T,{angleX:0,angleY:0,angleZ:0,body:0,eyeX:0,eyeY:0,irisBounceX:1,irisBounceY:1,breath:0,breathHead:0});
  if(anchorPreview==='L')e.eyeOpenL=0;if(anchorPreview==='R')e.eyeOpenR=0;
  updateSprings(e,0,dt,false);
  return e;
}
function animate(now,dt){
  if(anchorMode)return restPose(dt);
  const t=now/1000;
  const tgt=Object.assign({},T);
  if(auto.mouse&&mouse.in){tgt.angleX=clamp(mouse.x*0.9,-1,1);tgt.angleY=clamp(-mouse.y*0.7,-1,1);tgt.eyeX=clamp(mouse.x*1.2,-1,1);tgt.eyeY=clamp(-mouse.y*0.8,-1,1);}
  if(auto.idle){
    if(MC)MC.idleTargets(tgt,t);
    else{tgt.angleX+=0.13*Math.sin(t*0.42)+0.05*Math.sin(t*1.13);tgt.angleY+=0.08*Math.sin(t*0.31+1.7);tgt.angleZ+=0.07*Math.sin(t*0.23+0.5);tgt.body+=0.10*Math.sin(t*0.19+2.1);}
  }
  if(auto.rand){
    if(now>nextRnd){nextRnd=now+1400+Math.random()*2600;
      rnd.ax=(Math.random()*2-1)*0.55;rnd.ay=(Math.random()*2-1)*0.40;rnd.az=(Math.random()*2-1)*0.35;
      rnd.bd=(Math.random()*2-1)*0.30;rnd.ex=(Math.random()*2-1)*0.60;rnd.ey=(Math.random()*2-1)*0.35;}
    tgt.angleX=clamp(tgt.angleX+rnd.ax,-1,1);tgt.angleY=clamp(tgt.angleY+rnd.ay,-1,1);
    tgt.angleZ=clamp(tgt.angleZ+rnd.az,-1,1);tgt.body=clamp(tgt.body+rnd.bd,-1,1);
    tgt.eyeX=clamp(tgt.eyeX+rnd.ex,-1,1);tgt.eyeY=clamp(tgt.eyeY+rnd.ey,-1,1);
  }
  if(auto.talk&&!activePreset){
    if(now>nextTalkState){talkOn=!talkOn;nextTalkState=now+(talkOn?1200+Math.random()*2200:600+Math.random()*1800);}
    if(talkOn&&now>nextSyl){nextSyl=now+70+Math.random()*110;talkTgt=Math.random()<0.25?0.04:0.25+Math.random()*0.75;}
    if(!talkOn)talkTgt=0;
    talkV+=(talkTgt-talkV)*Math.min(1,dt*22);
    tgt.mouthOpen=Math.max(tgt.mouthOpen,talkV);
  }
  if(auto.blink&&!activePreset){
    if(blinkT<0&&now>nextBlink){blinkT=0;blinkBounceStarted=false;blinkVariant=hasEyeClose2&&Math.random()<0.2?2:1;nextBlink=now+1600+Math.random()*3800;if(Math.random()<0.18)nextBlink=now+280;}
    if(blinkT>=0){blinkT+=dt;
      const d=blinkT,hold=blinkVariant===2?3.4:0.34;let v;
      if(d<0.08)v=1-d/0.08;else if(d<0.08+hold)v=0;else if(d<0.24+hold){
        v=(d-0.08-hold)/0.16;
        if(!blinkBounceStarted&&v>0.12){blinkBounceStarted=true;irisBounceT=0;}
      }else{v=1;blinkT=-1;}
      tgt.eyeOpenL=Math.min(tgt.eyeOpenL,v);tgt.eyeOpenR=Math.min(tgt.eyeOpenR,v);
    }
  }
  if(irisBounceT>=0){irisBounceT+=dt;if(irisBounceT>0.52)irisBounceT=-1;}
  const kSmooth=1-Math.exp(-dt*14);
  for(const k in cur){tgt[k]=RT.clamp(tgt[k],...(parameterRanges[k]||PARAM_RANGES_FALLBACK[k]||[-4,4]));cur[k]+=(tgt[k]-cur[k])*kSmooth;}
  const e=Object.assign({},cur);
  e.irisBounceX=1;e.irisBounceY=1;
  if(irisBounceT>=0){
    const p=irisBounceT/0.52,damp=Math.exp(-2.2*p);
    const scale=1+0.18*Math.sin(p*Math.PI*4.0)*damp,squash=0.10*Math.sin(p*Math.PI*4.0+Math.PI/2)*damp;
    e.irisBounceX=scale*(1+squash);e.irisBounceY=scale*(1-squash);
  }
  if(MC){const br=MC.breath(t);e.breath=br.breath;e.breathHead=br.breathHead;}
  else{e.breath=0.5+0.5*Math.sin(t*2*Math.PI/3.4);e.breathHead=0.5+0.5*Math.sin(t*2*Math.PI/3.4-0.6);}   // head follows chest with a lag
  updateSprings(e,t,dt,auto.idle);
  return e;
}

// ---------- render loop ----------
function render(e){
  const alt={L:false,R:false};
  for(const L of layers)if(L.fade==='eyeClose2'&&L.side&&L.visible&&L.opacity>0)alt[L.side]=true;
  const items=[],masks=[];
  for(const L of layers){
    const isMask=L.bn==='eyewhite'&&!!L.side;
    const alpha=L.visible?fadeAlpha(L,e,alt)*L.opacity:0;
    if(alpha<0.004&&!isMask)continue;
    deform(L,e);renderer.positions(L,L.cur);
    if(isMask)masks.push({L,side:L.side});
    if(alpha>=0.004)items.push({L,alpha,clip:L.bn==='irides'&&L.side?L.side:null});
  }
  const frame={width:CW,height:CH,background:[0,0,0,0],masks:maskFailed?[]:masks,items};
  try{renderer.draw(frame);}
  catch(err){
    if(maskFailed)throw err;
    maskFailed=true;status(err.message+'（已禁用瞳孔裁剪）',true);
    frame.masks=[];renderer.draw(frame);
  }
}
let maskFailed=false;
let last=performance.now(),simulationTime=last,fpsN=0,fpsT=last;
function tick(now){
  requestAnimationFrame(tick);
  const dt=Math.max(0,Math.min(0.05,(now-last)/1000));last=now;
  if(!layers.length||!A||contextLost)return;
  simulationTime+=dt*1000;lastFrame=animate(simulationTime,dt);dirty=true;
  if(dirty){render(lastFrame);dirty=false;}
  fpsN++;if(now-fpsT>500){$('fps').textContent=Math.round(fpsN*1000/(now-fpsT))+' fps';fpsN=0;fpsT=now;}
}
cv.addEventListener('webglcontextlost',ev=>{ev.preventDefault();contextLost=true;status('渲染暂停，正在等待恢复',true);});
cv.addEventListener('webglcontextrestored',()=>{
  try{
    const saved=currentRig?settingsSnapshot():null;layers=[];renderer.init();contextLost=false;
    if(currentRig){applyRig(currentRig);applySettings(saved);}
    status('渲染已恢复');
  }catch(err){contextLost=true;status('渲染恢复失败，请刷新页面',true);}
});
window.addEventListener('pagehide',()=>{cancelLoad();});

// Read-only diagnostics for automated tests and bug reports.
Object.defineProperty(window,'Anime25D',{value:Object.freeze({version:APP_VERSION,state(){
  return {modelId,modelName,layers:layers.length,anchorMode,activePreset,unsaved,
    anchors:JSON.parse(JSON.stringify(anchorOffsets)),params:Object.assign({},T),auto:Object.assign({},auto),
    view:Object.assign({},view)};
}})});

// ---------- start ----------
(async()=>{
  try{
    await loadSkinContext();
    await loadModel(fetchSource(psdUrlForSkin()),psdNameForSkin(),{restore:true});
  }catch(err){
    dropEl.classList.remove('hidden');
    dropStatus.textContent='载入形象失败：'+err.message;
    status(dropStatus.textContent,true);
  }
})();
requestAnimationFrame(tick);
})();
