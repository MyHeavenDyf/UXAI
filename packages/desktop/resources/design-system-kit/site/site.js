/* 设计系统预览网站：打开时从 data/ 读取全部内容（不内嵌数据）。改了 data/ 里的文件，刷新页面即可看到变化。 */
(async function(){
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ---- 读取 data/ ---- */
const get=p=>fetch(encodeURI(p),{cache:"no-store"}).then(async r=>{if(!r.ok){const j=await r.clone().json().catch(()=>({}));throw new Error(j.error||`读取 ${p} 失败（${r.status}）`)}return r});
const json=p=>get(p).then(r=>r.text()).then(t=>{try{return JSON.parse(t)}catch(e){throw new Error(`${p} 不是合法的 JSON：${e.message}`)}});
/* 组件 / Pattern：按 index.json 列出的顺序逐个读 spec.json（浏览器不能直接列目录） */
async function list(sub){let ix;try{ix=await json(`data/${sub}/index.json`)}catch(e){if(sub==="patterns")return{groups:[],items:[]};throw e}
 const names=ix.shortNames||{};
 const bad=[];const items=(await Promise.all(ix.items.map(async p=>{let s;try{s=await json(`data/${sub}/${p}`);if(!s||!s.name)throw new Error("缺少 name 字段")}catch(e){bad.push(`${p}（${e.message}）`);return null}const dir=p.replace(/spec\.json$/,""),f=(s.preview||{}).file;
  const m=(s.preview||{}).matrix;
  return {name:s.name,key:dir.replace(/\/$/,""),slug:dir.replace(/\/$/,"").split("/").pop(),title:s.title,group:s.group,status:s.status,zh:names[s.name]||s.title,preview:f?`data/${sub}/${dir}${f}`:null,matrix:m?`data/${sub}/${dir}${m}`:null}}))).filter(Boolean);
 /* 没有预览的条目不上网站，只在转化报告里列出 */
 const shown=items.filter(x=>x.preview||x.matrix);return {groups:ix.groups||[],items:shown,hidden:items.length-shown.length,bad}}
let D;
/* 各份数据分开读：哪一份坏了只影响用到它的栏目，其他栏目照常显示 */
{const st=p=>p.then(v=>({v}),e=>({e}));
 const [tk,dm,cp,pt]=await Promise.all([st(json("data/token.json")),st(get("data/design.md").then(r=>r.text())),st(list("components")),st(list("patterns"))]);
 const allBad=tk.e&&dm.e&&cp.e;
 if(!allBad)D={...window.SITE,designMd:dm.v,tokens:tk.v||{},components:cp.v?cp.v.items:[],patterns:pt.v?pt.v.items:[],groups:cp.v?cp.v.groups:[],hiddenPats:pt.v?pt.v.hidden:0,hiddenComps:cp.v?cp.v.hidden:0,
  bad:{components:cp.v?cp.v.bad:[],patterns:pt.v?pt.v.bad:[]},err:{tokens:tk.e&&tk.e.message,design:dm.e&&dm.e.message,components:cp.e&&cp.e.message,patterns:pt.e&&pt.e.message}};
 else{const e=tk.e;const file=location.protocol==="file:";
 $("#app").innerHTML=`<div class="ds-fail"><b>${file?"请双击「预览.command」打开本网站":"数据读取失败"}</b><p>${file?"直接双击 index.html 打开时，浏览器不允许页面读取本地的 data 文件夹。请双击同目录下的 <code>预览.command</code>，它会在本机启动预览并自动打开浏览器。":esc(e.message)}</p></div>`;return}}
const T=D.tokens;

/* ---- alpha 扩展：嵌入 Octo 时的管理模式（地址形如 /ws/<id>/index.html#token=…）。独立打开时 EMB 为 null，网站行为不变 ---- */
const EMB=(()=>{const m=location.hash.match(/token=([\w-]+)/),id=(location.pathname.match(/\/ws\/([^/]+)\//)||[])[1];return m&&id?{token:m[1],id:decodeURIComponent(id),inSession:/[#&]in=session\b/.test(location.hash)}:null})();
const api=(p,body,method)=>fetch(p.startsWith("/api/")?p:`/api/ws/${encodeURIComponent(EMB.id)}${p}`,{method:method||(body?"POST":"GET"),cache:"no-store",headers:{"x-dsm-token":EMB.token,"content-type":"application/json"},body:body?JSON.stringify(body):undefined})
 .then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||`请求失败（${r.status}）`);return j});
const M=EMB?{editing:false,state:null,draft:{},edits:{tokens:{},components:{}},data:null}:null;
if(EMB){try{M.state=await api("/state");M.draft={...M.state.mappings}}catch(e){M.error=e.message;M.state={name:D.name,mappings:{},publishedMappings:{},revision:0,canManage:false,pending:[]}}
 /* 预览打点：每打开一次网站记一次（保存、发布后网站自己刷新的那一次不算）；单机版没有这个接口，失败忽略 */
 if(sessionStorage.getItem("ds-self-reload"))sessionStorage.removeItem("ds-self-reload");
 else api("/view",{}).then(r=>{if(r&&typeof r.views==="number"){M.state.views=r.views;if($("[data-head]"))renderHead()}}).catch(()=>{})}
/* 版本号按 1.0、1.1、1.2 显示：末位是 0 时省略（内部仍是 x.y.z） */
const VV=v=>{const m=/^(\d+)\.(\d+)\.(\d+)$/.exec(String(v??""));return m?(m[3]==="0"?`${m[1]}.${m[2]}`:String(v)):String(v??"")};

/* ---- 组件预览里的 Token 变量：按 token.json 生成并注入每个预览 iframe，改 token.json 后预览同步变化 ----
   内网版：预览 iframe 加了 sandbox（运行在隔离的来源里，读不到本页的令牌、也不能以查看者身份调接口），
   本页不能再往里注入样式，live() 不生效；工具包 v2 生成的预览页自带 Token 样式，显示不受影响。 */
const LIVE=(()=>{const v=new Map(),put=(n,x,force)=>{if(!n||x==null||x==="")return;n=n.startsWith("--")?n:"--"+n;if(force||!v.has(n))v.set(n,x)};
 ["color","spacing","radius","shadow","other","typography"].forEach(c=>{const gs=(T[c]||{}).groups;if(Array.isArray(gs))gs.forEach(g=>{if(!g||g.variantOf||!Array.isArray(g.tokens))return;
  g.tokens.forEach(t=>{if(t.kind==="usage"||t.series||typeof t.value!=="string")return;(t.names||[t.token]).forEach(n=>put(n,t.value,true))})})});
 try{((T.typography||{}).families||[]).forEach(f=>put(f.token,f.stack,true))}catch(e){}
 /* 文字样式的 fontSize / lineHeight / fontWeight 对应的变量（已由上面的 Token 定义的不重复） */
 try{((T.typography||{}).groups||[]).forEach(g=>(g.tokens||[]).forEach(t=>{if(t.refs)["fontSize","lineHeight","fontWeight"].forEach(k=>put(t.refs[k],t[k]))}))}catch(e){}
 return `:root{${[...v].map(([n,x])=>`${n}:${x}`).join(";")}}`})();
function live(f){try{const d=f.contentDocument;if(!d||!d.head||d.getElementById("ds-live-tokens"))return;const s=d.createElement("style");s.id="ds-live-tokens";s.textContent=LIVE;d.head.appendChild(s)}catch(e){}}
const icon=(n,c="")=>`<span class="ic ${c}">${ICONS[n]||""}</span>`;
const SECTIONS=[["overview","概览","sec-overview"],["color","颜色","sec-color"],["typography","字体","sec-type"],["spacing","间距","sec-spacing"],["radius","圆角","sec-radius"],["shadow","阴影","sec-shadow"],["components","组件","sec-component"],["patterns","Pattern","grid"]];
const ui={sc:{}};
const px=v=>{const m=/^(-?[\d.]+)px$/.exec(v||"");return m?Number(m[1]):null};
/* 字号示意的行高：没有行高时用浏览器默认（不能算成 0 把文字裁掉）；无单位倍数（1.6）原样用；px 封顶 66 */
const lhCss=v=>{if(v==null||v==="")return"";if(/^[\d.]+$/.test(String(v)))return`line-height:${v};`;const n=px(v);return n?`line-height:${Math.min(n,66)}px;`:""};
function isLight(v){let r,g,b,a=1;if(/^#/.test(v)){const h=v.length===4?v.replace(/#(.)(.)(.)/,"#$1$1$2$2$3$3"):v;[r,g,b]=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));if(h.length===9)a=parseInt(h.slice(7,9),16)/255}else if(v==="transparent"){return true}else{const m=v.match(/[\d.]+/g)||[255,255,255];[r,g,b]=m.map(Number);a=m[3]!=null?Number(m[3]):1}return(0.299*r+0.587*g+0.114*b)*a+255*(1-a)>170}
function shell(key,title,desc,tools){const s=SECTIONS.find(x=>x[0]===key);return `<div class="sec-label">${s[1]}</div><div class="sec-head"><div><div class="sec-title">${esc(title)}</div>${desc?`<div class="sec-desc">${desc}</div>`:""}</div>${tools?`<div class="sec-tools">${tools}</div>`:""}</div><div class="sec-divider"></div>`}
const n=c=>T[c].groups.reduce((a,g)=>a+g.tokens.length,0);
const desc=t=>t.desc?esc(t.desc):`<span class="unsaid">源规范未说明</span>`;

/* 概览：Design.md 纯 md 预览 */
function md(src){const out=[];let ul=false;const inl=s=>esc(s).replace(/\*\*(.+?)\*\*/g,"<b>$1</b>").replace(/`([^`]+)`/g,"<code>$1</code>");
 src.split("\n").forEach(l=>{if(/^- /.test(l)){if(!ul){out.push("<ul>");ul=true}out.push(`<li>${inl(l.slice(2))}</li>`);return}if(ul){out.push("</ul>");ul=false}
 if(/^# /.test(l))out.push(`<h1 class="sec-title">${inl(l.slice(2))}</h1>`);else if(/^## /.test(l))out.push(`<h2>${inl(l.slice(3))}</h2>`);else if(/^### /.test(l))out.push(`<h3>${inl(l.slice(4))}</h3>`);else if(l.trim())out.push(`<p>${inl(l)}</p>`)});
 if(ul)out.push("</ul>");return out.join("")}
function rOverview(box){box.innerHTML=`<div class="sec-label">概览</div><article class="overview-prose overview-markdown">${md(D.designMd.replace(/^---[\s\S]*?---\n/,""))}</article>`}

/* 颜色 */
function rColor(box){const sw=t=>{const v=t.value,light=isLight(v),alpha=/^#[0-9a-f]{8}$/i.test(v)||v==="transparent"||/^rgba\(.*,\s*0?\.\d+\)$/.test(v),shown=t.raw||v;
 return `<div class="swatch" data-copy="${esc(v)}"><div class="chip-c ${light?"light-c":""} ${alpha?"checker":""}" ${alpha?"":`style="background:${v}"`}>${alpha?`<span class="fill" style="background:${v}"></span>`:""}<span style="color:${light?"rgba(0,0,0,.7)":"#fff"}">${esc(shown.toUpperCase())}</span><span class="copy" style="color:${light?"rgba(0,0,0,.6)":"#fff"}">${ICONS.copy}</span></div><div class="info"><div class="nm" title="${esc(t.name)}">${esc(t.name.replace(/^color-/,""))}</div><div class="tk" title="${esc(t.token)}">${esc(t.name===t.token&&t.desc?t.desc:t.token)}</div></div></div>`};
 const pal=T.color.groups.filter(g=>g.kind==="palette"),sem=T.color.groups.filter(g=>g.kind!=="palette"),c=gs=>gs.reduce((a,g)=>a+g.tokens.length,0);
 const subs=ts=>{const ks=[...new Set(ts.map(t=>t.subgroup||""))];return ks.length<2?`<div class="swatches">${ts.map(sw).join("")}</div>`:ks.map(k=>`<div class="sw-sub">${esc(k)}</div><div class="swatches">${ts.filter(t=>(t.subgroup||"")===k).map(sw).join("")}</div>`).join("")};
 box.innerHTML=shell("color","颜色",(pal.length?`${n("color")} 个颜色 token：${pal.length} 组基础色阶 + ${c(sem)} 个语义色。`:`${n("color")} 个颜色 token，分 ${sem.length} 组，按源规范的章节排列。`))+T.color.groups.map(g=>`<div class="sub-block"><div class="sub-title">${esc(g.label)}<small>${g.tokens.length} 个${g.kind==="palette"?" · 基础色阶":""}</small></div>${subs(g.tokens)}</div>`).join("")}

/* 页签（Demo seg-sm 样式），页签 = 源章节 */
function tabs(key,gs){if(gs.length<2)return"";const cur=ui.sc[key]||0;return `<div class="seg-sm scene-tabs" data-sc="${key}">${gs.map((g,i)=>`<button class="${i===cur?"on":""}" data-i="${i}" title="源章节：${esc(g.heading||g.label||"")}">${esc(g.tab||g.label||g.heading||"")}</button>`).join("")}</div>`}
function spRows(list){const max=Math.max(...list.map(t=>px(t.value)||0),1);
 return `<div class="sp-list">${list.map(t=>{const v=px(t.value);return `<div class="sp-row" data-copy="${esc(t.value)}"><span class="nm">${esc(t.name)}</span><span class="vl">${esc(t.value)}</span><span class="bar">${v==null?"":`<i style="width:${Math.max(4,v/max*100)}%;max-width:${Math.max(4,v*2)}px"></i>`}</span><span class="ds" title="${esc((t.ref?"引用 "+t.ref.replace(/^--/,"")+" · ":"")+(t.desc||""))}">${t.desc?esc(t.desc):t.ref?"引用 "+esc(t.ref.replace(/^--/,"")):t.alt?esc(t.alt.label+" "+t.alt.value):`<span class="unsaid">源规范未说明</span>`}</span></div>`}).join("")}</div>`}

/* 字体 */
const isStyles=g=>g.kind==="styles"||g.heading==="Semantic Type Styles",isWeights=g=>g.kind==="weights"||g.heading==="Font Weight Tokens";
function rType(box){const ty=T.typography,gs=ty.groups,FAM=ty.families||[],cur=ui.sc.typography??Math.max(0,gs.findIndex(isStyles));ui.sc.typography=cur;
 const wg=gs.find(isWeights),weights=wg?wg.tokens.map(t=>t.value):[];
 const fams=FAM.some(f=>f.names)?FAM.map(f=>({stack:f.stack,fn:f.name,fw:`${f.desc||""}${f.desc?" · ":""}${f.raw||f.stack}`})):[...new Set(FAM.flatMap(f=>(f.stack||"").split(",").map(x=>x.trim().replace(/"/g,"")).filter(x=>/HarmonyOS/.test(x))))].map(f=>({stack:`'${f}'`,fn:f,fw:weights.length?"字重 "+weights.join(" / "):"字重见层级定义"}));
 const g=gs[cur],sample=D.sample,styles=gs.find(isStyles);
 const body=isStyles(g)?`<div class="type-table">${g.tokens.map(s=>`<div class="type-row" data-copy="${esc(s.name)}"><div><div class="tn">${esc(s.name)}</div><div class="tv">${[s.category,s.desc].filter(Boolean).map(esc).join(" · ")||'<span class="unsaid">源规范未说明</span>'}</div></div><div class="tv">${esc(s.fontSize)}${s.lineHeight?" / "+esc(s.lineHeight):""}${s.fontWeight?" · "+esc(s.fontWeight):""}${s.refs&&s.refs.lineHeight&&!/^--/.test(s.refs.lineHeight)?`<br>${esc(s.refs.lineHeight)}`:""}</div><div class="sample" style="font-size:${Math.min(px(s.fontSize)||14,56)}px;${lhCss(s.lineHeight)}font-weight:${s.fontWeight||400};font-family:${esc(FAM[0]&&FAM[0].names?FAM[0].stack:"var(--font-sans)")},var(--font)">${esc(sample)}</div>${icon("copy")}</div>`).join("")}</div>`:spRows(g.tokens);
 box.innerHTML=shell("typography","字体",`${styles?styles.tokens.length+" 级文字样式，":""}${fams.length?`字体家族 ${FAM.some(f=>f.names)?fams.length+" 个":esc((fams[0]||{}).fn||"")}。`:"源规范没有给出字体家族。"}`)+
 (fams.length?`<div class="sub-block"><div class="sub-title">字体家族</div><div class="fam-row">${fams.map(f=>`<div class="fam"><div class="aa" style="font-family:${esc(f.stack)},var(--font)">Aa</div><div><div class="fn">${esc(f.fn)}</div><div class="fw">${esc(f.fw)}</div></div></div>`).join("")}</div></div>`:"")+
 `<div class="sub-block"><div class="sub-title">字号层级<small>${g.tokens.length} 个 · 源章节 ${esc(g.heading)}</small></div>${tabs("typography",gs)}${body}</div>`}

function rScale(key,title){return box=>{const gs=T[key].groups,cur=ui.sc[key]||0,g=gs[cur];
 if(!g){box.innerHTML=shell(key,title,`<span class="unsaid">源规范没有提供${title} Token，本栏为空。</span>`);return}
 const body=key==="radius"?`<div class="rad-grid">${g.tokens.map(t=>{const v=px(t.value);return `<div class="rad" data-copy="${esc(t.value)}"><div class="demo" style="border-radius:${Math.min(v||0,44)}px"></div><div class="nm">${esc(t.name)}</div><div class="vl">${v>=999?"完全圆角":esc(t.value)}${t.desc?" · "+esc(t.desc):t.ref?" · 引用 "+esc(t.ref.replace(/^--/,"")):""}</div></div>`}).join("")}</div>`:spRows(g.tokens);
 box.innerHTML=shell(key,title,gs.map(x=>`${esc(x.tab||x.label||"")} ${x.tokens.length} 个`).join("，")+"。")+`<div class="sub-block">${tabs(key,gs)}${body}</div>`}}

/* 阴影 */
function rShadow(box){const ts=T.shadow.groups[0].tokens;box.innerHTML=shell("shadow","阴影",`${ts.length} 级投影 token。`)+`<div class="sp-list">${ts.map(t=>`<div class="sp-row sh-row" data-copy="box-shadow: ${esc(t.value)};"><span class="sh-demo"><i style="box-shadow:${t.value}"></i></span><span class="nm">${esc(t.name)}</span><span class="vl sh-val">${esc(t.value)}</span><span class="ds" title="${esc(t.desc)}">${t.level?esc(t.level)+" · ":""}${desc(t)}</span></div>`).join("")}</div>`}

/* 组件 / Pattern：Demo 的分类表格（名称 | 预览） */
const groupsOf=list=>[...new Set(list.map(x=>x.group))].map(g=>({g,items:list.filter(x=>x.group===g)}));
/* 源规范没给分类时 spec.group 为空（目录直接是 <英文名>/），网站上不显示分类这一层 */
/* 少于两个分类就不显示分类这一层（导航、内容都一样）：只有一个分类和没有分类对使用者是一回事 */
const isFlat=list=>list.length>0&&new Set(list.map(x=>x.group||"")).size<2;
const nameHtml=x=>`<span class="component-name-cn">${esc(x.zh)}</span><span class="component-name-en">${esc(x.name)}</span>${x.status==="deprecated"?'<span class="ver-chip" style="margin-left:6px;background:#FFF4E5;color:#B25E00">已停用</span>':""}`;
function rList(key,title,list,descText){return box=>{
 box.innerHTML=shell(key,title,descText,key==="components"?`<label class="dl-search">${icon("search")}<input placeholder="搜索组件名称" data-cq></label>`:"")+groupsOf(list).map(({g,items})=>`<div class="as-cat ct-cat" data-cgrp="${esc(g)}">${isFlat(list)?"":`<button type="button" class="as-cat-h ct-group-toggle" aria-expanded="true"><span>${esc(g)}</span><span class="category-chevron">${icon("chev-down")}</span></button>`}<div class="ct-table"><div class="ct-row ct-th"><div>名称</div><div>预览</div>${M&&key==="components"?"<div>设计组件</div>":""}</div>${items.map(x=>`<div class="ct-row cp-block" id="${key}-${esc(x.slug)}" data-key="${esc(x.key)}" data-q="${esc((x.zh+" "+x.name).toLowerCase())}"><div class="ct-name"><div class="nm">${nameHtml(x)}</div></div><div class="ct-preview">${x.preview?`<iframe class="cp-frame" sandbox="allow-scripts" src="${esc(x.preview)}" title="${esc(x.zh)}" loading="lazy"></iframe>`:`<div class="ct-empty">暂无预览：本次未生成，原因见转化报告</div>`}</div>${M&&key==="components"?`<div class="ct-mapcol" data-map="${esc(x.key)}">${mapCell(x.key)}</div>`:""}</div>`).join("")}</div></div>`).join("");
 box.addEventListener("click",e=>{const t=e.target.closest(".ct-group-toggle");if(!t)return;const o=t.getAttribute("aria-expanded")==="true";t.setAttribute("aria-expanded",String(!o));t.nextElementSibling.hidden=o});
 const q=$("[data-cq]",box);if(q)q.oninput=()=>{const v=q.value.trim().toLowerCase();$$(".cp-block",box).forEach(r=>r.hidden=!!v&&!r.dataset.q.includes(v));$$("[data-cgrp]",box).forEach(c=>c.hidden=!$(".cp-block:not([hidden])",c))}}}
/* 预览格：每个组件只有一个预览 html（转化 skill 的 s5b_pack 打包），预览和变体、状态切换条都在里面，单元格直接加载它。 */
/* 预览 iframe 高度：预览页通过 postMessage 上报（file:// 下也可用） */
addEventListener("message",e=>{const h=e.data&&e.data.pvHeight;if(!h)return;$$(".cp-frame").forEach(f=>{if(f.contentWindow===e.source)f.style.height=h+"px"})});

const pHid=()=>D.hiddenPats?`另有 ${D.hiddenPats} 个没有生成预览，不在这里展示，原因见转化报告。`:"";
const R={overview:rOverview,color:rColor,typography:rType,spacing:rScale("spacing","间距"),radius:rScale("radius","圆角"),shadow:rShadow,
 components:rList("components","组件",D.components,(isFlat(D.components)?`${D.components.length} 个组件；源规范没有给组件分类，按英文名排列。`:`${D.components.length} 个组件，按源规范的 ${D.groups.length} 个分类排列。`)+(D.hiddenComps?`另有 ${D.hiddenComps} 个组件没有生成预览，不在这里展示，原因见转化报告。`:"")),
 patterns:D.patterns.length?rList("patterns","Pattern",D.patterns,(isFlat(D.patterns)?`${D.patterns.length} 个页面模式；源规范没有给 Pattern 分类。${pHid()}`:`${D.patterns.length} 个页面模式，按源规范的 ${new Set(D.patterns.map(x=>x.group)).size} 个分类排列。${pHid()}`)):box=>{box.innerHTML=shell("patterns","Pattern",D.hiddenPats?`<span class="unsaid">源规范有 ${D.hiddenPats} 个 Pattern，但本次都没有生成预览，原因见转化报告。</span>`:`<span class="unsaid">源规范没有提供 Pattern（页面模式），本栏为空。</span>`)}};

/* 外壳：Demo 详情页（头部 + 左侧导航 + 连续滚动的栏目卡片） */
const navTree=(key,list)=>isFlat(list)?`<div class="dsd-sub">${list.map(x=>`<button data-jump="${key}-${esc(x.slug)}" title="${esc(x.zh+" "+x.name)}">${esc(x.zh)} ${esc(x.name)}</button>`).join("")}</div>`:`<div class="dsd-sub">${groupsOf(list).map(({g,items})=>`<div class="nav-category"><button class="sub-h" data-ccat aria-expanded="true"><span>${esc(g)}</span><span class="category-chevron">${icon("chev-down")}</span></button><div class="nav-category-items">${items.map(x=>`<button class="sub-l2" data-jump="${key}-${esc(x.slug)}" title="${esc(x.zh+" "+x.name)}">${esc(x.zh)} ${esc(x.name)}</button>`).join("")}</div></div>`).join("")}</div>`;
if(M)$("#app").classList.add("emb");
$("#app").innerHTML=`${M?`<div class="dsd-head" data-head></div><div class="edit-bar" data-editbar hidden></div><div class="pend-bar" data-pendbar hidden></div>`:""}<div class="dsd-body"><nav class="dsd-nav">${SECTIONS.map(([k,l,ic])=>k==="components"||k==="patterns"?`<div class="nav-grp ${k==="components"?"open":""}"><button data-sec="${k}">${icon(ic)}${l}<span class="chev" data-toggle-sub>${icon("chev-down")}</span></button>${navTree(k,k==="components"?D.components:D.patterns)}</div>`:`<button data-sec="${k}">${icon(ic)}${l}</button>`).join("")}</nav>
 <div class="dsd-main" data-sec-main>${SECTIONS.map(([k])=>`<section class="sec-card" id="sec-${k}"></section>`).join("")}</div></div>`;
const main=$("[data-sec-main]");
/* 每个栏目单独渲染：数据有问题的栏目显示原因，不影响其他栏目 */
const TOKEN_KEYS={color:"color",typography:"typography",spacing:"spacing",radius:"radius",shadow:"shadow"};
function why(k){const E=D.err;if(k==="overview")return E.design&&`data/design.md 读取失败：${E.design}`;
 if(k==="components"||k==="patterns")return E[k]&&`data/${k}/index.json 读取失败：${E[k]}`;
 const c=TOKEN_KEYS[k];if(!c)return null;if(E.tokens)return `data/token.json 读取失败：${E.tokens}`;
 const x=T[c];if(!x||typeof x!=="object")return `token.json 里没有「${c}」这一部分`;
 if(!Array.isArray(x.groups))return `token.json 里「${c}」缺少 groups 字段${x.group!==undefined?"（现在写成了 group）":""}`;
 const i=x.groups.findIndex(g=>!g||!Array.isArray(g.tokens));if(i>=0)return `token.json 里「${c}」的第 ${i+1} 组缺少 tokens 字段${x.groups[i]&&x.groups[i].token!==undefined?"（现在写成了 token）":""}`;
 return null}
function draw(k){const box=$("#sec-"+k);if(!box)return;const s=SECTIONS.find(x=>x[0]===k);const fail=m=>{box.innerHTML=shell(k,s[1],"")+`<div class="ct-empty ds-sec-fail"><b>这一栏的数据无法解析，暂不显示</b><span>${esc(m)}</span><span>其他栏目不受影响；改好数据后刷新页面即可。</span></div>`};
 const m=why(k);if(m)return fail(m);try{R[k](box)}catch(e){console.error(k,e);fail(`渲染时出错：${e.message}`)}
 const b=(D.bad||{})[k];if(b&&b.length){const w=document.createElement("div");w.className="ct-empty ds-sec-fail";w.innerHTML=`<b>另有 ${b.length} 个条目的 spec.json 读不出来，未显示</b>${b.map(x=>`<span>${esc(x)}</span>`).join("")}`;box.appendChild(w)}}
SECTIONS.forEach(([k])=>draw(k));
main.addEventListener("click",e=>{const b=e.target.closest("[data-sc] [data-i]");if(b){const k=b.parentNode.dataset.sc;ui.sc[k]=Number(b.dataset.i);draw(k)}
 const c=e.target.closest("[data-copy]");if(c&&navigator.clipboard)navigator.clipboard.writeText(c.dataset.copy).catch(()=>{})});
const off=el=>el.getBoundingClientRect().top-main.getBoundingClientRect().top+main.scrollTop;
function setNav(k){$$(".dsd-nav [data-sec]").forEach(b=>b.classList.toggle("on",b.dataset.sec===k))}
function go(k,smooth){const c=$("#sec-"+k);if(!c)return;setNav(k);main.dataset.lock=1;main.scrollTo({top:off(c),behavior:smooth?"smooth":"auto"});clearTimeout(main._u);main._u=setTimeout(()=>delete main.dataset.lock,smooth?700:50);try{history.replaceState(null,"","#"+k)}catch(e){}}
$(".dsd-nav").onclick=e=>{const t=e.target.closest("[data-toggle-sub]");if(t){t.closest(".nav-grp").classList.toggle("open");return}
 const cc=e.target.closest("[data-ccat]");if(cc){const o=cc.getAttribute("aria-expanded")==="true";cc.setAttribute("aria-expanded",String(!o));cc.nextElementSibling.hidden=o;return}
 const j=e.target.closest("[data-jump]");if(j){const r=document.getElementById(j.dataset.jump);$$(".dsd-sub button").forEach(b=>b.classList.toggle("on",b===j));setNav(null);if(r){main.dataset.lock=1;main.scrollTo({top:off(r)-24,behavior:"smooth"});setTimeout(()=>delete main.dataset.lock,700)}return}
 const b=e.target.closest("[data-sec]");if(b){if(b.closest(".nav-grp"))b.closest(".nav-grp").classList.add("open");go(b.dataset.sec,true)}};
main.onscroll=()=>{if(main.dataset.lock)return;const top=main.scrollTop+80;let cur=SECTIONS[0][0];SECTIONS.forEach(([k])=>{if(off($("#sec-"+k))<=top)cur=k});setNav(cur)};
$$(".cp-frame").forEach(f=>{f.addEventListener("load",()=>live(f));live(f)});
const h=location.hash.slice(1);go(SECTIONS.some(s=>s[0]===h)?h:"overview",false);

/* ======================= alpha 扩展：管理模式 ======================= */
function cur(){return M.editing?M.draft:M.state.mappings}
function same(a,b){return JSON.stringify(a||null)===JSON.stringify(b||null)}
/* 函数声明会提升：组件表在本段代码执行前就会渲染，不能用 const */
function typeLabel(t){return {COMPONENT_SET:"组件集",COMPONENT:"组件",INSTANCE:"组件实例"}[t]||t}
function mapCell(k){const mp=cur()[k],pub=(M.state.publishedMappings||{})[k];
 const tag=M.editing&&!same(mp,M.state.mappings[k])?`<span class="ct-map-tag new">本次修改</span>`:!same(mp,pub)?`<span class="ct-map-tag">未发布</span>`:"";
 if(!mp)return `${tag}<span class="ct-map-none">${pub&&tag?"已解除关联":"未关联设计组件"}</span>`;
 return `<a class="ct-map-name" href="${esc(mp.url)}" target="_blank" rel="noreferrer">${esc(mp.designName)}</a><span class="ct-map-sub">${[mp.library,typeLabel(mp.nodeType),mp.variantCount?mp.variantCount+" 个变体":""].filter(Boolean).map(esc).join(" · ")}</span>${tag}<div class="ct-map-preview">${mp.previewUrl?`<img class="${mp.nodeType==="COMPONENT_SET"?"px-set":""}" src="${esc(mp.previewUrl)}" alt="${esc(mp.designName)}的设计组件预览">`:`<span class="ct-map-none">没有预览图</span>`}</div>`}
function refreshMaps(){$$("[data-map]").forEach(c=>c.innerHTML=mapCell(c.dataset.map))}
function toast(t){const d=document.createElement("div");d.className="toast-lite";d.textContent=t;document.body.appendChild(d);setTimeout(()=>d.remove(),2600)}
function modal({title,body,foot,wide,cls,onClose}){const el=document.createElement("div");el.className="mask";
 el.innerHTML=`<div class="modal ${wide?"wide":""} ${cls||""}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head"><h3>${esc(title)}</h3><button class="x" data-x aria-label="关闭">${icon("close")}</button></div><div class="modal-body">${body}</div>${foot?`<div class="modal-foot">${foot}</div>`:""}</div>`;
 document.body.appendChild(el);const close=()=>{el.remove();onClose&&onClose()};$("[data-x]",el).onclick=close;return {el,close,body:$(".modal-body",el)}}
function changes(from,to){const keys=[...new Set([...Object.keys(from),...Object.keys(to)])].filter(k=>!same(from[k],to[k]));
 const label=k=>{const x=D.components.find(c=>c.key===k);return x?`${x.zh} ${x.name}`:k};
 return keys.map(k=>({k,label:label(k),kind:!to[k]?"解除关联":!from[k]?"新增关联":"更换关联",to:to[k]}))}

/* 作者 = 这个设计系统的管理员（后台按工号从权限平台查名字和头像）；多个管理员显示第一个「等 N 人」，悬停看全部 */
function authorHtml(s){const a=s.authors||[];if(!a.length)return s.author?`<span>${esc(s.author)}</span>`:'<span class="dsd-none">暂无管理员</span>';
 const f=a[0],av=f.avatar?`<img src="${esc(f.avatar)}" alt="">`:`<span class="dsd-av" aria-hidden="true">${esc(String(f.name||f.employeeId).slice(0,1))}</span>`;
 return `<span class="dsd-author" title="${esc(a.map(x=>x.name===x.employeeId?x.name:`${x.name}（${x.employeeId}）`).join("、"))}">${av}<span>${esc(f.name||f.employeeId)}${a.length>1?` 等 ${a.length} 人`:""}</span></span>`}
function renderHead(){const s=M.state,dirty=!same(s.mappings,s.publishedMappings)||(s.changes||[]).length>0||!!s.unpublished;
 $("[data-head]").innerHTML=`${EMB.inSession?"":`<div class="crumb"><button type="button" class="back" data-back aria-label="返回设计系统列表">${icon("chevron-left")}</button><button type="button" class="crumb-link" data-back>设计系统</button><span>/</span><span class="cur">${esc(s.name||D.name)}</span></div>`}
 <div class="dsd-title"><span class="ds-logo" style="background:${esc(D.logo)}">${icon("ds-logo")}</span><div><div class="dsd-name">${esc(s.name||D.name)}</div>
 <div class="dsd-meta">${authorHtml(s)}${typeof s.views==="number"?`<span class="bar"></span><span class="dsd-views">${icon("eye")}预览 ${s.views} 次</span>`:""}<span class="bar"></span><span>${s.version?`V${VV(s.version)}`:"未发布"}</span></div></div></div>
 <div class="dsd-actions">${!s.canManage?"":M.editing?`<span class="ver-chip editing">编辑中${editCount()?` · ${editCount()} 处修改`:""}</span><button class="btn btn-text" data-act="cancel">取消</button><button class="btn btn-primary" data-act="done">${icon("check")}完成</button>`
 :`${(s.changes||[]).length?`<button class="btn btn-text" data-act="changes">${icon("sync")}变更 ${s.changes.length}</button>`:""}${(s.releases||[]).length?`<button class="btn btn-text" data-act="history">${icon("history")}版本历史</button>`:""}<button class="btn btn-text" data-act="edit">${icon("edit")}编辑</button>${EMB.inSession?"":`<button class="btn btn-text" data-act="agent">${icon("spark")}用 Agent 编辑</button>`}<button class="btn btn-primary" data-act="publish">${dirty||!s.version?"发布":"重新发布"}</button>`}</div>`;
 const bar=$("[data-editbar]");bar.hidden=!M.editing&&!M.error;
 bar.innerHTML=M.error?`<b>管理服务不可用</b>${esc(M.error)}`:`<b>编辑模式</b>改完点「完成」保存到草稿`;
 const pb=$("[data-pendbar]"),np=(s.pending||[]).length;pb.hidden=!s.canManage||!np||M.editing;
 pb.innerHTML=np?`${icon("info")}<span>有 ${np} 项 Agent 提交的修改等待确认</span><button class="btn btn-text" data-act="pending">查看</button>`:""}
/* ---- W10：表单编辑。进入编辑模式时取草稿数据；改动先记在 M.edits，点「完成」一起校验、写入草稿 ---- */
function reloadKeep(){sessionStorage.setItem("ds-self-reload","1");history.replaceState(null,"",`${location.pathname}#token=${EMB.token}${EMB.inSession?"&in=session":""}`);location.reload()}
/* ---- W11：改名、停用、删除。结构性修改立即写入草稿（不和表单修改合并），之后刷新网站 ---- */
async function structural(body,ok){if(editCount()){toast("先点「完成」保存或「取消」当前修改，再改名 / 停用 / 删除");return false}
 try{M.state=await api("/structure",{...body,expectedRevision:M.state.revision});toast(ok);setTimeout(reloadKeep,700);return true}catch(e){toast(e.message);return false}}
function editCount(){return M?changes(M.state.mappings||{},M.draft).length+Object.keys(M.edits.tokens).length+Object.keys(M.edits.components).length:0}
async function loadDraftData(){if(!M.data)M.data=await api("/draft");return M.data}
const TOKEN_SECS='[id^="sec-"]:not(#sec-components):not(#sec-patterns):not(#sec-overview)';
/* 系统级：弹窗里的说明一律用信息提示条，放在标题和表单之间；tone="warn" 用于删除、改名等需要注意的情况 */
const infoBar=(html,tone)=>`<div class="ed-info${tone==="warn"?" warn":""}">${icon("info")}<span>${html}</span></div>`;
function tokenOf(el){const d=M.data;if(!d)return null;for(const c of [el.dataset.copy,$(".tk",el)?.title,$(".nm",el)?.title,$(".nm",el)?.textContent,$(".tn",el)?.textContent])if(c&&d.tokens[c.trim()])return c.trim();return null}
async function tokenButtons(on){$$(".tk-edit").forEach(b=>b.remove());$$(".tk-edited").forEach(e=>e.classList.remove("tk-edited"));if(!on)return;
 try{await loadDraftData()}catch(e){toast(e.message);return}if(!M.editing)return;
 $$(`${TOKEN_SECS} [data-copy]`).forEach(el=>{const n=tokenOf(el);if(!n)return;if(getComputedStyle(el).position==="static")el.style.position="relative";
  const b=document.createElement("button");b.className="tk-edit btn-edit";b.dataset.tk=n;b.textContent="编辑";
  el.appendChild(b);if(M.edits.tokens[n])el.classList.add("tk-edited")})}
document.addEventListener("click",e=>{const b=e.target.closest&&e.target.closest(".tk-edit");if(!b)return;e.preventDefault();e.stopPropagation();openTokenEditor(b.dataset.tk)},true);
const typeOfProp=p=>/color|background|fill|stroke|outline-color|border(-[a-z]+)?$/.test(p)&&!/width|radius|style/.test(p)?"color":/shadow/.test(p)?"shadow":/font-family/.test(p)?"fontFamily":/font-weight/.test(p)?"fontWeight":"dimension";
function tokenOptions(type,selected,exclude){const d=M.data;return Object.entries(d.tokens).filter(([n,t])=>n!==exclude&&(t.type===type||type==="dimension"&&t.type==="number")).sort((a,b)=>a[0].localeCompare(b[0])).map(([n,t])=>`<option value="${esc(n)}" ${n===selected?"selected":""}>${esc(n)}　${esc(t.resolved)}</option>`).join("")}
function openTokenEditor(n){const d=M.data,t=d.tokens[n],cur=M.edits.tokens[n]||{},useRef=cur.ref!==undefined?true:cur.value!==undefined?false:!!t.ref;
 const aliasNote=Object.entries(d.aliases||{}).filter(([,a])=>a.to===n).map(([o,a])=>`旧名 ${esc(o)} 保留到 V${esc(VV(a.until))} 之前`).join("；");
 const g=(d.groups||[]).find(x=>x.id===t.group),kind={color:"颜色",typography:"字体",spacing:"间距",radius:"圆角",shadow:"阴影"}[g&&g.category]||"Token";
 const m=modal({title:`编辑${kind} · ${n}`,body:`${infoBar(`${g&&g.label&&!g.label.startsWith(kind)?`${esc(g.label)} · `:""}当前 ${esc(t.resolved)} · 被 ${t.usedBy.components} 个组件、${t.usedBy.tokens} 个 Token 引用。确定后预览，「完成」时保存${aliasNote?`；${aliasNote}`:""}`)}<div class="ed-fields">
  <label class="full">命名<span style="display:flex;gap:8px"><input data-newname value="${esc(n)}" style="flex:1"><button type="button" class="btn btn-ghost" data-rename disabled>改名</button></span></label>
  <label class="full">方式<span style="display:flex;gap:16px;font-weight:400"><label style="flex-direction:row;align-items:center;gap:6px"><input type="radio" name="mode" value="ref" ${useRef?"checked":""}> 引用 Token</label><label style="flex-direction:row;align-items:center;gap:6px"><input type="radio" name="mode" value="value" ${useRef?"":"checked"}> 直接写值</label></span></label>
  <label class="full" data-ref-row>值<select data-ref>${tokenOptions(t.type,cur.ref??t.ref,n)}</select></label>
  <label class="full" data-val-row>值<input data-val value="${esc(cur.value??(t.ref?t.resolved:t.value))}"${/^[[{]/.test(t.value)?' placeholder="复合值写成 JSON"':""}></label>
  <label class="full">说明<textarea data-desc rows="4" placeholder="用在哪里">${esc(cur.description??t.description)}</textarea></label></div>`,
  foot:`<button class="btn btn-ghost" data-no>取消</button><button class="btn btn-primary" data-ok>确定</button>`});
 const sync=()=>{const ref=$('[name="mode"]:checked',m.el).value==="ref";$("[data-ref-row]",m.el).style.display=ref?"":"none";$("[data-val-row]",m.el).style.display=ref?"none":""};
 $$('[name="mode"]',m.el).forEach(r=>r.onchange=sync);sync();
 $("[data-newname]",m.el).oninput=e=>{const v=e.target.value.trim();$("[data-rename]",m.el).disabled=!v||v===n};
 $("[data-rename]",m.el).onclick=async()=>{const to=$("[data-newname]",m.el).value.trim();if(!to||to===n)return;if(!confirm(`把 ${n} 改名为 ${to}？\n改名立即写入草稿，所有引用跟着改；旧名在下一个主版本内仍可用。`))return;if(await structural({op:"rename-token",from:n,to},`已改名为 ${to}`))m.close()};$("[data-no]",m.el).onclick=m.close;
 $("[data-ok]",m.el).onclick=()=>{const ref=$('[name="mode"]:checked',m.el).value==="ref",e={};const desc=$("[data-desc]",m.el).value.trim();
  if(ref){const r=$("[data-ref]",m.el).value;if(r!==t.ref)e.ref=r}else{const v=$("[data-val]",m.el).value.trim();if(!v){toast("值不能为空");return}if(/^[[{]/.test(v)){try{JSON.parse(v)}catch(err){toast("复合值要写成 JSON");return}}if(t.ref||v!==t.value)e.value=v}
  if(desc!==t.description)e.description=desc;
  if(Object.keys(e).length)M.edits.tokens[n]=e;else delete M.edits.tokens[n];m.close();previewToken(n);tokenButtons(true);renderHead();
  if(e.ref!==undefined||e.value!==undefined)toast("已在页面上预览；点右上角「完成」保存到草稿")}}
/* 值改动先在页面上预览（色块、值文字、页面里的 CSS 变量），点「完成」写入草稿后刷新为草稿的试构建；「取消」时刷新还原 */
function tokenShown(n){const t=M.data.tokens[n],e=M.edits.tokens[n]||{};if(e.ref!==undefined)return tokenShown(e.ref);if(e.value!==undefined)return e.value;return t.ref?tokenShown(t.ref):t.resolved}
function previewToken(n){const d=M.data;if(!d)return;
 // 它自己和引用它的 Token（一层层往下）都按新值显示
 const names=[n];for(let i=0;i<names.length;i++)for(const [k,t] of Object.entries(d.tokens))if(t.ref===names[i]&&!names.includes(k))names.push(k);
 for(const k of names){const v=tokenShown(k),old=d.tokens[k].resolved;if(/^[[{]/.test(v))continue;
  document.documentElement.style.setProperty(`--${k}`,v);
  $$(`${TOKEN_SECS} [data-copy]`).forEach(el=>{if(tokenOf(el)!==k)return;
   if(el.dataset.shown===undefined)el.dataset.shown=old;const prev=el.dataset.shown;el.dataset.shown=v;
   if(el.dataset.copy===prev)el.dataset.copy=v;
   const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let x;(x=walk.nextNode());)if(x.nodeValue.trim().toLowerCase()===String(prev).toLowerCase())x.nodeValue=x.nodeValue.replace(x.nodeValue.trim(),v);
   if(d.tokens[k].type==="color")[el,...el.querySelectorAll("*")].forEach(x=>{if(x.classList.contains("tk-edit"))return;
    if(x.dataset.bgWas===undefined){if(!sameColor(getComputedStyle(x).backgroundColor,old))return;x.dataset.bgWas="1"}x.style.background=v})})}}
function sameColor(a,b){const c=document.createElement("canvas").getContext("2d");const f=v=>{c.fillStyle="#000";c.fillStyle=v;return c.fillStyle};return f(a)===f(b)}
/* 组件编辑弹窗：「样式」只读展示组件实际用到的样式（自己的 + 公共样式）；「文案」可编辑 */
const PROP_ZH={background:"背景","background-color":"背景",color:"文字颜色","border-color":"边框颜色",border:"边框","border-width":"边框粗细","border-style":"边框样式","border-top":"上边框","border-bottom":"下边框","border-left":"左边框","border-right":"右边框","border-radius":"圆角",padding:"内边距","padding-left":"左内边距","padding-right":"右内边距","padding-top":"上内边距","padding-bottom":"下内边距",margin:"外边距",gap:"间距","font-size":"字号","font-weight":"字重","font-family":"字体","line-height":"行高","letter-spacing":"字间距","box-shadow":"阴影",height:"高度",width:"宽度","min-width":"最小宽度","min-height":"最小高度","max-width":"最大宽度",opacity:"透明度",outline:"轮廓","outline-color":"轮廓颜色",fill:"填充",stroke:"描边",cursor:"鼠标样式","text-decoration":"文字装饰"};
const isColor=v=>/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(String(v).trim());
function styleRule(r,shared){const users=r.alsoUsedBy||[];
 return `<div class="sv-rule"><div class="sv-sel"><code>${esc(r.selector)}</code>${shared&&users.length?`<span class="sv-users" title="也用于：${esc(users.join("、"))}">共用 ${users.length + 1} 个组件</span>`:""}</div>
 ${r.declarations.map(x=>`<div class="sv-row"><span class="sv-k">${PROP_ZH[x.prop]?`${esc(PROP_ZH[x.prop])}<small>${esc(x.prop)}</small>`:esc(x.prop)}</span><span class="sv-v">${isColor(x.resolved)?`<i class="sv-sw" style="background:${esc(x.resolved)}"></i>`:""}${(x.tokens||[]).map(t=>`<b class="sv-tok">${esc(t)}</b>`).join("")}<span class="sv-val">${esc(x.resolved)}</span></span></div>`).join("")}</div>`}
function styleView(st){st=st||{own:[],shared:[]};
 if(!st.own.length&&!st.shared.length)return `<p class="ce-hint">无</p>`;
 const grp=(t,sub,list,shared)=>list.length?`<div class="sv-grp"><h4>${t}<span>${list.length} 条</span></h4>${sub?`<p class="sv-sub">${sub}</p>`:""}${list.map(r=>styleRule(r,shared)).join("")}</div>`:"";
 return `${grp("组件样式","",st.own,false)}${grp("公共样式","",st.shared,true)}`}
/* 编辑组件右侧：基础信息（名称、分类、类名、状态、Pixso 设计稿）/ 用法说明（先看，点编辑图标整体编辑；发布后给 Agent 看）/ 代码示意（引用的 Token） */
function componentPanes(k,el,group){const d=M.data&&M.data.components[k];if(!d)return null;const cur=M.edits.components[k]||{},dep=d.status==="deprecated";
 /* 停用 / 恢复：开关只改这个弹窗里的状态，点「保存」后和其他修改一起暂存，「完成」时写入草稿 */
 let st=cur.status||d.status||"stable";const stHint=()=>st===d.status?"":st==="deprecated"?"保存后停用：样式保留，旧页面不受影响；发布后 Agent 不再使用它":"保存后恢复使用";
 const docs=cur.docs||d.docs,lines=a=>(a||[]).join("\n"),ul=x=>(x||[]).length?`<ul>${x.map(t=>`<li>${esc(t)}</li>`).join("")}</ul>`:'<p class="unsaid">无</p>';
 const info=`<div data-pane="info"><dl class="ce-kv"><dt>名称</dt><dd>${esc(d.name)} <span class="ce-muted">${esc(d.enName)}</span></dd><dt>分类</dt><dd>${group&&!isFlat(D.components)?esc(group):'<span class="ce-muted0">暂无分类</span>'}</dd>
  <dt>状态</dt><dd><span class="ce-inline"><button type="button" role="switch" aria-checked="${st!=="deprecated"}" class="ce-switch ${st==="deprecated"?"":"on"}" data-st title="${st==="deprecated"?"恢复使用":"停用"}"><i></i></button><span class="ce-muted0" data-st-label>${st==="deprecated"?"已停用":"使用中"}</span>${dep&&st==="deprecated"?`<button type="button" class="ce-link danger" data-sop="delete" ${d.deprecationPublished?"":'disabled title="停用发布后才能删除"'}>删除</button>`:""}</span></dd></dl>
  <p class="ce-st-hint" data-st-hint ${stHint()?"":"hidden"}>${esc(stHint())}</p>
  <h4 class="ce-h">Pixso 设计稿</h4></div>`;
 const text=`<div data-pane="docs" style="display:none"><div data-docs-view><button type="button" class="ce-edit btn-edit" data-docs-edit>编辑</button>
  <div class="pd-doc"><h4>简介</h4><p>${esc(docs.summary)||'<span class="unsaid">无</span>'}</p><h4>适用场景</h4>${ul(docs.use)}<h4>禁止用法</h4>${ul(docs.dont)}</div></div>
  <div data-docs-form hidden><div class="ed-fields"><label class="full">简介<textarea data-sum rows="2">${esc(docs.summary)}</textarea></label><label class="full">适用场景<textarea data-use rows="6" placeholder="每行一条">${esc(lines(docs.use))}</textarea></label><label class="full">禁止用法<textarea data-dont rows="5" placeholder="每行一条">${esc(lines(docs.dont))}</textarea></label></div>
  <button type="button" class="ce-link" data-docs-cancel>取消编辑</button></div></div>`;
 const code=`<div data-pane="code" style="display:none">${styleView(d.styles)}</div>`;
 const body=$(".ce-r",el),pix=$('[data-pane="pixso"]',body);
 body.insertAdjacentHTML("afterbegin",`<div class="u-tabs ce-tabs">${[["info","基础信息"],["docs","用法说明"],["code","代码示意"]].map(([v,l],i)=>`<button type="button" data-tab="${v}" class="${i?"":"on"}">${l}</button>`).join("")}</div>${info}${text}${code}`);
 // Pixso 关联放进基础信息
 pix.removeAttribute("data-pane");pix.style.display="";$('[data-pane="info"]',body).appendChild(pix);
 const fire=()=>body.dispatchEvent(new Event("input",{bubbles:true}));
 body.addEventListener("click",async e=>{
  if(e.target.closest("[data-docs-edit]")){$("[data-docs-view]",body).hidden=true;$("[data-docs-form]",body).hidden=false;$("[data-sum]",body).focus();return}
  if(e.target.closest("[data-docs-cancel]")){$("[data-sum]",body).value=docs.summary||"";$("[data-use]",body).value=lines(docs.use);$("[data-dont]",body).value=lines(docs.dont);$("[data-docs-form]",body).hidden=true;$("[data-docs-view]",body).hidden=false;fire();return}
  const sw=e.target.closest("[data-st]");if(sw){st=st==="deprecated"?"stable":"deprecated";const on=st!=="deprecated";
   sw.classList.toggle("on",on);sw.setAttribute("aria-checked",String(on));sw.title=on?"停用":"恢复使用";$("[data-st-label]",body).textContent=on?"使用中":"已停用";
   const h=$("[data-st-hint]",body);h.textContent=stHint();h.hidden=!stHint();const del=$('[data-sop="delete"]',body);if(del)del.hidden=on;fire();return}
  const b=e.target.closest("[data-sop]");if(!b)return;const op=b.dataset.sop;
  if(op==="rename-class"){const to=$("[data-newclass]",body).value.trim();if(!to||to===d.rootClass)return toast("先填新类名");if(!confirm(`把类名 ${d.rootClass} 改为 ${to}？旧类名在下一个主版本前仍可用。`))return;await structural({op,component:d.id,from:d.rootClass,to},"类名已改")}
  else if(op==="delete"){if(!confirm(`删除 ${d.name}？发布后版本号升主版本。`))return;await structural({op:"delete",component:d.id},"已删除")}});
 body.addEventListener("click",e=>{const b=e.target.closest("[data-tab]");if(!b)return;$$("[data-tab]",body).forEach(x=>x.classList.toggle("on",x===b));$$("[data-pane]",body).forEach(p=>p.style.display=p.dataset.pane===b.dataset.tab?"":"none")});
 const collect=()=>{const decls=[];
  const split=t=>t.split("\n").map(x=>x.trim()).filter(Boolean),nd={summary:$("[data-sum]",body).value.trim(),use:split($("[data-use]",body).value),dont:split($("[data-dont]",body).value)};
  const docsChanged=JSON.stringify(nd)!==JSON.stringify({summary:d.docs.summary,use:d.docs.use,dont:d.docs.dont||[]});return {decls,docs:docsChanged?nd:undefined,status:st!==(d.status||"stable")?st:undefined}};
 const dirty=()=>{const c=collect(),was=M.edits.components[k];return c.decls.length>0||!!c.docs||!!c.status||!!was};
 const apply=()=>{const c=collect();if(c.docs&&!c.docs.summary){toast("简介不能为空");return false}if(c.decls.length||c.docs||c.status)M.edits.components[k]={...(c.decls.length?{decls:c.decls}:{}),...(c.docs?{docs:c.docs}:{}),...(c.status?{status:c.status,statusOf:d.id}:{})};else delete M.edits.components[k];return true};
 return {dirty,apply,watch:fn=>body.addEventListener("input",fn)||body.addEventListener("change",fn)}}
/* 变更与版本历史；管理员可回滚到历史版本（只移动指针，所有会话下一次生成起使用该版本） */
function openHistory(tab){const s=M.state,fmt=t=>new Date(t).toLocaleString();
 /* 工号显示成名字（后台从权限平台查到时），鼠标悬停看工号 */
 const who=id=>{const p=(s.people||{})[id];return p&&p.name&&p.name!==id?`<span title="工号 ${esc(id)}">${esc(p.name)}</span>`:esc(id)};
 const line=(c,meta)=>`<li>${esc(c.summary||c.kind)}${meta?`<span class="hist-by"> · ${who(c.by)} · ${esc(fmt(c.at))}</span>`:""}</li>`;
 /* 变更和版本历史用同一种卡片：标题行（版本号 + 标签）、灰色说明行、改动列表；列表和说明行左对齐 */
 const card=(title,chip,meta,items,action="")=>`<div class="hist-card"><div class="hist-h"><b>${title}${chip?` <span class="ver-chip">${chip}</span>`:""}</b>${action}</div><div class="hist-meta">${meta}</div>${items?`<ul class="hist-list">${items}</ul>`:""}</div>`;
 const changes=s.changes||[];
 const ch=changes.length?card(`V${esc(VV(s.nextVersion))}`,"待发布",`${changes.length} 项变更，发布后生效`,changes.map(c=>line(c,true)).join("")):"";
 const rel=[...(s.releases||[])].reverse().map(r=>card(`V${esc(VV(r.version))}`,r.current?"当前":"",`${esc(fmt(r.at))}${r.by?` · ${who(r.by)}`:""} · ${esc(r.note||"")}`,(r.changes||[]).map(c=>line(c,false)).join(""),!r.current&&s.canManage?`<button class="btn btn-ghost" data-rb="${esc(r.releaseId)}" data-v="${esc(VV(r.version))}">回滚到此版本</button>`:"")).join("");
 const m=modal({title:tab==="changes"?"自上次发布以来的变更":"版本历史",wide:true,body:tab==="changes"?(ch||"<p>没有未发布的变更。</p>"):(rel||"<p>还没有发布过。</p>"),foot:`<button class="btn btn-ghost" data-x>关闭</button>`});$("[data-x]",m.el).onclick=m.close;
 m.el.addEventListener("click",async e=>{const b=e.target.closest("[data-rb]");if(!b)return;if(!confirm(`回滚到 V${b.dataset.v}？所有会话下一次生成起使用这个版本，草稿不变。`))return;b.disabled=true;
  try{M.state=await api("/rollback",{releaseId:b.dataset.rb});toast(`已回滚到 V${b.dataset.v}`);m.close();renderHead()}catch(err){b.disabled=false;toast(err.message)}})}
/* ---- W9：Agent 提交的修改（待确认）：逐条看改了什么，接受或拒绝；接受后写入草稿并刷新网站 ---- */
/* ---- 待确认的修改（设计师视图）：左边改前 / 改后预览，右边基础信息 / 用法说明 / 代码；多条时最左侧是列表 ---- */
const PD_KIND={component:"组件",token:"Token",pattern:"页面骨架",guide:"文字规范"};
function openPending(){const list=[...(M.state.pending||[])];if(!list.length){toast("没有待确认的修改");return}
 let cur=list[0].id,tab="info",data=null,seq=0;
 const m=modal({title:`待确认的修改（${list.length}）`,cls:"pd-modal",body:`<div class="pd ${list.length>1?"multi":""}"><nav class="pd-list"></nav><div class="pd-main"></div></div>`,
  foot:`<button class="btn btn-ghost" data-rej>拒绝</button><button class="btn btn-primary" data-acc>接受</button>`,onClose:()=>{seq++;removeEventListener("message",onMsg)}});
 const main=$(".pd-main",m.el),nav=$(".pd-list",m.el);
 const renderList=()=>{$(".pd",m.el).classList.toggle("multi",list.length>1);
  nav.innerHTML=Object.keys(PD_KIND).map(k=>{const xs=list.filter(p=>p.kind===k);return xs.length?`<div class="pd-grp">${PD_KIND[k]} · ${xs.length}</div>${xs.map(p=>`<button class="pd-it ${p.id===cur?"on":""}" data-pick="${esc(p.id)}"><b>${esc(p.name||p.key)}</b><span>${esc(p.summary)}</span></button>`).join("")}`:""}).join("")};
 // 预览页高度：预览页里的脚本会把内容高度发上来
 const onMsg=e=>{const h=e.data&&e.data.pvHeight;if(!h)return;for(const f of $$(".pd-frame iframe",m.el))if(f.contentWindow===e.source)f.style.height=Math.max(h,120)+"px"};
 addEventListener("message",onMsg);
 const frame=(html,side)=>html?`<iframe sandbox="allow-scripts" data-side="${side}" title="${side==="b"?"改前":"改后"}" srcdoc="${esc(html)}"></iframe>`:`<div class="pd-none">改前没有这个${data&&data.kind==="token"?"Token":"组件"}</div>`;
 const stage=(side,inner,miss)=>`<div class="pd-frame ${side}"><span class="pd-cap">${side==="b"?"改前":"改后"}</span>${inner}${miss?`<div class="pd-miss" hidden>${miss}</div>`:""}</div>`;
 const badge=st=>st==="new"?`<span class="pd-tag new">新增</span>`:st==="changed"?`<span class="pd-tag warn">外观变化</span>`:st==="removed"?`<span class="pd-tag bad">已删除</span>`:`<span class="pd-tag">无变化</span>`;
 const verdict=d=>{const v=d.verdict;if(d.kind==="token")return d.affectedTotal?`<span class="pd-chip warn">影响 ${d.affectedTotal} 个组件</span>`:`<span class="pd-chip">没有组件用到</span>`;if(!v)return"";
  if(!v.total)return`<span class="pd-chip info">新组件 · ${v.added} 个组合</span>`;
  return v.changed||v.removed?`<span class="pd-chip warn">${v.changed?`${v.changed} 个现有组合外观变化`:""}${v.changed&&v.removed?" · ":""}${v.removed?`${v.removed} 个组合被删除`:""}</span>`:`<span class="pd-chip ok">${icon("check")}现有 ${v.total} 个组合外观不变</span>`};
 // ---- 左：预览 ----
 const left=d=>{
  if(d.kind==="component"){const g=d.gallery,sec=(t,n,body)=>`<div class="pd-sec"><h4>${t}${n?`<span>${n} 个组合</span>`:""}</h4>${body}</div>`,one=(html,cls)=>`<div class="pd-frame ${cls||"a"} solo"><iframe sandbox="allow-scripts" srcdoc="${esc(html)}"></iframe></div>`;
   return `<section class="pd-l">${g.added?sec("新增",d.verdict.added,one(g.added)):""}
    ${g.changedAfter?sec("外观变化",d.verdict.changed,`<div class="pd-two">${stage("b",frame(g.changedBefore,"b"))}${stage("a",frame(g.changedAfter,"a"))}</div>`):""}
    ${g.removed?sec("删除",d.verdict.removed,one(g.removed,"b")):""}
    ${g.plain?sec("外观无变化","",one(g.plain)):""}</section>`}
  if(d.kind==="token"){const t=d.token,sw=(x,side)=>`<div class="pd-sw ${side}"><span class="pd-cap">${side==="b"?"改前":"改后"}</span>${x?`<div class="pd-sw-v">${t.type==="color"?`<i style="background:${esc(x.resolved)}"></i>`:""}<div><b>${esc(x.resolved||x.value)}</b>${x.value!==x.resolved?`<small>${esc(x.value)}</small>`:""}</div></div>`:`<div class="pd-sw-v none">（无）</div>`}</div>`;
   return `<section class="pd-l"><div class="pd-swatch">${sw(t.before,"b")}<span class="pd-arrow">→</span>${sw(t.after,"a")}</div>
    <div class="pd-sub">受影响的组件${d.affectedTotal>d.affected.length?`<small>共 ${d.affectedTotal} 个，预览用到最多的 ${d.affected.length} 个</small>`:""}</div>
    ${d.affected.length?d.affected.map(c=>`<div class="pd-aff" data-show="${esc(c.show||"")}"><div class="pd-aff-n">${esc(c.name)} <small>${esc(c.enName)}</small></div><div class="pd-two">${stage("b",frame(c.before,"b"))}${stage("a",frame(c.after,"a"))}</div></div>`).join(""):`<p class="pd-empty">目前没有组件用到它</p>`}</section>`}
  if(d.kind==="pattern")return `<section class="pd-l"><div class="pd-two tall">${stage("b",frame(d.before,"b"))}${stage("a",frame(d.after,"a"))}</div></section>`;
  return `<section class="pd-l"><div class="pd-two">${stage("b",`<pre class="pd-text">${esc(d.text.before)||"（无）"}</pre>`)}${stage("a",`<pre class="pd-text">${esc(d.text.after)}</pre>`)}</div></section>`};
 // ---- 右：基础信息 / 用法说明 / 代码 ----
 const docsPane=d=>{if(d.kind==="token")return `<div class="pd-doc"><h4>说明</h4><p>${esc(d.token.description)||'<span class="unsaid">没有说明</span>'}</p></div>`;
  if(d.kind!=="component")return `<p class="pd-empty">这类修改没有用法说明</p>`;
  const a=d.docs.after||{},b=d.docs.before||{},ch=k=>JSON.stringify(a[k]??"")!==JSON.stringify(b[k]??"")&&d.docs.before?`<span class="pd-tag warn">已修改</span>`:"";
  const ul=x=>(x||[]).length?`<ul>${x.map(t=>`<li>${esc(t)}</li>`).join("")}</ul>`:'<p class="unsaid">无</p>';
  return `<div class="pd-doc"><h4>简介 ${ch("summary")}</h4><p>${esc(a.summary||"")||'<span class="unsaid">无</span>'}</p><h4>适用场景 ${ch("use")}</h4>${ul(a.use)}<h4>禁止用法 ${ch("dont")}</h4>${ul(a.dont)}</div>`};
 const val=v=>v===undefined?'<span class="unsaid">（无）</span>':esc(typeof v==="string"?v:JSON.stringify(v));
 const right=d=>`<aside class="pd-r"><div class="u-tabs pd-tabs">${[["info","基础信息"],["docs","用法说明"],["code","代码示意"]].map(([k,l])=>`<button data-tab="${k}" class="${tab===k?"on":""}">${l}</button>`).join("")}</div>
  <div class="pd-pane" data-pane="info" ${tab==="info"?"":"hidden"}><p class="pd-head">${esc(d.headline||d.summary)}</p>
   <dl class="pd-kv">${d.category?`<dt>分类</dt><dd>${esc(d.category)}</dd>`:""}<dt>时间</dt><dd>${esc(new Date(d.at).toLocaleString())}</dd><dt>修改方式</dt><dd>${esc(d.method||d.by)}</dd></dl></div>
  <div class="pd-pane" data-pane="docs" ${tab==="docs"?"":"hidden"}>${docsPane(d)}</div>
  <div class="pd-pane" data-pane="code" ${tab==="code"?"":"hidden"}><pre class="pd-json">${esc(d.json||"")}</pre></div></aside>`;
 const load=async()=>{const my=++seq;renderList();main.innerHTML=`<div class="pd-loading"><span class="pd-spin"></span>正在生成预览…</div>`;
  try{data=await api(`/pending/${encodeURIComponent(cur)}/preview`)}catch(e){if(my===seq)main.innerHTML=`<div class="pd-loading">${esc(e.message)}</div>`;return}
  if(my!==seq)return;main.innerHTML=`<div class="pd-body">${left(data)}${right(data)}</div>`;
  m.el.querySelector(".modal-head h3").innerHTML=`${esc(data.name)}${data.enName?` <small>${esc(data.enName)}</small>`:""}<span class="pd-count">${list.length>1?`待确认 ${list.length} 项`:"待确认"}</span>`;
  // Token：每个受影响组件显示真正用到这个 Token 的那个组合
  if(data.kind==="token")$$(".pd-aff",main).forEach(a=>{const k=a.dataset.show;if(k)$$("iframe",a).forEach(f=>f.addEventListener("load",()=>f.contentWindow.postMessage({dsShow:k},"*")))})};
 m.el.addEventListener("click",async e=>{
  const pick=e.target.closest("[data-pick]");if(pick){cur=pick.dataset.pick;load();return}
  const t=e.target.closest("[data-tab]");if(t){tab=t.dataset.tab;$$("[data-tab]",main).forEach(b=>b.classList.toggle("on",b===t));$$("[data-pane]",main).forEach(p=>p.hidden=p.dataset.pane!==tab);return}
  const go=e.target.closest("[data-goto]");if(go){e.preventDefault();m.close();document.getElementById(`components-${go.dataset.goto}`)?.scrollIntoView({behavior:"smooth",block:"center"});return}
  const acc=e.target.closest("[data-acc]"),rej=e.target.closest("[data-rej]"),b=acc||rej;if(!b)return;
  $$("[data-acc],[data-rej]",m.el).forEach(x=>x.disabled=true);
  try{M.state=await api(`/pending/${encodeURIComponent(cur)}/${acc?"accept":"reject"}`,{});
   if(acc){toast("已写入草稿，网站即将刷新");setTimeout(reloadKeep,600);return}
   list.splice(list.findIndex(x=>x.id===cur),1);renderHead();if(!list.length){m.close();return}cur=list[0].id;load()}
  catch(err){toast(err.message)}finally{$$("[data-acc],[data-rej]",m.el).forEach(x=>x.disabled=false)}});
 load()}
if(EMB)setInterval(async()=>{if(!M||M.editing||document.hidden||$(".modal"))return;try{const st=await api("/state");
 if(st.revision!==M.state.revision)return reloadKeep();
 if((st.pending||[]).length!==(M.state.pending||[]).length){M.state.pending=st.pending;renderHead()}}catch(e){}},4000);
function setEditing(on){M.editing=on;$("#app").classList.toggle("editing",on);tokenButtons(on);
 $$("#sec-components .ct-table").forEach(t=>t.classList.toggle("has-row-actions",on));
 $$("#sec-components .ct-row").forEach(r=>{const a=$(".ct-actions",r);if(a)a.remove();if(!on)return;
  const d=document.createElement("div");d.className="ct-actions";d.innerHTML=r.classList.contains("ct-th")?"操作":`<button class="cmp-edit btn-edit" data-link="${esc(r.dataset.key)}">编辑</button>`;r.appendChild(d)});
 renderHead();refreshMaps()}

async function pixsoStatus(){try{return (await api("/api/pixso/status")).status}catch(e){return "disconnected"}}
async function openEditor(k){const x=D.components.find(c=>c.key===k);if(!x)return;const old=M.draft[k];try{await loadDraftData()}catch(e){}let panes=null;const paneDirty=()=>!!panes&&panes.dirty();
 let url=old?old.url:"",fresh=null,busy=false,err="",seq=0,poll;
 const m=modal({title:`编辑组件 · ${x.zh} ${x.name}`,cls:"ce-modal",onClose:()=>{seq++;clearInterval(poll)},
  body:`<div class="ce"><section class="ce-l">${x.preview?`<iframe data-proto sandbox="allow-scripts" title="组件预览" src="${esc(x.preview)}"></iframe>`:`<div class="ce-empty">没有预览</div>`}</section>
  <aside class="ce-r"><div data-pane="pixso" style="display:none"><div class="ce-conn" data-conn hidden></div>
   <div class="link-ctl"><input data-url type="url" value="${esc(url)}" placeholder="Pixso 组件链接（含 item-id）"><button class="btn btn-ghost" data-resolve>关联</button></div>
   <p class="ed-feedback" data-fb aria-live="polite"></p>
   <div class="ce-design"><div class="ce-design-h"><b data-dname></b><span class="cmp2-tags" data-dtags></span></div><div class="cmp2-stage" data-dstage></div><div class="cmp2-meta" data-dmeta></div></div></div></aside></div>`,
  foot:`<button class="btn btn-ghost" data-no>取消</button><button class="btn btn-primary" data-save disabled>保存</button>`});
 const el=m.el;panes=componentPanes(k,el,x.group);const inp=$("[data-url]",el),f=$("[data-proto]",el);if(panes)panes.watch(()=>draw());else $('[data-pane="pixso"]',el).style.display="";if(f)f.addEventListener("load",()=>live(f));
 const draw=()=>{const v=inp.value.trim(),unlink=!!old&&!v,shown=fresh||(!busy&&!err&&v===(old&&old.url)?old:null);
  $("[data-fb]",el).className="ed-feedback"+(err?" error":"");$("[data-fb]",el).textContent=err||(busy?"正在读取…":unlink?"保存后解除关联":"");
  $("[data-resolve]",el).disabled=!v||busy;$("[data-resolve]",el).innerHTML=busy?'<span class="spin"></span>':shown||err?"重新关联":"关联";
  $("[data-dname]",el).textContent=busy?"正在读取…":shown?shown.designName:"未关联";
  $("[data-dtags]",el).innerHTML=shown?`${shown.library?`<span>${esc(shown.library)}</span>`:""}<span class="ok">${fresh?"已读取":"已关联"}</span>`:"";
  $("[data-dstage]",el).innerHTML=shown&&shown.previewUrl?`<img class="${shown.nodeType==="COMPONENT_SET"?"px-set":""}" src="${esc(shown.previewUrl)}" alt="${esc(shown.designName)}">`:`<div class="cmp2-empty">${busy?'<span class="spin"></span>':"—"}</div>`;
  $("[data-dmeta]",el).textContent=shown?[typeLabel(shown.nodeType),shown.width&&`${Math.round(shown.width)}×${Math.round(shown.height)}`,shown.variantCount&&`${shown.variantCount} 个变体`].filter(Boolean).join(" · "):"";
  $("[data-save]",el).disabled=busy||!(fresh&&fresh.url===v||fresh&&v===fresh.input||unlink||paneDirty());$("[data-save]",el).textContent=unlink?"解除关联":"保存"};
 const conn=async()=>{const st=await pixsoStatus(),c=$("[data-conn]",el);if(!c)return st;
  // 已连接时不占位；没连接时一行提示 + 按钮
  c.hidden=st==="connected";c.innerHTML=st==="connected"?"":`<span>${st==="authorizing"?"等待 Pixso 授权":"未连接 Pixso"}</span><button class="btn btn-text" data-connect>${st==="authorizing"?"重新打开授权页":"连接"}</button>`;
  const b=$("[data-connect]",c);if(b)b.onclick=async()=>{b.disabled=true;try{await api("/api/pixso/connect",{});clearInterval(poll);poll=setInterval(async()=>{if(await conn()==="connected")clearInterval(poll)},2000)}catch(e){err=e.message;draw()}finally{b.disabled=false}};return st};
 const resolve=async()=>{const v=inp.value.trim(),my=++seq;busy=true;err="";fresh=null;draw();
  try{const r=await api("/api/pixso/resolve",{url:v});if(my!==seq)return;fresh={...r.mapping,input:v}}catch(e){if(my!==seq)return;err=e.message;conn()}finally{if(my===seq){busy=false;draw()}}};
 inp.addEventListener("input",()=>{seq++;busy=false;fresh=null;err="";draw()});
 inp.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.isComposing&&inp.value.trim())resolve()});
 $("[data-resolve]",el).onclick=resolve;$("[data-no]",el).onclick=m.close;
 $("[data-save]",el).onclick=()=>{const v=inp.value.trim();if(panes&&!panes.apply())return;if(old&&!v)delete M.draft[k];else if(fresh){const {input,...mp}=fresh;M.draft[k]=mp}m.close();refreshMaps();renderHead()};
 conn();draw()}

async function done(){const b=$('[data-act="done"]');b.disabled=true;
 const content=Object.keys(M.edits.tokens).length+Object.keys(M.edits.components).length;
 /* 停用 / 恢复走结构性修改接口，其余内容修改走 /edits；先存内容，再逐个改状态 */
 const statuses=Object.values(M.edits.components).filter(c=>c.status).map(c=>({component:c.statusOf,status:c.status}));
 const comps=Object.fromEntries(Object.entries(M.edits.components).map(([k,{status,statusOf,...rest}])=>[k,rest]).filter(([,v])=>Object.keys(v).length));
 try{M.state=await api("/edits",{expectedRevision:M.state.revision,mappings:M.draft,tokens:M.edits.tokens,components:comps},"PUT");
  for(const x of statuses)M.state=await api("/structure",{op:"status",component:x.component,status:x.status,expectedRevision:M.state.revision});
  M.draft={...M.state.mappings};M.edits={tokens:{},components:{}};M.data=null;setEditing(false);toast("已保存到设计系统草稿");if(content)setTimeout(reloadKeep,600)}
 catch(e){b.disabled=false;toast(e.message)}}
function cancel(){if(editCount()&&!confirm("放弃本次编辑的修改？"))return;const previewed=Object.keys(M.edits.tokens).length;M.draft={...M.state.mappings};M.edits={tokens:{},components:{}};setEditing(false);if(previewed)reloadKeep()}
function publish(){const list=M.state.changes||[],risky=list.filter(c=>c.kind==="delete"||c.kind==="rename"),pend=(M.state.pending||[]).length;
 const m=modal({title:"发布设计系统",body:`${infoBar(`${M.state.version?`V${VV(M.state.version)} → V${VV(M.state.nextVersion)||"?"}`:`首次发布 V${VV(M.state.nextVersion)||"1.0"}`}。发布后所有会话下一次生成时使用新版本${list.length?"":M.state.unpublished?"；当前是回滚后的旧版本，发布后改用草稿内容":"；草稿和当前版本相同，会用当前工具包重新生成"}`)}${risky.length?infoBar(`删除 / 改名 ${risky.length} 项，升主版本${risky.some(c=>c.kind==="rename")?"；旧名在下一个主版本内保留":""}${risky.some(c=>c.kind==="delete")?"；旧页面里已删组件将没有样式":""}`,"warn"):""}${pend?infoBar(`还有 ${pend} 项 Agent 修改待确认，不随本次发布`,"warn"):""}
  ${list.length?`<p style="font-size:13px;margin:8px 0 4px">本次包含 ${list.length} 项变更：</p><ul class="pub-list">${list.map(c=>`<li><b>${esc(c.summary||c.kind)}</b> <span style="color:#888">· ${esc(c.by)}</span></li>`).join("")}</ul>`:""}
  <input class="pub-note" data-note maxlength="200" placeholder="发布说明（选填）"><div class="pub-steps" data-steps hidden></div>`,
  foot:`<button class="btn btn-ghost" data-no>取消</button><button class="btn btn-primary" data-ok>发布</button>`});
 $("[data-no]",m.el).onclick=m.close;
 $("[data-ok]",m.el).onclick=async()=>{const ok=$("[data-ok]",m.el),steps=$("[data-steps]",m.el);ok.disabled=true;$("[data-no]",m.el).disabled=true;ok.innerHTML='<span class="spin"></span> 发布中';steps.hidden=false;steps.className="pub-steps";steps.textContent="正在生成 Agent 版设计系统包并校验…";
  try{const r=await api("/publish",{note:$("[data-note]",m.el).value.trim(),expectedRevision:M.state.revision});M.state=r.state;M.draft={...M.state.mappings};steps.textContent=r.steps.join("\n");ok.textContent="完成";ok.disabled=false;ok.onclick=m.close;renderHead();refreshMaps();toast(`已发布 V${VV(M.state.version)}`)}
  catch(e){steps.className="pub-steps error";steps.textContent=e.message;ok.textContent="重试";ok.disabled=false;$("[data-no]",m.el).disabled=false}}}

if(M){
 /* 嵌在 Octo（跨域 iframe）里时，Electron 不会触发子 iframe 的 loading="lazy"，预览格永远不加载。
    改为以网站自己的滚动容器为基准做懒加载：进入可视范围（含前后 800px）才设置 src。 */
 const lazy=$$(".cp-frame[loading=lazy]");
 const io=window.IntersectionObserver?new IntersectionObserver(es=>es.forEach(e=>{if(!e.isIntersecting)return;const f=e.target;io.unobserve(f);if(f.dataset.src){f.src=f.dataset.src;delete f.dataset.src}}),{root:main,rootMargin:"800px 0px"}):null;
 lazy.forEach(f=>{f.removeAttribute("loading");if(!io)return;f.dataset.src=f.getAttribute("src");f.removeAttribute("src");io.observe(f)});
 renderHead();
 $("[data-pendbar]")?.addEventListener("click",e=>{const a=e.target.closest("[data-act]");if(a)openPending()});
$("[data-head]").addEventListener("click",e=>{if(e.target.closest("[data-back]"))return parent.postMessage({type:"dsm:back"},"*");
  const a=e.target.closest("[data-act]");if(!a||a.disabled)return;({edit:()=>setEditing(true),cancel,done,publish,pending:openPending,changes:()=>openHistory("changes"),history:()=>openHistory("history"),agent:()=>parent.postMessage({type:"dsm:agent-edit",id:EMB.id,name:M.state.name||D.name},"*")})[a.dataset.act]()});
 $("#sec-components").addEventListener("click",e=>{const b=e.target.closest("[data-link]");if(b&&M.editing)openEditor(b.dataset.link)})}
})();
