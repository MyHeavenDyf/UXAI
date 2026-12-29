export const SANDBOX_SHIM_SCRIPT = `<script data-od-sandbox-shim>(function(){
  function makeStore(){
    var data = {};
    var api = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function(k, v){ data[k] = String(v); },
      removeItem: function(k){ delete data[k]; },
      clear: function(){ data = {}; },
      key: function(i){ return Object.keys(data)[i] || null; }
    };
    Object.defineProperty(api, 'length', { get: function(){ return Object.keys(data).length; } });
    return api;
  }
  function tryShim(name){
    var works = false;
    try { works = !!window[name] && typeof window[name].getItem === 'function'; void window[name].length; }
    catch (_) { works = false; }
    if (works) return;
    try { Object.defineProperty(window, name, { configurable: true, value: makeStore() }); }
    catch (_) { try { window[name] = makeStore(); } catch (__) {} }
  }
  tryShim('localStorage');
  tryShim('sessionStorage');
  document.addEventListener('click', function(e){
    if (!e.target || !(e.target instanceof Element)) return;
    var link = e.target.closest('a[href]');
    if (!link) return;
    var href = link.getAttribute('href');
    if (href === null) return;
    var isAnchor = href.startsWith('#') || href === '';
    if (isAnchor) {
      e.preventDefault();
      if (href === '' || href === '#') {
        window.scrollTo({ top: 0 });
      } else {
        var target = document.getElementById(href.slice(1));
        if (target) target.scrollIntoView({ behavior: 'smooth' });
      }
    } else if (link.getAttribute('target') === '_blank') {
      e.preventDefault();
      var safe = false;
      try {
        var url = new URL(href, location.href);
        safe = url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:';
      } catch (_) {}
      safe && window.open(href, '_blank', 'noopener,noreferrer');
    }
  });
})();</script>`

export const FOCUS_GUARD_SCRIPT = `<script data-od-focus-guard>(function(){
  var lastInputAt = 0;
  function userActivated(){ return Date.now() - lastInputAt < 1000; }
  function markInput(e){ if (e && e.isTrusted) lastInputAt = Date.now(); }
  document.addEventListener('pointerdown', markInput, true);
  document.addEventListener('keydown', markInput, true);
  try {
    var nativeFocus = window.focus && window.focus.bind(window);
    Object.defineProperty(window, 'focus', {
      configurable: true, writable: true,
      value: function(){ if (userActivated() && nativeFocus) return nativeFocus(); }
    });
  } catch (_) {}
  try {
    var nativeElFocus = HTMLElement.prototype.focus;
    Object.defineProperty(HTMLElement.prototype, 'focus', {
      configurable: true, writable: true,
      value: function(opts){ if (userActivated()) return nativeElFocus.call(this, opts); }
    });
  } catch (_) {}
})();</script>`

export function getDeckBridgeScript(initialSlide: number = 0): string {
  return `<script data-od-deck-bridge>(function(){
  var current = ${initialSlide};
  var origDisplay = [];
  function getAllSlides(){
    var byClass = document.querySelectorAll('.slide');
    if (byClass.length > 0) return Array.prototype.slice.call(byClass);
    return [];
  }
  function updateDots(idx){
    var dots = document.querySelectorAll('.dots .dot');
    dots.forEach(function(d, i){ d.classList.toggle('active', i === idx); });
  }
  function updateNum(idx){
    var numEl = document.getElementById('slideNum');
    if (numEl) {
      var slides = getAllSlides();
      numEl.textContent = String(idx + 1).padStart(2, '0') + ' / ' + String(slides.length).padStart(2, '0');
    }
  }
  function showSlide(idx){
    var slides = getAllSlides();
    var total = slides.length;
    if (total === 0) return;
    current = Math.max(0, Math.min(idx, total - 1));
    slides.forEach(function(s, i){
      if (origDisplay[i] === undefined) {
        origDisplay[i] = getComputedStyle(s).display;
      }
      s.style.display = i === current ? origDisplay[i] : 'none';
      s.classList.toggle('active', i === current);
    });
    updateDots(current);
    updateNum(current);
    try {
      window.parent.postMessage({ type: 'od:slide-state', active: current, count: total }, '*');
    } catch (_) {}
  }
  document.addEventListener('keydown', function(e){
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); showSlide(current + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); showSlide(current - 1); }
    if (e.key === 'Home') { e.preventDefault(); e.stopImmediatePropagation(); showSlide(0); }
    if (e.key === 'End') { e.preventDefault(); e.stopImmediatePropagation(); showSlide(getAllSlides().length - 1); }
  }, true);
  document.addEventListener('click', function(e){
    var t = e.target;
    while (t && t !== document) {
      var tag = t.tagName ? t.tagName.toLowerCase() : '';
      var cls = (t.className || '');
      if (cls.indexOf('nav-area') >= 0 || cls.indexOf('nav-arrow') >= 0) {
        var parent = t.parentElement;
        if (parent && parent.classList.contains('prev')) {
          e.preventDefault(); e.stopPropagation(); showSlide(current - 1); return;
        }
        if (parent && parent.classList.contains('next')) {
          e.preventDefault(); e.stopPropagation(); showSlide(current + 1); return;
        }
        if (tag === 'div' && (cls.indexOf('prev') >= 0)) {
          e.preventDefault(); e.stopPropagation(); showSlide(current - 1); return;
        }
        if (tag === 'div' && (cls.indexOf('next') >= 0)) {
          e.preventDefault(); e.stopPropagation(); showSlide(current + 1); return;
        }
      }
      if (cls.indexOf('dot') >= 0) {
        var dots = document.querySelectorAll('.dots .dot');
        for (var i = 0; i < dots.length; i++) {
          if (dots[i] === t || dots[i].contains(t)) {
            e.preventDefault(); e.stopPropagation(); showSlide(i); return;
          }
        }
      }
      t = t.parentElement;
    }
  }, true);
  window.addEventListener('message', function(e){
    if (!e.data || e.data.type !== 'od:slide') return;
    if (e.data.action === 'next') showSlide(current + 1);
    else if (e.data.action === 'prev') showSlide(current - 1);
    else if (e.data.action === 'first') showSlide(0);
    else if (e.data.action === 'last') showSlide(getAllSlides().length - 1);
    else if (e.data.action === 'go' && typeof e.data.index === 'number') showSlide(e.data.index);
  });
  function hijackInternalNav(){
    if (typeof window.navigate === 'function') {
      window.navigate = function(dir){ showSlide(current + dir); };
    }
    if (typeof window.goTo === 'function') {
      window.goTo = function(idx){ showSlide(idx); };
    }
  }
  setTimeout(hijackInternalNav, 10);
  setTimeout(hijackInternalNav, 100);
  setTimeout(hijackInternalNav, 500);
  showSlide(current);
})();</script>`
}

export function getPaletteBridgeScript(initialPalette: string | null): string {
  const initial = initialPalette ? JSON.stringify(String(initialPalette)) : "null"
  return `<script data-od-palette-bridge>(function(){
var PALETTES={
  'coral':{hue:10,satFloor:0.55,mono:false},
  'electric':{hue:262,satFloor:0.55,mono:false},
  'acid-forest':{hue:142,satFloor:0.55,mono:false},
  'risograph':{hue:349,satFloor:0.60,mono:false},
  'mono-noir':{hue:0,satFloor:0,mono:true}
};
var current=${initial};
var ATTR='data-od-palette-fix';
var SAVED='__odPaletteSaved__';
var MIN_SAT=0.08;
var WALK_LIMIT=12000;
function parseRgb(s){
  var m=s.match(/^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/);
  if(m) return{r:+m[1],g:+m[2],b:+m[3]};
  var hx=s.replace(/^#/,'');
  if(hx.length===3) hx=hx[0]+hx[0]+hx[1]+hx[1]+hx[2]+hx[2];
  if(hx.length===6) return{r:parseInt(hx.slice(0,2),16),g:parseInt(hx.slice(2,4),16),b:parseInt(hx.slice(4,6),16)};
  return null;
}
function rgbToHsl(r,g,b){
  r/=255;g/=255;b/=255;
  var mx=Math.max(r,g,b),mn=Math.min(r,g,b);
  var h,s,l=(mx+mn)/2;
  if(mx===mn){h=s=0;}else{
    var d=mx-mn;
    s=l>0.5?d/(2-mx-mn):d/(mx+mn);
    if(mx===r)h=((g-b)/d+(g<b?6:0))/6;
    else if(mx===g)h=((b-r)/d+2)/6;
    else h=((r-g)/d+4)/6;
  }
  return{h:h*360,s:s,l:l};
}
function h2r(p,q,t){if(t<0)t+=1;if(t>1)t-=1;if(t<1/6)return p+(q-p)*6*t;if(t<1/2)return q;if(t<2/3)return p+(q-p)*(2/3-t)*6;return p;}
function hslToRgb(h,s,l){
  h/=360;if(s===0)return{r:Math.round(l*255),g:Math.round(l*255),b:Math.round(l*255)};
  var q=l<0.5?l*(1+s):l+s-l*s;var p=2*l-q;
  return{r:Math.round(h2r(p,q,h+1/3)*255),g:Math.round(h2r(p,q,h)*255),b:Math.round(h2r(p,q,h-1/3)*255)};
}
function rgbStr(r,g,b){return'rgb('+r+','+g+','+b+')';}
function chromatic(c){
  if(!c)return null;
  var hsl=rgbToHsl(c.r,c.g,c.b);
  if(hsl.s<MIN_SAT||hsl.l<0.04||hsl.l>0.98)return null;
  return hsl;
}
function shift(hsl,pal){
  if(pal.mono)return rgbStr.apply(null,[hsl.l,hsl.l,hsl.l].map(function(v){return Math.round(v*255);}));
  var sat=Math.max(hsl.s,pal.satFloor*0.7);
  var rgb=hslToRgb(pal.hue,sat,hsl.l);
  return rgbStr(rgb.r,rgb.g,rgb.b);
}
function save(el,prop){
  var s=el[SAVED];if(!s){s={};el[SAVED]=s;el.setAttribute(ATTR,'1');}
  if(!(prop in s))s[prop]=el.style.getPropertyValue(prop);
}
function restoreEl(el){
  var s=el[SAVED];if(!s)return;
  for(var k in s)el.style.setProperty(k,s[k]);
  el.removeAttribute(ATTR);delete el[SAVED];
}
function restoreAll(){
  var els=document.querySelectorAll('['+ATTR+']');
  for(var i=0;i<els.length;i++)restoreEl(els[i]);
}
function applyTint(id){
  var pal=PALETTES[id];if(!pal)return;
  var els=document.querySelectorAll('*');
  var count=0;
  for(var i=0;i<els.length&&count<WALK_LIMIT;i++){
    var el=els[i];
    var cs;try{cs=getComputedStyle(el);}catch(_){continue;}
    var props=[['background-color','background-color'],['color','color'],['border-top-color','border-color']];
    for(var j=0;j<props.length;j++){
      var raw=cs.getPropertyValue(props[j][0]).trim();
      if(!raw||raw==='transparent'||raw==='rgba(0, 0, 0, 0)'||raw==='currentColor')continue;
      var c=parseRgb(raw);if(!c)continue;
      var hsl=chromatic(c);if(!hsl)continue;
      save(el,props[j][1]);
      el.style.setProperty(props[j][1],shift(hsl,pal),'important');
      count++;
    }
  }
}
function apply(id){
  restoreAll();
  if(!id||!PALETTES[id]){current=null;return;}
  current=id;applyTint(id);
}
window.addEventListener('message',function(ev){
  var data=ev&&ev.data;if(!data||data.type!=='od:palette')return;
  apply(data.palette?String(data.palette):null);
});
function boot(){if(current)apply(current);}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);
else boot();
})();</script>`
}

export const PICKER_BRIDGE_SCRIPT = `<script data-od-picker-bridge>(function(){
var active=false;
var lastEl=null;
var overlay=null;
function createOverlay(){
  if(overlay)return;
  overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;pointer-events:none;z-index:99999;border:2px solid #0067D1;border-radius:3px;background:rgba(0,103,209,0.08);transition:all 80ms ease;display:none;';
  document.body.appendChild(overlay);
}
function removeOverlay(){
  if(!overlay)return;
  overlay.remove();overlay=null;
}
function showOverlay(el){
  if(!overlay)return;
  var r=el.getBoundingClientRect();
  overlay.style.display='block';
  overlay.style.left=r.left+'px';
  overlay.style.top=r.top+'px';
  overlay.style.width=r.width+'px';
  overlay.style.height=r.height+'px';
}
function hideOverlay(){if(overlay)overlay.style.display='none';}
function tagLabel(el){
  var t=el.tagName.toLowerCase();
  var c=el.className&&typeof el.className==='string'?'.'+el.className.trim().split(/\\s+/).join('.'):'';
  return t+c;
}
function selector(el){
  var parts=[];
  var cur=el;
  for(var i=0;i<5&&cur&&cur!==document.body&&cur!==document.documentElement;i++){
    parts.unshift(tagLabel(cur));
    cur=cur.parentElement;
  }
  return parts.join(' > ');
}
function styleSnap(el){
  var cs=getComputedStyle(el);
  return{color:cs.color,backgroundColor:cs.backgroundColor,fontSize:cs.fontSize,fontWeight:cs.fontWeight,borderRadius:cs.borderRadius,paddingTop:cs.paddingTop,paddingRight:cs.paddingRight,paddingBottom:cs.paddingBottom,paddingLeft:cs.paddingLeft,textAlign:cs.textAlign,fontFamily:cs.fontFamily,lineHeight:cs.lineHeight};
}
function targetFrom(el){
  var r=el.getBoundingClientRect();
  var odId=el.getAttribute('data-od-id')||null;
  return{type:'od:inspect-target',elementId:odId,tag:tagLabel(el),selector:selector(el),text:(el.textContent||'').trim().slice(0,120),position:{x:r.x,y:r.y,width:r.width,height:r.height},style:styleSnap(el),htmlHint:el.outerHTML.slice(0,Math.min(200,el.outerHTML.indexOf('>')+1))};
}
document.addEventListener('mouseover',function(e){
  if(!active)return;
  var el=e.target;
  if(!el||el===document.documentElement||el===document.body||el===overlay)return;
  if(lastEl===el)return;
  lastEl=el;
  showOverlay(el);
  try{window.parent.postMessage(targetFrom(el),'*');}catch(_){}
},true);
document.addEventListener('mouseout',function(e){
  if(!active)return;
  if(!e.relatedTarget||!e.target.contains(e.relatedTarget)){
    lastEl=null;hideOverlay();
    try{window.parent.postMessage({type:'od:inspect-leave'},'*');}catch(_){}
  }
},true);
document.addEventListener('click',function(e){
  if(!active)return;
  var el=e.target;
  if(!el||el===overlay)return;
  e.preventDefault();e.stopPropagation();
  try{window.parent.postMessage(Object.assign({clicked:true},targetFrom(el)),'*');}catch(_){}
},true);
window.addEventListener('message',function(ev){
  var d=ev&&ev.data;
  if(!d||d.type!=='od:inspect-mode')return;
  active=!!d.enabled;
  if(active){createOverlay();document.body.style.cursor='crosshair';}
  else{removeOverlay();document.body.style.cursor='';lastEl=null;}
});
})();</script>`

export const SNAPSHOT_BRIDGE_SCRIPT = `<script data-od-snapshot-bridge>(function(){
function waitForImages(){
  var imgs=document.images||[];
  var pending=[];
  for(var i=0;i<imgs.length;i++){
    var img=imgs[i];
    if(!img.complete&&img.src){
      pending.push(new Promise(function(res,rej){
        img.onload=res;img.onerror=res;
      }));
    }
  }
  return Promise.all(pending);
}
function scrollOffset(){
  return{x:window.pageXOffset||document.documentElement.scrollLeft||0,y:window.pageYOffset||document.documentElement.scrollTop||0};
}
function escapeAttribute(s){
  return String(s||'').replace(/[&<>"']/g,function(c){
    return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":"&#39;"}[c];
  });
}
function inlineSnapshotStyles(srcEl,destEl){
  if(!srcEl||!destEl)return;
  if(srcEl.nodeType!==1)return;
  var cs;
  try{cs=getComputedStyle(srcEl);}catch(_){cs=null;}
  if(cs){
    var importantProps=['color','background-color','font-size','font-weight','font-family','line-height','border-radius','border-color','border-width','padding','margin','width','height','display','visibility','opacity','position','top','left','right','bottom','text-align','overflow','z-index'];
    var styleStr='';
    for(var i=0;i<importantProps.length;i++){
      var p=importantProps[i];
      var v=cs.getPropertyValue(p);
      if(v&&v!=='initial'&&v!=='inherit'&&v!==''){
        styleStr+=p+':'+v+';';
      }
    }
    if(styleStr)destEl.setAttribute('style',destEl.getAttribute('style')||''+styleStr);
  }
  var srcChildren=srcEl.children||[];
  var destChildren=destEl.children||[];
  for(var i=0;i<srcChildren.length&&i<destChildren.length;i++){
    inlineSnapshotStyles(srcChildren[i],destChildren[i]);
  }
}
function renderSnapshot(id){
  var w=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);
  var h=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);
  var dpr=window.devicePixelRatio||1;
  var docW=Math.max(w,document.documentElement.scrollWidth||0,document.body?document.body.scrollWidth:0);
  var docH=Math.max(h,document.documentElement.scrollHeight||0,document.body?document.body.scrollHeight:0);
  var clone=document.documentElement.cloneNode(true);
  clone.setAttribute('xmlns','http://www.w3.org/1999/xhtml');
  inlineSnapshotStyles(document.documentElement,clone);
  var scroll=scrollOffset();
  var cloneBody=clone.querySelector('body');
  var rootStyle=clone.getAttribute('style')||'';
  var bodyStyle=cloneBody?cloneBody.getAttribute('style')||'':'';
  var bodyContent=cloneBody?cloneBody.innerHTML:clone.innerHTML;
  var wrapperStyle=rootStyle+bodyStyle+'margin:0;position:relative;left:'+(-scroll.x)+'px;top:'+(-scroll.y)+'px;width:'+docW+'px;height:'+docH+'px;overflow:visible;';
  var html='<div xmlns="http://www.w3.org/1999/xhtml" style="'+escapeAttribute(wrapperStyle)+'">'+bodyContent+'</div>';
  var svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'"><foreignObject x="0" y="0" width="'+docW+'" height="'+docH+'">'+html+'</foreignObject></svg>';
  var img=new Image();
  var blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'});
  var blobUrl=URL.createObjectURL(blob);
  img.onload=function(){
    URL.revokeObjectURL(blobUrl);
    try{
      var canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.floor(w*dpr));
      canvas.height=Math.max(1,Math.floor(h*dpr));
      var ctx=canvas.getContext('2d');
      if(!ctx)throw new Error('no 2d context');
      ctx.scale(dpr,dpr);
      ctx.drawImage(img,0,0,w,h);
      window.parent.postMessage({type:'od:snapshot:result',id:id,dataUrl:canvas.toDataURL('image/png'),w:canvas.width,h:canvas.height},'*');
    }catch(err){
      window.parent.postMessage({type:'od:snapshot:result',id:id,error:String(err&&err.message||err)},'*');
    }
  };
  img.onerror=function(){
    URL.revokeObjectURL(blobUrl);
    console.error('[Snapshot Bridge] Image load failed, SVG length:', svg.length);
    console.error('[Snapshot Bridge] Trying fallback: return empty snapshot (drawing only)');
    window.parent.postMessage({type:'od:snapshot:result',id:id,dataUrl:'',w:w,h:h,fallback:true},'*');
  };
  img.src=blobUrl;
}
window.addEventListener('message',function(ev){
  var data=ev&&ev.data;
  if(!data||data.type!=='od:snapshot'||!data.id)return;
  waitForImages().then(function(){renderSnapshot(String(data.id));});
});
})();</script>`

export const INSPECT_STYLE_BRIDGE_SCRIPT = `<script data-od-inspect-style-bridge>(function(){
var overrides={};
var STYLE_PROPS=['color','backgroundColor','fontSize','fontWeight','textAlign','padding','borderRadius','fontFamily','lineHeight'];
function camelToKebab(str){
  return str.replace(/([a-z])([A-Z])/g,function(m,p1,p2){return p1+'-'+p2.toLowerCase();});
}
// ===== HTML 静态快照=====
function snapshotDoctype(){
  try{ return document.doctype ? '<!DOCTYPE '+document.doctype.name+'>' : '<!DOCTYPE html>' }catch(_){ return '<!DOCTYPE html>' }
}
function snapshotBlobToDataUrl(url){
  return fetch(url).then(function(res){ return res.ok ? res.blob() : null }).then(function(blob){
    if(!blob) return null
    return new Promise(function(resolve){
      var r=new FileReader()
      r.onload=function(){ resolve(String(r.result)) }
      r.onerror=function(){ resolve(null) }
      r.readAsDataURL(blob)
    })
  }).catch(function(){ return null })
}
var SNAPSHOT_BLOB_URL_RE=/url\\(\\s*(["']?)(blob:[^"')]+)\\1\\s*\\)/g
function snapshotBlobRefNodes(root){
  return root.querySelectorAll('[src],[poster],[data],[srcset],[style],style')
}
function snapshotCollectBlobRefs(root){
  var refs=[]
  var nodes=snapshotBlobRefNodes(root)
  for(var i=0;i<nodes.length;i++){
    var el=nodes[i]
    var names=['src','poster','data']
    for(var a=0;a<names.length;a++){
      var v=el.getAttribute(names[a])
      if(v && v.indexOf('blob:')===0) refs.push(v)
    }
    var ss=el.getAttribute('srcset')
    if(ss){
      var parts=ss.split(',')
      for(var p=0;p<parts.length;p++){
        var u=parts[p].trim().split(/\\s+/)[0]
        if(u && u.indexOf('blob:')===0) refs.push(u)
      }
    }
    var styleText=el.tagName==='STYLE' ? (el.textContent||'') : (el.getAttribute('style')||'')
    var m
    SNAPSHOT_BLOB_URL_RE.lastIndex=0
    while((m=SNAPSHOT_BLOB_URL_RE.exec(styleText))!==null) refs.push(m[2])
  }
  return refs
}
function snapshotApplyBlobMap(root,map){
  var nodes=snapshotBlobRefNodes(root)
  for(var i=0;i<nodes.length;i++){
    var el=nodes[i]
    var names=['src','poster','data']
    for(var a=0;a<names.length;a++){
      var v=el.getAttribute(names[a])
      if(v && map[v]!==undefined) el.setAttribute(names[a],map[v])
    }
    var ss=el.getAttribute('srcset')
    if(ss){
      el.setAttribute('srcset',ss.split(',').map(function(part){
        var seg=part.trim().split(/\\s+/)
        if(seg[0] && map[seg[0]]!==undefined) seg[0]=map[seg[0]]
        return seg.join(' ')
      }).join(', '))
    }
    if(el.tagName==='STYLE'){
      el.textContent=el.textContent.replace(SNAPSHOT_BLOB_URL_RE,function(all,q,url){ return map[url]!==undefined ? 'url('+map[url]+')' : all })
    }else{
      var st=el.getAttribute('style')
      if(st) el.setAttribute('style',st.replace(SNAPSHOT_BLOB_URL_RE,function(all,q,url){ return map[url]!==undefined ? 'url('+map[url]+')' : all }))
    }
  }
}
function snapshotCanvasesToImages(clone){
  var orig=document.querySelectorAll('canvas')
  var clones=clone.querySelectorAll('canvas')
  var n=Math.min(orig.length,clones.length)
  for(var i=0;i<n;i++){
    var c=orig[i]
    if(!c.width && !c.height) continue
    var dataUrl
    try{ dataUrl=c.toDataURL('image/png') }catch(_){ continue }
    if(!dataUrl || dataUrl.indexOf('data:image')!==0) continue
    var rect=c.getBoundingClientRect()
    var w=Math.round(rect.width)||c.width
    var h=Math.round(rect.height)||c.height
    var img=document.createElement('img')
    img.setAttribute('src',dataUrl)
    img.setAttribute('width',String(c.width))
    img.setAttribute('height',String(c.height))
    var cls=c.getAttribute('class')
    if(cls) img.setAttribute('class',cls)
    var style=c.getAttribute('style')
    var sizeStyle='width:'+w+'px;height:'+h+'px'
    img.setAttribute('style',style ? style+';'+sizeStyle : sizeStyle)
    var parent=clones[i].parentNode
    if(parent) parent.replaceChild(img,clones[i])
  }
}
function buildHtmlSnapshot(){
  var clone=document.documentElement.cloneNode(true)
  snapshotCanvasesToImages(clone)
  var seen={}
  var refs=snapshotCollectBlobRefs(clone)
  for(var i=0;i<refs.length;i++) seen[refs[i]]=true
  var urls=Object.keys(seen)
  var serialize=function(){ return snapshotDoctype()+clone.outerHTML }
  if(!urls.length) return Promise.resolve(serialize())
  return Promise.all(urls.map(function(u){
    return snapshotBlobToDataUrl(u).then(function(d){ return d ? [u,d] : null })
  })).then(function(pairs){
    var map={}
    for(var j=0;j<pairs.length;j++){ if(pairs[j]) map[pairs[j][0]]=pairs[j][1] }
    snapshotApplyBlobMap(clone,map)
    return serialize()
  })
}
window.addEventListener('message',function(ev){
  var d=ev&&ev.data;
  if(!d)return;
  if(d.type==='od:inspect-set'){
    var el=document.querySelector('[data-od-id="'+d.elementId+'"]');
    if(!el)return;
    var camelProp=d.prop;
    var cssProp=camelToKebab(camelProp);
    var value=d.value;
    if(!STYLE_PROPS.includes(camelProp))return;
    var key=d.elementId+'||'+camelProp;
    if(!overrides[key])overrides[key]={original:el.style.getPropertyValue(cssProp)};
    el.style.setProperty(cssProp,value,'important');
  }
  if(d.type==='od:inspect-reset'){
    if(d.elementId){
      var keys=Object.keys(overrides).filter(function(k){return k.startsWith(d.elementId+'||');});
      keys.forEach(function(k){
        var parts=k.split('||');
        var el=document.querySelector('[data-od-id="'+parts[0]+'"]');
        if(el&&overrides[k]){
          var cssProp=camelToKebab(parts[1]);
          if(overrides[k].original)el.style.setProperty(cssProp,overrides[k].original);
          else el.style.removeProperty(cssProp);
        }
        delete overrides[k];
      });
    }else{
      Object.keys(overrides).forEach(function(k){
        var parts=k.split('||');
        var el=document.querySelector('[data-od-id="'+parts[0]+'"]');
        if(el&&overrides[k]){
          var cssProp=camelToKebab(parts[1]);
          if(overrides[k].original)el.style.setProperty(cssProp,overrides[k].original);
          else el.style.removeProperty(cssProp);
        }
      });
      overrides={};
    }
  }
  if(d.type==='od:inspect-extract'){
    var result=[];
    Object.keys(overrides).forEach(function(k){
      var parts=k.split('||');
      var el=document.querySelector('[data-od-id="'+parts[0]+'"]');
      if(el){
        var cssProp=camelToKebab(parts[1]);
        var currentValue=el.style.getPropertyValue(cssProp);
        console.log('[Bridge] Extracting from overrides:', parts[0], parts[1], currentValue);
        result.push({elementId:parts[0],prop:parts[1],value:currentValue});
      }
    });
    
    var allElements=document.querySelectorAll('[data-od-id]');
    for(var i=0;i<allElements.length;i++){
      var el=allElements[i];
      var elementId=el.getAttribute('data-od-id');
      var style=el.style;
      for(var j=0;j<STYLE_PROPS.length;j++){
        var camelProp=STYLE_PROPS[j];
        var cssProp=camelToKebab(camelProp);
        var value=style.getPropertyValue(cssProp);
        var key=elementId+'||'+camelProp;
        if(value && !overrides[key]){
          console.log('[Bridge] Found additional inline style:', elementId, camelProp, value);
          result.push({elementId:elementId,prop:camelProp,value:value});
        }
      }
    }
    
    console.log('[Bridge] Total overrides extracted:', result.length);
    window.parent.postMessage({type:'od:inspect-overrides',overrides:result},'*');
  }
  if(d.type==='od:get-html-snapshot'){
    buildHtmlSnapshot().then(function(html){
      window.parent.postMessage({type:'od:html-snapshot',html:html},'*')
    }).catch(function(){
      try{
        var html='<!DOCTYPE html>'+document.documentElement.outerHTML
        window.parent.postMessage({type:'od:html-snapshot',html:html},'*')
      }catch(_){}
    })
  }
});
})();</script>`

export const EDIT_BRIDGE_SCRIPT = `<script data-od-edit-bridge>(function(){
var editEnabled = false;
var editSvgRoot = false;
var lastSelectedId = null;
var TEXT_PROPS=['textContent'];
var ATTR_PROPS=['href','src','alt'];
var SVG_CHILD_TAGS = ['path','circle','rect','line','polyline','polygon','g','defs','use','text','tspan','linearGradient','radialGradient','stop','filter','mask','clippath','pattern','symbol','image','foreignobject','ellipse'];

function caretRangeFromClick(ev){
  try{
    if(document.caretPositionFromPoint){
      var pos=document.caretPositionFromPoint(ev.clientX,ev.clientY);
      if(!pos)return null;
      var r=document.createRange();
      r.setStart(pos.offsetNode,pos.offset);
      r.collapse(true);
      return r;
    }
    if(document.caretRangeFromPoint)return document.caretRangeFromPoint(ev.clientX,ev.clientY);
  }catch(e){}
  return null;
}

function placeCaretFromClick(ev,el){
  var r=caretRangeFromClick(ev);
  if(!r){
    r=document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
  }
  try{
    var s=window.getSelection();
    if(s){s.removeAllRanges();s.addRange(r);}
  }catch(e){}
}

function makeEditable(el,ev){
  if(!el||el.getAttribute('contenteditable')==='true')return;
  var orig=el.textContent||'';
  clearSelectedTarget();
  el.setAttribute('contenteditable','plaintext-only');
  el.setAttribute('data-od-editing','true');
  try{el.focus();}catch(e){}
  placeCaretFromClick(ev,el);
  
  function finish(commit){
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-od-editing');
    el.removeEventListener('blur',onBlur);
    el.removeEventListener('keydown',onKey);
    var v=(el.textContent||'').trim();
    if(commit&&v!==orig.trim()){
      window.parent.postMessage({type:'od-edit-text-commit',id:el.getAttribute('data-od-id'),value:v,before:orig.trim(),target:getManualEditTarget(el)},'*');
    }else if(!commit)el.textContent=orig;
  }
  function onBlur(){
    finish(true);
    window.parent.postMessage({type:'od:edit-focus-transfer'},'*');
  }
  function onKey(e){
    if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();finish(true);try{el.blur();}catch(e){}}
    if(e.key==='Escape'){e.preventDefault();finish(false);try{el.blur();}catch(e){}}
  }
  el.addEventListener('blur',onBlur);
  el.addEventListener('keydown',onKey);
}

function tagLabel(el) {
  var t = el.tagName ? el.tagName.toLowerCase() : '';
  var c = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
  var nth = 1;
  var parent = el.parentElement;
  if (parent) {
    for (var i = 0; i < parent.children.length; i++) {
      if (parent.children[i] === el) { nth = i + 1; break; }
    }
  }
  return t + c + ':nth-child(' + nth + ')';
}

function buildSelector(el) {
  var parts = [];
  var cur = el;
  for (var i = 0; i < 5 && cur && cur !== document.body && cur !== document.documentElement; i++) {
    parts.unshift(tagLabel(cur));
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

function buildXPath(el) {
  var parts = [];
  var cur = el;
  while (cur && cur.nodeType === 1) {
    var id = cur.getAttribute && cur.getAttribute('id');
    if (id) {
      parts.unshift('//*[@id="' + id + '"]');
      return parts.join('/');
    }
    var tag = cur.tagName ? cur.tagName.toLowerCase() : '*';
    var parent = cur.parentElement;
    if (!parent) {
      parts.unshift('/' + tag);
      return parts.join('/');
    }
    var nth = 1, count = 0;
    for (var i = 0; i < parent.children.length; i++) {
      if (parent.children[i].tagName === cur.tagName) {
        count++;
        if (parent.children[i] === cur) nth = count;
      }
    }
    parts.unshift(count > 1 ? tag + '[' + nth + ']' : tag);
    cur = parent;
  }
  return parts.join('/');
}

// CSS selector：就近真实 id（非 el-N 运行时标注）以裸 #id 锚点截断，
// 否则 tag + class（≤3 个、过滤 6 位 hex 类）+ 同名兄弟 >1 时 :nth-of-type(n)。
// nth-of-type 序号取同名兄弟中的序号（comment 版取全部子元素序号，与语义错位）。
function buildCssSelector(el) {
  var parts = [];
  var cur = el;
  while (cur && cur !== document.body) {
    if (cur.id && !/^el-\d+$/.test(cur.id)) {
      parts.unshift('#' + CSS.escape(cur.id));
      return parts.join(' > ');
    }
    var part = cur.tagName.toLowerCase();
    var classAttr = cur.getAttribute('class');
    if (classAttr) {
      var classes = classAttr.split(' ').filter(function(c) {
        return c && !/^[._]?[a-f0-9]{6,}$/i.test(c);
      }).slice(0, 3);
      if (classes.length > 0) {
        part += '.' + classes.map(function(c) { return CSS.escape(c); }).join('.');
      }
    }
    var parent = cur.parentElement;
    if (parent) {
      var siblings = Array.prototype.filter.call(parent.children, function(c) {
        return c.tagName === cur.tagName;
      });
      if (siblings.length > 1) {
        part += ':nth-of-type(' + (Array.prototype.indexOf.call(siblings, cur) + 1) + ')';
      }
    }
    parts.unshift(part);
    cur = cur.parentElement;
  }
  return parts.length > 0 ? parts.join(' > ') : 'body';
}

var annotateNextId = -1;
// Assign a runtime data-od-id to elements rendered after the static annotation
// (e.g. React content in .shadcn.html), continuing the el-* counter.
function ensureAnnotatedId(el) {
  if (!el || !el.getAttribute) return null;
  var id = el.getAttribute('data-od-id');
  if (id) return id;
  var tag = el.tagName ? el.tagName.toUpperCase() : '';
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HEAD') return null;
  if (annotateNextId < 0) {
    var els = document.querySelectorAll('[data-od-id]');
    for (var i = 0; i < els.length; i++) {
      var attr = els[i].getAttribute('data-od-id');
      if (attr && attr.indexOf('el-') === 0) {
        var n = parseInt(attr.substring(3), 10);
        if (!isNaN(n) && n > annotateNextId) annotateNextId = n;
      }
    }
  }
  annotateNextId++;
  id = 'el-' + annotateNextId;
  el.setAttribute('data-od-id', id);
  return id;
}

// Annotate the whole rendered DOM once edit mode is enabled so dynamic elements
// are selectable and get hover outlines.
function annotateRendered() {
  function walk(el) {
    if (el.nodeType !== 1) return;
    var tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HEAD') return;
    ensureAnnotatedId(el);
    for (var i = 0; i < el.children.length; i++) walk(el.children[i]);
  }
  walk(document.body);
}

function getManualEditTarget(el) {
  if (!el || !el.getAttribute) return null;
  var id = ensureAnnotatedId(el);
  if (!id) return null;
  
  var tag = el.tagName.toLowerCase();
  var rect = el.getBoundingClientRect();
  var computed = window.getComputedStyle(el);
  
  var directTextParts = [];
  for (var i = 0; i < el.childNodes.length; i++) {
    var node = el.childNodes[i];
    if (node.nodeType === 3 && node.textContent && node.textContent.trim()) {
      directTextParts.push(node.textContent.trim());
    }
  }
  var directText = directTextParts.join(' ');
  var allText = el.textContent || '';
  
  var kind = 'container';
  if (tag === 'a') kind = 'link';
  else if (tag === 'img') kind = 'image';
  else if (allText.trim() && el.children.length === 0) kind = 'text';
  else if (['label', 'button', 'span', 'p', 'div'].indexOf(tag) >= 0 && directText.trim()) {
    kind = 'mixed';
  }
  
  var fields = {};
  if (kind === 'text' || kind === 'link') fields.text = allText.trim().slice(0, 200);
  if (kind === 'mixed') fields.text = directText.trim().slice(0, 200);
  if (kind === 'link') fields.href = el.getAttribute('href') || '';
  if (kind === 'image') {
    fields.src = el.getAttribute('src') || '';
    fields.alt = el.getAttribute('alt') || '';
  }
  
  var styles = {};
  var styleProps = [
    'fontFamily','fontSize','fontWeight','color','textAlign','lineHeight','letterSpacing',
    'width','height','minHeight',
    'gap','flexDirection','justifyContent','alignItems',
    'backgroundColor','opacity',
    'padding','paddingTop','paddingRight','paddingBottom','paddingLeft',
    'margin','marginTop','marginRight','marginBottom','marginLeft',
    'border','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth',
    'borderStyle','borderColor','borderRadius',
    'boxShadow','filter','backdropFilter','backgroundImage','overflow',
    'borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius',
    'verticalAlign'
  ];
  styleProps.forEach(function(p) {
    styles[p] = computed[p] || '';
  });
  
  var attributes = {};
  var attrNames = ['class','id','href','src','alt','title','data-od-label','aria-label'];
  attrNames.forEach(function(name) {
    var val = el.getAttribute(name);
    if (val) attributes[name] = val;
  });
  
  return {
    id: id,
    kind: kind,
    label: tag + (fields.text ? ': ' + fields.text.slice(0, 50) : ''),
    tagName: tag,
    className: el.getAttribute('class') || '',
    text: (kind === 'mixed' ? directText : allText).trim().slice(0, 200),
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    fields: fields,
    attributes: attributes,
    styles: styles,
    selector: buildSelector(el),
    xpath: buildXPath(el),
    cssSelector: buildCssSelector(el),
    htmlHint: el.outerHTML.slice(0, Math.min(200, el.outerHTML.indexOf('>') + 1)),
    isLayoutContainer: el.children.length > 0,
    outerHtml: el.outerHTML.slice(0, 500)
  };
}

function setMixedContainerText(el, newText) {
  var firstTextNode = null;
  for (var i = 0; i < el.childNodes.length; i++) {
    var node = el.childNodes[i];
    if (node.nodeType === 3 && node.textContent && node.textContent.trim()) {
      if (!firstTextNode) {
        firstTextNode = node;
      } else {
        if (node.parentNode) node.parentNode.removeChild(node);
        i--;
      }
    }
  }
  if (firstTextNode) {
    firstTextNode.textContent = newText;
  } else if (el.lastChild && el.lastChild.nodeType === 1) {
    el.insertBefore(document.createTextNode(newText), null);
  } else {
    el.appendChild(document.createTextNode(newText));
  }
}

function clearSelectedTarget() {
  var selected = document.querySelectorAll('[data-od-edit-selected]');
  for (var i = 0; i < selected.length; i++) selected[i].removeAttribute('data-od-edit-selected');
  lastSelectedId = null;
}

function setSelectedTarget(id) {
  clearSelectedTarget();
  if (!id) return;
  var el = document.querySelector('[data-od-id="' + id + '"]');
  if (el) el.setAttribute('data-od-edit-selected', 'true');
  lastSelectedId = id;
}

var eb_trackId = null;
var eb_trackRaf = 0;
var eb_trackRo = null;
function eb_trackSend() {
  if (!eb_trackId) return;
  var el = document.querySelector('[data-od-id="' + eb_trackId + '"]');
  if (!el) return;
  var r = el.getBoundingClientRect();
  window.parent.postMessage({ type: 'od:rect-update', elementId: eb_trackId, rect: { x: r.left, y: r.top, width: r.width, height: r.height } }, '*');
}
function eb_trackRefresh() {
  if (eb_trackRaf) cancelAnimationFrame(eb_trackRaf);
  eb_trackRaf = requestAnimationFrame(function() { eb_trackRaf = 0; eb_trackSend(); });
}
function eb_startTrack(id) {
  eb_stopTrack();
  eb_trackId = id;
  eb_trackSend();
  window.addEventListener('scroll', eb_trackRefresh, true);
  window.addEventListener('resize', eb_trackRefresh);
  if (typeof ResizeObserver !== 'undefined' && document.documentElement) {
    eb_trackRo = new ResizeObserver(function() { eb_trackRefresh(); });
    eb_trackRo.observe(document.documentElement);
    var el = document.querySelector('[data-od-id="' + id + '"]');
    if (el) eb_trackRo.observe(el);
  }
}
function eb_stopTrack() {
  if (eb_trackId) {
    window.removeEventListener('scroll', eb_trackRefresh, true);
    window.removeEventListener('resize', eb_trackRefresh);
    if (eb_trackRo) { eb_trackRo.disconnect(); eb_trackRo = null; }
    if (eb_trackRaf) { cancelAnimationFrame(eb_trackRaf); eb_trackRaf = 0; }
    eb_trackId = null;
  }
}

function eb_forwardToNestedIframes(d) {
  var iframes = document.querySelectorAll('iframe[data-od-me-injected]');
  for (var i = 0; i < iframes.length; i++) {
    try { iframes[i].contentWindow.postMessage(d, '*'); } catch(e) {}
  }
}

function eb_applySelectionStyle(s) {
  var root = document.documentElement;
  var props = [
    ['--od-sel-color', s && s.color],
    ['--od-sel-width', s && s.width != null ? s.width + 'px' : null],
    ['--od-sel-line-style', s && s.lineStyle],
    ['--od-sel-offset', s && s.offset != null ? s.offset + 'px' : null]
  ];
  for (var i = 0; i < props.length; i++) {
    if (props[i][1]) root.style.setProperty(props[i][0], props[i][1]);
    else root.style.removeProperty(props[i][0]);
  }
}

// Relay messages from nested iframes to parent
window.addEventListener('message', function(ev) {
  var d = ev && ev.data;
  if (!d) return;
  if (ev.source !== window.parent && ev.source !== window) {
    if (d.type === 'od:edit-selected' || d.type === 'od:rect-update' || d.type === 'od:element-html') {
      window.parent.postMessage(d, '*');
      return;
    }
  }
}, true);

window.addEventListener('message',function(ev){
  var d=ev&&ev.data;
  if(!d)return;
  
  if(d.type==='od:edit-mode'){
    editEnabled = d.enabled;
    editSvgRoot = !!d.svgRoot;
    document.documentElement.toggleAttribute('data-od-edit-mode', editEnabled);
    if(editEnabled){
      annotateRendered();
      document.body.addEventListener('mousedown',handleEditMouseDown,true);
      document.body.addEventListener('click',handleEditSingleClick,true);
      document.body.addEventListener('dblclick',handleEditDoubleClick,true);
    } else {
      document.body.removeEventListener('mousedown',handleEditMouseDown,true);
      document.body.removeEventListener('click',handleEditSingleClick,true);
      document.body.removeEventListener('dblclick',handleEditDoubleClick,true);
      clearSelectedTarget();
    }
    return;
  }
  if(d.type==='od:get-element-html'){
    var gel=document.querySelector('[data-od-id="'+d.id+'"]');
    if(gel){
      window.parent.postMessage({type:'od:element-html',id:d.id,html:gel.outerHTML},'*');
    } else { eb_forwardToNestedIframes(d); }
    return;
  }
  if(d.type==='od:edit-deselect'){
    clearSelectedTarget();
    eb_forwardToNestedIframes(d);
    return;
  }
  
  if(d.type==='od:edit-selected-target'){
    setSelectedTarget(d.id || null);
    return;
  }
  
  if(d.type==='od:edit-preview-style'){
    var previewEl=document.querySelector('[data-od-id="'+d.id+'"]');
    if(previewEl){
      var styles=d.styles||{};
      var keys=Object.keys(styles);
      for(var i=0;i<keys.length;i++){
        var key=keys[i];
        var value=styles[key];
        var cssName=key.replace(/([a-z])([A-Z])/g,function(m,p1,p2){return p1+'-'+p2.toLowerCase();});
        if(typeof value!=='string'||value.trim()===''){
          previewEl.style.removeProperty(cssName);
        }else{
          previewEl.style.setProperty(cssName,value.trim(),d.important===true?'important':'');
        }
      }
      window.parent.postMessage({
        type:'od:edit-preview-style-applied',
        id:d.id,
        version:d.version||0,
        ok:true
      },'*');
    }else{
      eb_forwardToNestedIframes(d);
    }
    return;
  }
  
  if(d.type==='od:edit-text'){
    var el=document.querySelector('[data-od-id="'+d.elementId+'"]');
    if(el){
      if(el.children.length>0){
        setMixedContainerText(el,d.value);
      }else{
        el.textContent=d.value;
      }
      // bridge 自身原地结构变更：丢弃静态页面判定 observer 的 records
      if(window.__odTakeDynamicRecords)window.__odTakeDynamicRecords();
    } else { eb_forwardToNestedIframes(d); }
    return;
  }
  if(d.type==='od:edit-attr'){
    var el=document.querySelector('[data-od-id="'+d.elementId+'"]');
    if(el&&ATTR_PROPS.includes(d.attr))el.setAttribute(d.attr,d.value);
    else eb_forwardToNestedIframes(d);
    return;
  }
  if(d.type==='od:edit-style'){
    var el=document.querySelector('[data-od-id="'+d.elementId+'"]');
    if(el)el.style.setProperty(d.prop,d.value,'important');
    else eb_forwardToNestedIframes(d);
    return;
  }
  if(d.type==='od:track-rect'){
    var trackEl=document.querySelector('[data-od-id="'+d.elementId+'"]');
    if(trackEl) eb_startTrack(d.elementId);
    else eb_forwardToNestedIframes(d);
    return;
  }
  if(d.type==='od:stop-track-rect'){
    eb_stopTrack();
    eb_forwardToNestedIframes(d);
    return;
  }
  if(d.type==='od:selection-style'){
    eb_applySelectionStyle(d.style);
    return;
  }
});

function handleEditMouseDown(ev){
  if(!editEnabled)return;
  ev.preventDefault();
}

function handleEditSingleClick(ev){
  if(!editEnabled)return;
  if(ev.target&&ev.target.closest&&ev.target.closest('[data-od-editing="true"]'))return;
  ev.preventDefault();
  ev.stopPropagation();
  
  clearSelectedTarget();
  
  var el=ev.target;
  if(editSvgRoot&&el&&el.tagName){
    var clickTag=el.tagName.toLowerCase();
    if(SVG_CHILD_TAGS.indexOf(clickTag)>=0){
      var svgRoot=el.closest('svg');
      if(svgRoot)el=svgRoot;
    }
  }
  while(el&&el!==document.documentElement){
    var target=getManualEditTarget(el);
    if(target){
      setSelectedTarget(target.id);
      window.parent.postMessage({type:'od:edit-selected',target:target},'*');
      return;
    }
    el=el.parentElement;
  }
}

function handleEditDoubleClick(ev){
  if(!editEnabled)return;
  if(ev.target&&ev.target.closest&&ev.target.closest('[data-od-editing="true"]'))return;
  ev.preventDefault();
  ev.stopPropagation();
  
  var el=ev.target;
  while(el&&el!==document.documentElement){
    var target=getManualEditTarget(el);
    if(target){
      if(target.kind==='text'||target.kind==='link'){
        makeEditable(el,ev);
      }
      return;
    }
    el=el.parentElement;
  }
}

})();</script>`

export const EDIT_BRIDGE_STYLE = `<style data-od-edit-bridge-style>
html[data-od-edit-mode] body * { cursor: pointer !important; }
/* hover 只显示最深层元素：:hover 沿祖先链全部命中（父/祖父都画框），:not(:has(:hover))
   排除"包含 hover 后代"的祖先——只剩鼠标正下方的最深层元素。 */
/* canvasEditing（data-od-canvas-mode）下 hover/选中轮廓屏蔽——由父窗口 SelectionOverlay 渲染，
   避免 CSS + 父级双层边框；cursor 与文字编辑框（data-od-editing）保留。 */
html[data-od-edit-mode]:not([data-od-canvas-mode]) [data-od-id]:hover:not(:has(:hover)),
html[data-od-edit-mode]:not([data-od-canvas-mode]) [data-od-runtime-id]:hover:not(:has(:hover)),
html[data-od-edit-mode]:not([data-od-canvas-mode]) [data-od-source-path]:hover:not(:has(:hover)) { outline: 2px solid var(--od-sel-color, #2563eb); }
html[data-od-edit-mode]:not([data-od-canvas-mode]) [data-od-edit-selected] {
  outline: var(--od-sel-width, 2px) var(--od-sel-line-style, solid) var(--od-sel-color, #2563eb) !important;
  outline-offset: var(--od-sel-offset, 4px);
}
html[data-od-edit-mode] [data-od-editing="true"] {
  outline: 2px solid #2563eb !important;
  outline-offset: 4px;
  background: rgba(37, 99, 235, 0.06);
  cursor: text !important;
}
</style>`

export * as BridgeConstants from "./constants"
