/* 组件预览格运行时（s5b_pack 打包进每个组件 html）：上方预览，下方「变体」「状态」两行切换。
   数据在 #pv-data：{keys, default, variants, states, omitted, combos:{组合: {cls, html}}, usages:[{label, cls, html}]}。
   地址后加 #k=v&k=v 打开指定组合，#use=N 打开第 N 个用法示例（校验脚本、状态一览图逐个打开时用）。 */
(function(){
var D=JSON.parse(document.getElementById('pv-data').textContent);
var g=document.getElementById('pv-stage'),host=g.querySelector('.pv-host'),barHost=document.getElementById('pv-bar');
/* 切换条放进 shadow DOM：源规范的全局样式（如 button{…}）影响不到它，它的样式也不会影响组件 */
var bar=barHost;if(barHost.attachShadow){var sr=barHost.attachShadow({mode:'open'}),cs=document.querySelector('style[data-pv="bar"]');sr.innerHTML='<style>:host{all:initial;display:block}'+(cs?cs.textContent:'')+'</style><div class="pvx-bar"></div>';bar=sr.querySelector('.pvx-bar')}
var esc=function(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var val=function(v){return v==='true'?true:v==='false'?false:v};
var key=function(st){return D.keys.map(function(k){return k+'='+st[k]}).join('&')};
var with1=function(st,k,v){var o={};for(var a in st)o[a]=st[a];o[k]=v;return o};
var has=function(st,k,v){return !!D.combos[key(with1(st,k,v))]};
/* 切到源规范没有的组合时，换成改动最少的已有组合 */
function fit(st,k){if(D.combos[key(st)])return st;var best=null,bd=1e9;
 Object.keys(D.combos).forEach(function(c){var o={};c.split('&').forEach(function(x){var i=x.indexOf('=');if(i>0)o[x.slice(0,i)]=val(x.slice(i+1))});
  if(k&&o[k]!==st[k])return;var d=D.keys.filter(function(a){return o[a]!==st[a]}).length;if(d<bd){bd=d;best=o}});return best||st}
var S;
function fromHash(){S={st:JSON.parse(JSON.stringify(D.default)),use:null};
 location.hash.slice(1).split('&').forEach(function(x){var i=x.indexOf('=');if(i<1)return;var k=x.slice(0,i),v=decodeURIComponent(x.slice(i+1));
  if(k==='use'&&D.usages[+v])S.use=+v;else if(D.keys.indexOf(k)>=0)S.st[k]=val(v)});
 S.st=fit(S.st)}
function seg(k,opts,cur){return '<span class="pvx-seg">'+opts.map(function(o){
 return '<button type="button" data-k="'+esc(k)+'" data-v="'+esc(JSON.stringify(o.value))+'" class="'+(cur===o.value&&S.use===null?'on':'')+'">'+esc(o.label)+'</button>'}).join('')+'</span>'}
function draw(){
 var T=D.states;
 /* 变体：每个取值都正常显示、可点；切过去后当前状态没有时，退回最接近的组合 */
 var v=D.variants.map(function(a){return '<span class="pvx-ctl"><span class="pvx-k">'+esc(a.label)+'</span>'+seg(a.key,a.options,S.st[a.key])+'</span>'}).join('');
 var u=D.usages.length?'<span class="pvx-ctl"><span class="pvx-k">用法示例</span><span class="pvx-seg">'+D.usages.map(function(x,i){return '<button type="button" data-u="'+i+'" class="'+(S.use===i?'on':'')+'">'+esc(x.label)+'</button>'}).join('')+'</span></span>':'';
 /* 状态：只列出当前变体下有的状态（没有的不显示，原因写在转化报告里）；只剩一个时照样显示 */
 var s=!T?'<span class="pvx-dflt">默认</span>':seg(T.key,T.options.filter(function(o){return has(S.st,T.key,o.value)}),S.st[T.key]);
 bar.innerHTML=(v||u?'<div class="pvx-row">'+v+u+'</div>':'')+'<div class="pvx-row'+(S.use!==null?' off':'')+'"><span class="pvx-ctl"><span class="pvx-k">状态</span>'+s+'</span></div>';
 var c=S.use!==null?D.usages[S.use]:D.combos[key(S.st)];
 host.className='pv-host '+(c.cls||'');host.style.zoom='';host.innerHTML=c.html;
 /* innerHTML 不执行片段里的 script，这里补上（个别源渲染结果带脚本） */
 [].forEach.call(host.querySelectorAll('script'),function(o){var n=document.createElement('script');n.textContent=o.textContent;o.parentNode.replaceChild(n,o)});
 resize();report()}
bar.addEventListener('click',function(e){var b=e.target.closest('button');if(!b||b.disabled)return;
 if(b.dataset.u!==undefined){var i=+b.dataset.u;S.use=S.use===i?null:i}
 else{S.use=null;var k=b.dataset.k;S.st=fit(with1(S.st,k,JSON.parse(b.dataset.v)),k)}
 draw()});
/* 按内容宽度排版的组件（表格、顶部导航）在窄框里会被挤得逐字换行或超出：按自然宽度排版，再整体缩小到放得下 */
function resize(){var h=host;h.style.zoom='';h.style.width='';h.style.flex='';h.style.maxWidth='';var a=g.clientWidth-48,h1=h.getBoundingClientRect().height,sw=h.scrollWidth;h.style.flex='none';h.style.maxWidth='none';h.style.width='max-content';var r=h.getBoundingClientRect();if((h1>r.height*1.5+20||sw>a+2)&&r.width>a){h.style.width=r.width+'px';h.style.zoom=a/r.width}else{h.style.width='';h.style.flex='';h.style.maxWidth=''}}
/* 整页（预览 + 切换条）高度上报给网站，单元格随之变高 */
function report(){try{parent.postMessage({pvHeight:Math.ceil(document.body.getBoundingClientRect().height)},'*')}catch(e){}}
addEventListener('resize',function(){resize();report()});
addEventListener('load',function(){resize();report();setTimeout(report,400);setTimeout(report,1200)});
addEventListener('hashchange',function(){fromHash();draw()});
if(window.ResizeObserver)new ResizeObserver(report).observe(document.body);
fromHash();draw();
})();
