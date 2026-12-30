export const MODEL_EDIT_BRIDGE_SCRIPT = `<script data-od-model-edit-bridge>(function(){

function me_runBridge() {
  var me_enabled = false;
  var me_canvasMode = false;
  var me_dynamic = false;
  var me_componentFlag = null;
  var me_htmlFlag = null;
  var me_includeDocumentSelector = false;
  var me_annotateNextId = -1;

  var me_depth = 0;
  (function() {
    var f = window.frameElement;
    while (f) { me_depth++; var w = f.ownerDocument.defaultView; f = w ? w.frameElement : null; }
  })();
  var me_idPrefix = me_depth > 0 ? 'if' + me_depth + '-' : '';

  function me_getOffsetToTop() {
    var x = 0, y = 0;
    var f = window.frameElement;
    while (f) {
      var r = f.getBoundingClientRect();
      x += r.left;
      y += r.top;
      var w = f.ownerDocument.defaultView;
      f = w ? w.frameElement : null;
    }
    return { x: x, y: y };
  }

  var me_trackId = null;
  var me_trackRaf = 0;
  var me_trackRo = null;
  function me_trackSend() {
    if (!me_trackId) return;
    var el = document.querySelector('[data-od-id="' + me_trackId + '"]');
    if (!el) return;
    var r = el.getBoundingClientRect();
    var off = me_getOffsetToTop();
    window.parent.postMessage({ type: 'od:rect-update', elementId: me_trackId, rect: { x: r.left + off.x, y: r.top + off.y, width: r.width, height: r.height } }, '*');
  }
  function me_trackRefresh() {
    if (me_trackRaf) cancelAnimationFrame(me_trackRaf);
    me_trackRaf = requestAnimationFrame(function() { me_trackRaf = 0; me_trackSend(); });
  }
  function me_startTrack(id) {
    me_stopTrack();
    me_trackId = id;
    me_trackSend();
    window.addEventListener('scroll', me_trackRefresh, true);
    window.addEventListener('resize', me_trackRefresh);
    if (typeof ResizeObserver !== 'undefined' && document.documentElement) {
      me_trackRo = new ResizeObserver(function() { me_trackRefresh(); });
      me_trackRo.observe(document.documentElement);
      var el = document.querySelector('[data-od-id="' + id + '"]');
      if (el) me_trackRo.observe(el);
    }
  }
  function me_stopTrack() {
    if (me_trackId) {
      window.removeEventListener('scroll', me_trackRefresh, true);
      window.removeEventListener('resize', me_trackRefresh);
      if (me_trackRo) { me_trackRo.disconnect(); me_trackRo = null; }
      if (me_trackRaf) { cancelAnimationFrame(me_trackRaf); me_trackRaf = 0; }
      me_trackId = null;
    }
  }

  function me_tagLabel(el) {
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

  function me_buildSelector(el) {
    var parts = [];
    var cur = el;
    for (var i = 0; i < 5 && cur && cur !== document.body && cur !== document.documentElement; i++) {
      parts.unshift(me_tagLabel(cur));
      cur = cur.parentElement;
    }
    var frameEl = window.frameElement;
    while (frameEl) {
      parts.unshift('>>>');
      var parentDoc = frameEl.ownerDocument;
      cur = frameEl;
      for (var j = 0; j < 5 && cur && cur !== parentDoc.body && cur !== parentDoc.documentElement; j++) {
        parts.unshift(me_tagLabel(cur));
        cur = cur.parentElement;
      }
      var parentWin = parentDoc.defaultView;
      frameEl = parentWin ? parentWin.frameElement : null;
    }
    return parts.join(' > ').replace(/ > >>> > /g, ' >>> ');
  }

  function me_documentSelector(el) {
    var parts = [];
    for (var cur = el; cur && cur !== document.body; cur = cur.parentElement) {
      var tag = cur.localName;
      if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(tag)) return;
      if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(cur.id) && document.querySelectorAll('#' + cur.id).length === 1) {
        return [tag + '#' + cur.id].concat(parts).join(' > ');
      }
      var index = 1;
      for (var sibling = cur.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === tag && sibling.namespaceURI === cur.namespaceURI) index++;
      }
      parts.unshift(tag + ':nth-of-type(' + index + ')');
    }
    if (cur === document.body) return ['body'].concat(parts).join(' > ');
  }

  function me_ensureAnnotatedId(el) {
    if (!el || !el.getAttribute) return null;
    var id = el.getAttribute('data-od-id');
    if (id) return id;
    var tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HEAD') return null;
    if (me_annotateNextId < 0) {
      var els = document.querySelectorAll('[data-od-id]');
      for (var i = 0; i < els.length; i++) {
        var attr = els[i].getAttribute('data-od-id');
        if (attr && attr.indexOf(me_idPrefix + 'el-') === 0) {
          var n = parseInt(attr.substring((me_idPrefix + 'el-').length), 10);
          if (!isNaN(n) && n > me_annotateNextId) me_annotateNextId = n;
        }
      }
    }
    me_annotateNextId++;
    id = me_idPrefix + 'el-' + me_annotateNextId;
    el.setAttribute('data-od-id', id);
    return id;
  }

  function me_annotateRendered() {
    function walk(el) {
      if (el.nodeType !== 1) return;
      var tag = el.tagName ? el.tagName.toUpperCase() : '';
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HEAD') return;
      // bridge 注入的 overlay（评论/评估图钉）不是页面内容：不打 data-od-id，
      // 否则 hover 轮廓纯 CSS（[data-od-id]:hover）会给图钉画边框
      if (el.hasAttribute && (el.hasAttribute('data-od-comment-pin') || el.hasAttribute('data-od-assessment-pin'))) return;
      me_ensureAnnotatedId(el);
      for (var i = 0; i < el.children.length; i++) walk(el.children[i]);
    }
    walk(document.body);
  }

  // ── 语义名推导（hover 标签/工具条/撤销 toast 共用；优先级与渲染端 utils/element-label.ts 一致）──
  var me_TAG_LABELS = { a: '链接', img: '图片', svg: '图标', button: '按钮', input: '输入框', select: '下拉框', h1: '标题', h2: '标题', h3: '标题', h4: '标题', h5: '标题', h6: '标题', p: '段落', span: '文本', li: '列表项', ul: '列表', ol: '列表', table: '表格', video: '视频', audio: '音频', canvas: '画布', form: '表单', nav: '导航', header: '页头', footer: '页脚', section: '区块', article: '文章', aside: '侧栏', label: '标签' };
  function me_clipText(t, n) {
    var clean = (t || '').replace(/\\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > n ? clean.slice(0, n) + '…' : clean;
  }
  function me_semanticLabel(el, tag, allText) {
    var named = el.getAttribute('data-name') || el.getAttribute('data-od-label') || el.getAttribute('aria-label') || el.getAttribute('title');
    if (named && named.trim()) { var c = named.trim(); return c.length > 20 ? c.slice(0, 20) + '…' : c; }
    var alt = el.getAttribute('alt');
    if (alt && alt.trim()) { var a = alt.trim(); return a.length > 20 ? a.slice(0, 20) + '…' : a; }
    var fromText = me_clipText(allText, 12);
    if (fromText) return fromText;
    if (me_TAG_LABELS[tag]) return me_TAG_LABELS[tag];
    return tag ? '<' + tag + '>' : '元素';
  }
  function me_elementPath(el) {
    var labels = [];
    var cur = el;
    while (cur && cur !== document.body && labels.length < 3) {
      var t = cur.tagName ? cur.tagName.toLowerCase() : '';
      if (t === 'script' || t === 'style') break;
      labels.unshift(me_semanticLabel(cur, t, cur.textContent || ''));
      cur = cur.parentElement;
    }
    return labels.join(' · ');
  }

  function me_buildTarget(el, selectionKind, componentType, htmlType) {
    if (!el || !el.getAttribute) return null;
    var id = me_ensureAnnotatedId(el);
    if (!id) return null;
    var tag = el.tagName.toLowerCase();
    var r = el.getBoundingClientRect();
    var off = me_getOffsetToTop();
    var rect = { left: r.left + off.x, top: r.top + off.y, width: r.width, height: r.height };
    var computed = window.getComputedStyle(el);
    var directTextParts = [];
    for (var i = 0; i < el.childNodes.length; i++) {
      var node = el.childNodes[i];
      if (node.nodeType === 3 && node.textContent && node.textContent.trim()) directTextParts.push(node.textContent.trim());
    }
    var directText = directTextParts.join(' ');
    var allText = el.textContent || '';
    var elementKind = 'container';
    if (tag === 'a') elementKind = 'link';
    else if (tag === 'img') elementKind = 'image';
    else if (allText.trim() && el.children.length === 0) elementKind = 'text';
    else if (['label','button','span','p','div'].indexOf(tag) >= 0 && directText.trim()) elementKind = 'mixed';
    var styles = {};
    var styleProps = ['fontFamily','fontSize','fontWeight','fontStyle','textDecoration','color','textAlign','lineHeight','letterSpacing','width','height','minHeight','gap','flexDirection','justifyContent','alignItems','backgroundColor','opacity','padding','paddingTop','paddingRight','paddingBottom','paddingLeft','margin','marginTop','marginRight','marginBottom','marginLeft','border','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth','borderStyle','borderColor','borderRadius','boxShadow','filter','backdropFilter','backgroundImage','overflow','borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius','verticalAlign'];
    styleProps.forEach(function(p) { styles[p] = computed[p] || ''; });
    if (me_includeDocumentSelector) styles.display = computed.display || '';
    var attributes = {};
    var attrNames = ['class','id','href','src','alt','title','data-od-label','aria-label','data-icon-name','data-icon-id','data-icon-custom','data-icon-src','data-icon-size','data-icon-style','data-icon-color'];
    if (me_htmlFlag) attrNames.push(me_htmlFlag);
    if (me_componentFlag) attrNames.push(me_componentFlag);
    attrNames.forEach(function(name) { var val = el.getAttribute(name); if (val) attributes[name] = val; });
    return {
      dataOdId: id, tagName: tag, className: el.getAttribute('class') || '', attributes: attributes, styles: styles,
      outerHTML: el.outerHTML.slice(0, 500), rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      text: (elementKind === 'mixed' ? directText : allText).trim().slice(0, 200), selector: me_buildSelector(el),
      label: me_semanticLabel(el, tag, (elementKind === 'mixed' ? directText : allText)),
      path: me_elementPath(el),
      htmlHint: el.outerHTML.slice(0, Math.min(200, el.outerHTML.indexOf('>') + 1)),
      isLayoutContainer: el.children.length > 0, elementKind: elementKind, selectionKind: selectionKind,
      componentType: componentType || undefined, htmlType: htmlType || undefined,
      ...(me_includeDocumentSelector && window.parent === window.top ? { documentSelector: me_documentSelector(el) } : {})
    };
  }

  function me_clearSelected() {
    var selected = document.querySelectorAll('[data-od-edit-selected]');
    for (var i = 0; i < selected.length; i++) selected[i].removeAttribute('data-od-edit-selected');
  }
  function me_setSelected(el) { me_clearSelected(); if (el) el.setAttribute('data-od-edit-selected', 'true'); }

  // ── Bridge 注入的 overlay 元素（评论/评估图钉）不是页面内容——
  //    点选/hover/双击一律跳过（不 preventDefault 不 stopPropagation，让图钉自身的监听正常执行）──
  function me_isBridgeOverlay(el) {
    if (!el || !el.closest) return false
    return !!el.closest('[data-od-comment-pin],[data-od-assessment-pin]')
  }

  function me_handleMouseDown(ev) {
    if (!me_enabled) return
    if (me_isBridgeOverlay(ev.target)) return
    ev.preventDefault()
  }

  // ── 双击原位改文字（画布直接编辑；逻辑移植自旧 edit bridge 的 makeEditable）──
  var me_editingText = null;
  function me_handleDblClick(ev) {
    if (!me_enabled || me_editingText) return;
    if (me_isBridgeOverlay(ev.target)) return;
    // 动态页面（脚本渲染）：原位改字写回会丢（刷新还原），由父窗口引导走评论/问 Octo
    if (me_dynamic) return;
    ev.preventDefault(); ev.stopPropagation();
    var el = ev.target;
    var elTag = el && el.tagName ? el.tagName.toLowerCase() : '';
    if (elTag === 'path' || elTag === 'circle' || elTag === 'rect' || elTag === 'g') {
      var svgParent = el.closest ? el.closest('svg') : null;
      if (svgParent) el = svgParent;
    }
    if (!el || !el.getAttribute) return;
    var probe = me_buildTarget(el, 'native', null, null);
    if (!probe) return;
    if (probe.elementKind !== 'text' && probe.elementKind !== 'mixed' && probe.elementKind !== 'link') return;
    me_setSelected(el);
    me_makeEditable(el, probe.dataOdId);
  }
  function me_makeEditable(el, id) {
    var before = el.textContent || '';
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('data-od-editing', 'true');
    me_editingText = el;
    try { el.focus(); } catch (e) {}
    try {
      var range = document.createRange();
      range.selectNodeContents(el);
      var sel = window.getSelection();
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    } catch (e) {}
    function finish(restored) {
      if (me_editingText === el) me_editingText = null;
      el.removeEventListener('blur', onBlur);
      el.removeEventListener('keydown', onKey);
      el.removeAttribute('contenteditable');
      el.removeAttribute('data-od-editing');
      if (restored) {
        el.textContent = before;
        me_dynTakeRecords();
      }
      var after = el.textContent || '';
      if (!restored && after.trim() !== before.trim()) {
        window.parent.postMessage({ type: 'od:me-text-commit', id: id, value: after, before: before }, '*');
      }
    }
    function onBlur() { finish(false); }
    function onKey(ke) {
      ke.stopPropagation();
      if (ke.key === 'Enter') { ke.preventDefault(); el.blur(); }
      else if (ke.key === 'Escape') { ke.preventDefault(); finish(true); }
    }
    el.addEventListener('blur', onBlur);
    el.addEventListener('keydown', onKey);
  }

  // ── hover 上报（语义名淡框；编辑文字/禁用时不上报）──
  var me_hoverEl = null;
  function me_handlePointerOver(ev) {
    if (!me_enabled || me_editingText) return;
    if (me_isBridgeOverlay(ev.target)) return;
    var el = ev.target;
    if (!el || !el.getAttribute) return;
    if (el === me_hoverEl) return;
    me_hoverEl = el;
    var id = me_ensureAnnotatedId(el);
    if (!id) return;
    var r = el.getBoundingClientRect();
    var off = me_getOffsetToTop();
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    window.parent.postMessage({
      type: 'od:me-hover',
      target: {
        dataOdId: id,
        label: me_semanticLabel(el, tag, el.textContent || ''),
        rect: { x: r.left + off.x, y: r.top + off.y, width: r.width, height: r.height }
      }
    }, '*');
  }
  function me_handlePointerOut(ev) {
    if (!me_enabled || !me_hoverEl) return;
    var rt = ev.relatedTarget;
    if (!rt || !(rt === me_hoverEl || (me_hoverEl.contains && me_hoverEl.contains(rt)))) {
      me_hoverEl = null;
      window.parent.postMessage({ type: 'od:me-hover', target: null }, '*');
    }
  }

  // ── 键盘转发（Esc/Enter/Delete/Backspace/复制/移动/撤销重做保存/工具键，语义由父窗口决定）──
  function me_handleKey(ev) {
    if (!me_enabled || me_editingText) return;
    var t = ev.target;
    if (t && t !== document.body && t !== document.documentElement) {
      if (t.isContentEditable) return;
      var tag = t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    }
    var mod = ev.metaKey || ev.ctrlKey;
    var fwd = false;
    if (ev.key === 'Escape' || ev.key === 'Enter' || ev.key === 'Delete' || ev.key === 'Backspace') fwd = true;
    else if (mod && ev.key.toLowerCase() === 'd') fwd = true;
    else if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) fwd = true;
    else if (mod && (ev.key.toLowerCase() === 'z' || ev.key.toLowerCase() === 'y' || ev.key.toLowerCase() === 's')) fwd = true;
    else if (!mod && !ev.altKey && !ev.shiftKey) {
      var k = ev.key.toLowerCase();
      if (k === 'v' || k === 'h' || k === 'c' || k === 'p' || k === 'i' || ev.key === '/') fwd = true;
    }
    if (!fwd) return;
    ev.preventDefault();
    window.parent.postMessage({ type: 'od:me-key', key: ev.key, mod: mod, alt: ev.altKey, shift: ev.shiftKey }, '*');
  }

  // ── 滚轮转发（M11.2：跨 origin 的 iframe 内滚轮事件无法冒泡到父窗口——
  //    mod+wheel 缩放由 bridge 转发；抓手模式的拖拽平移见 me_handlePan*（拖拽在 iframe 内滚动文档）──
  var me_panMode = false;
  var me_panActive = false;
  var me_panLast = null;
  function me_handlePanDown(ev) {
    if (!me_panMode || ev.button !== 0) return;
    if (me_isBridgeOverlay(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('button, input, textarea, [contenteditable="true"]')) return;
    me_panActive = true;
    me_panLast = { x: ev.clientX, y: ev.clientY };
    document.body.style.userSelect = 'none';
    document.documentElement.style.cursor = 'grabbing';
    ev.preventDefault();
  }
  function me_handlePanMove(ev) {
    if (!me_panActive || !me_panLast) return;
    var dx = ev.clientX - me_panLast.x;
    var dy = ev.clientY - me_panLast.y;
    me_panLast = { x: ev.clientX, y: ev.clientY };
    // 拖拽方向反向滚动：iframe 内文档跟手滚动（任何 zoom 下都有可见效果）
    window.scrollBy(-dx, -dy);
    // 父侧同步：zoom>1 时容器溢出，父容器平移
    window.parent.postMessage({ type: 'od:pan-delta', dx: -dx, dy: -dy }, '*');
  }
  function me_handlePanUp() {
    if (!me_panActive) return;
    me_panActive = false;
    me_panLast = null;
    document.body.style.userSelect = '';
    document.documentElement.style.cursor = me_panMode ? 'grab' : '';
  }
  function me_handleWheel(ev) {
    if (!me_enabled || me_editingText) return;
    var mod = ev.metaKey || ev.ctrlKey;
    if (!mod && !me_panMode) return;
    ev.preventDefault();
    window.parent.postMessage({ type: 'od:me-wheel', deltaX: ev.deltaX, deltaY: ev.deltaY, ctrl: mod }, '*');
  }

  function me_handleClick(ev) {
    if (!me_enabled) return;
    // 图钉点击只走图钉自身的线程打开逻辑（不做选中、不拦截）
    if (me_isBridgeOverlay(ev.target)) return;
    ev.preventDefault(); ev.stopPropagation();
    me_clearSelected();
    var el = ev.target;
    if (me_componentFlag) {
      var node = el;
      while (node && node !== document.documentElement) {
        if (node.hasAttribute && node.hasAttribute(me_componentFlag)) {
          var componentType = node.getAttribute(me_componentFlag);
          var target = me_buildTarget(node, 'component', componentType, null);
          if (target) { me_setSelected(node); window.parent.postMessage({ type: 'od:model-edit-selected', target: target }, '*'); return; }
        }
        node = node.parentElement;
      }
    }
    var htmlType = null;
    if (me_htmlFlag && el.hasAttribute && el.hasAttribute(me_htmlFlag)) htmlType = el.getAttribute(me_htmlFlag);
    var nativeEl = el;
    var elTag = el.tagName && el.tagName.toLowerCase();
    if (elTag && ['path','circle','rect','line','polyline','polygon','g','defs','use','text','tspan','linearGradient','radialGradient','stop','filter','mask','clippath','pattern','symbol','image','foreignobject','ellipse'].indexOf(elTag) >= 0) {
      var svgParent = el.closest('svg');
      if (svgParent) nativeEl = svgParent;
    }
    // 点空白处取消选中：目标是 body/html 或无 annotated 祖先 → 上报 null
    if (nativeEl === document.body || nativeEl === document.documentElement || !nativeEl.closest('[data-od-id]')) {
      window.parent.postMessage({ type: 'od:model-edit-selected', target: null }, '*');
      return;
    }
    var nativeTarget = me_buildTarget(nativeEl, 'native', null, htmlType);
    if (nativeTarget) { me_setSelected(nativeEl); window.parent.postMessage({ type: 'od:model-edit-selected', target: nativeTarget }, '*'); }
  }

  function me_injectIntoIframe(iframe) {
    try {
      if (iframe.getAttribute('data-od-me-injected')) return;
      var doc = iframe.contentDocument;
      if (!doc) return;
      iframe.setAttribute('data-od-me-injected', 'true');
      var script = doc.createElement('script');
      script.textContent = '(' + me_runBridge.toString() + ')();';
      (doc.head || doc.body || doc.documentElement).appendChild(script);
    } catch(e) {}
  }

  function me_injectNestedIframes() {
    if (!me_enabled) return;
    var iframes = document.querySelectorAll('iframe:not([data-od-me-injected])');
    for (var i = 0; i < iframes.length; i++) {
      me_injectIntoIframe(iframes[i]);
      (function(iframe) { iframe.addEventListener('load', function() { me_injectIntoIframe(iframe); }); })(iframes[i]);
    }
  }

  function me_forwardToNestedIframes(d) {
    var iframes = document.querySelectorAll('iframe[data-od-me-injected]');
    for (var i = 0; i < iframes.length; i++) {
      try { iframes[i].contentWindow.postMessage(d, '*'); } catch(e) {}
    }
  }

  function me_applySelectionStyle(s) {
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

  // 滚动位置自愈：sessionStorage 持久化，重载后自动恢复（局部修改保存触发 iframe 重载后回到用户浏览位置）。
  // key 用 pathname（不含 ?v=refreshKey，query 每次刷新都变）；local://（桌面）与 srcdoc（web, allow-same-origin）
  // 的 sessionStorage 均跨 reload 持久。
  var me_scrollKey = 'od-scroll:' + location.pathname;
  var me_scrollTimer = null;
  function me_saveScroll() {
    if (me_scrollTimer) return;
    me_scrollTimer = setTimeout(function() {
      me_scrollTimer = null;
      if (!me_enabled) return; // 只记录局部修改会话内的滚动
      try { sessionStorage.setItem(me_scrollKey, JSON.stringify({ x: window.scrollX || 0, y: window.scrollY || 0 })); } catch (e) {}
    }, 150);
  }
  window.addEventListener('scroll', me_saveScroll, true);

  // 注入即恢复（bridge 是文档脚本，load 前执行；内容可能未渲染完 → rAF 重试至多 120 帧）
  (function() {
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(me_scrollKey) || 'null'); } catch (e) {}
    if (!saved || (!saved.x && !saved.y)) return;
    var n = 0;
    var root = document.documentElement;
    var prevBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto'; // 页面可能启用 smooth 滚动（html{scroll-behavior:smooth}），逐帧重试会与其打架，恢复期间禁用
    (function tryScroll() {
      window.scrollTo(saved.x || 0, saved.y || 0);
      var maxY = Math.max(0, root.scrollHeight - window.innerHeight);
      if (Math.abs(window.scrollY - saved.y) <= 2 || saved.y >= maxY - 2 || ++n > 120) {
        root.style.scrollBehavior = prevBehavior;
        return;
      }
      requestAnimationFrame(tryScroll);
    })();
  })();

  function me_applyMode(enabled) {
    me_enabled = enabled;
    document.documentElement.toggleAttribute('data-od-edit-mode', me_enabled);
    // canvasEditing（画布直接编辑）：hover/选中轮廓由父窗口 SelectionOverlay 渲染，
    // CSS 轮廓经 :not([data-od-canvas-mode]) 门控屏蔽，避免双层边框
    document.documentElement.toggleAttribute('data-od-canvas-mode', me_enabled && me_canvasMode);
    if (me_enabled) {
      me_annotateRendered();
      document.body.addEventListener('mousedown', me_handleMouseDown, true);
      document.body.addEventListener('click', me_handleClick, true);
      document.body.addEventListener('dblclick', me_handleDblClick, true);
      document.body.addEventListener('pointerover', me_handlePointerOver, true);
      document.body.addEventListener('pointerout', me_handlePointerOut, true);
      document.addEventListener('keydown', me_handleKey, true);
      document.addEventListener('wheel', me_handleWheel, { capture: true, passive: false });
      me_injectNestedIframes();
    } else {
      document.body.removeEventListener('mousedown', me_handleMouseDown, true);
      document.body.removeEventListener('click', me_handleClick, true);
      document.body.removeEventListener('dblclick', me_handleDblClick, true);
      document.body.removeEventListener('pointerover', me_handlePointerOver, true);
      document.body.removeEventListener('pointerout', me_handlePointerOut, true);
      document.removeEventListener('keydown', me_handleKey, true);
      document.removeEventListener('wheel', me_handleWheel, { capture: true });
      me_clearSelected();
      me_hoverEl = null;
      me_forwardToNestedIframes({ type: 'od:model-edit-mode', enabled: false });
    }
  }

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d) return;
    // Relay messages from nested iframes to parent
    if (ev.source !== window.parent && ev.source !== window) {
      if (d.type === 'od:model-edit-selected' || d.type === 'od:rect-update' || d.type === 'od:me-hover' || d.type === 'od:me-key' || d.type === 'od:me-text-commit' || d.type === 'od:element-created' || d.type === 'od:element-exists-result' || d.type === 'od:element-tree-result') {
        window.parent.postMessage(d, '*');
        return;
      }
    }
    if (d.type === 'od:model-edit-mode') {
      me_componentFlag = d.componentFlag || null;
      me_htmlFlag = d.htmlFlag || null;
      me_canvasMode = d.canvasMode === true;
      me_dynamic = d.dynamic === true;
      me_includeDocumentSelector = d.includeDocumentSelector === true;
      me_applyMode(d.enabled);
      me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:pan-mode') {
      me_panMode = d.enabled === true;
      me_panActive = false;
      me_panLast = null;
      document.documentElement.style.cursor = me_panMode ? 'grab' : '';
      if (me_panMode) {
        document.addEventListener('pointerdown', me_handlePanDown, true);
        document.addEventListener('pointermove', me_handlePanMove, true);
        document.addEventListener('pointerup', me_handlePanUp, true);
      } else {
        document.body.style.userSelect = '';
        document.removeEventListener('pointerdown', me_handlePanDown, true);
        document.removeEventListener('pointermove', me_handlePanMove, true);
        document.removeEventListener('pointerup', me_handlePanUp, true);
      }
      me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:model-edit-clear') { me_clearSelected(); me_forwardToNestedIframes(d); return; }
    if (d.type === 'od:edit-attr') {
      var attrEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (attrEl) attrEl.setAttribute(d.attr, d.value); else me_forwardToNestedIframes(d);
      return;
    }
    // ── 选中导航（画布直接编辑：Esc 选父级 / Enter 选子元素 / 图层树选中）──
    if (d.type === 'od:select-ancestor') {
      var ancCur = document.querySelector('[data-od-id="' + d.elementId + '"]');
      var ancEl = ancCur && ancCur.parentElement ? ancCur.parentElement.closest('[data-od-id]') : null;
      if (!ancCur) { me_forwardToNestedIframes(d); return; }
      if (!ancEl || ancEl === document.body || ancEl === document.documentElement) {
        window.parent.postMessage({ type: 'od:model-edit-selected', target: null }, '*');
        return;
      }
      var ancTarget = me_buildTarget(ancEl, 'native', null, null);
      if (ancTarget) { me_setSelected(ancEl); window.parent.postMessage({ type: 'od:model-edit-selected', target: ancTarget }, '*'); }
      return;
    }
    if (d.type === 'od:select-descendant') {
      var descCur = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (!descCur) { me_forwardToNestedIframes(d); return; }
      var descEl = descCur.querySelector('[data-od-id]');
      if (!descEl) return;
      var descTarget = me_buildTarget(descEl, 'native', null, null);
      if (descTarget) { me_setSelected(descEl); window.parent.postMessage({ type: 'od:model-edit-selected', target: descTarget }, '*'); }
      return;
    }
    if (d.type === 'od:select-element') {
      var selEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (!selEl) { me_forwardToNestedIframes(d); return; }
      var selTarget = me_buildTarget(selEl, 'native', null, null);
      if (selTarget) { me_setSelected(selEl); window.parent.postMessage({ type: 'od:model-edit-selected', target: selTarget }, '*'); }
      return;
    }
    // ── 结构操作（画布直接编辑）──
    if (d.type === 'od:delete-element') {
      var delEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (delEl && delEl !== document.body && delEl !== document.documentElement) { delEl.remove(); me_dynTakeRecords(); }
      else if (!delEl) me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:duplicate-element') {
      var dupSrc = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (dupSrc && dupSrc.parentNode && dupSrc !== document.body) {
        var clone = dupSrc.cloneNode(true);
        clone.removeAttribute('data-od-id');
        var cloneInner = clone.querySelectorAll('[data-od-id]');
        for (var ci = 0; ci < cloneInner.length; ci++) cloneInner[ci].removeAttribute('data-od-id');
        dupSrc.parentNode.insertBefore(clone, dupSrc.nextSibling);
        me_annotateRendered();
        me_dynTakeRecords();
        window.parent.postMessage({ type: 'od:element-created', elementId: clone.getAttribute('data-od-id') }, '*');
      } else if (!dupSrc) me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:move-element') {
      var mvEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (mvEl && mvEl !== document.body) {
        var sib = d.dir === 'up' ? mvEl.previousElementSibling : mvEl.nextElementSibling;
        while (sib && !(sib.getAttribute && sib.getAttribute('data-od-id'))) {
          sib = d.dir === 'up' ? sib.previousElementSibling : sib.nextElementSibling;
        }
        if (sib && sib.parentNode) {
          if (d.dir === 'up') sib.parentNode.insertBefore(mvEl, sib);
          else sib.parentNode.insertBefore(mvEl, sib.nextSibling);
          me_dynTakeRecords();
        }
      } else if (!mvEl) me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:locate-element') {
      var locEl = d.elementId ? document.querySelector('[data-od-id="' + d.elementId + '"]') : null;
      if (!locEl && d.selector) { try { locEl = document.querySelector(d.selector); } catch (e) {} }
      if (!locEl) { me_forwardToNestedIframes(d); return; }
      var locRect = locEl.getBoundingClientRect();
      if (locRect.top < 0 || locRect.left < 0 || locRect.bottom > window.innerHeight || locRect.right > window.innerWidth) {
        try { locEl.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (e) { locEl.scrollIntoView(); }
      }
      // 1.4s 闪烁高亮（内联样式，自恢复）
      var prevOutline = locEl.style.outline;
      var prevOffset = locEl.style.outlineOffset;
      locEl.style.outline = '2px solid #2F6BFF';
      locEl.style.outlineOffset = '4px';
      setTimeout(function() { locEl.style.outline = prevOutline; locEl.style.outlineOffset = prevOffset; }, 1400);
      return;
    }
    if (d.type === 'od:element-exists') {
      var exEl = d.elementId ? document.querySelector('[data-od-id="' + d.elementId + '"]') : null;
      if (!exEl && d.selector) { try { exEl = document.querySelector(d.selector); } catch (e) {} }
      if (exEl) {
        window.parent.postMessage({ type: 'od:element-exists-result', elementId: d.elementId, exists: true }, '*');
      } else {
        var exNested = document.querySelectorAll('iframe[data-od-me-injected]');
        if (exNested.length > 0) me_forwardToNestedIframes(d);
        else window.parent.postMessage({ type: 'od:element-exists-result', elementId: d.elementId, exists: false }, '*');
      }
      return;
    }
    if (d.type === 'od:element-tree') {
      var treeRoot = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (!treeRoot) { me_forwardToNestedIframes(d); return; }
      var treeAncestors = [];
      var treeAnc = treeRoot.parentElement ? treeRoot.parentElement.closest('[data-od-id]') : null;
      while (treeAnc && treeAnc !== document.body && treeAncestors.length < 8) {
        treeAncestors.unshift({ dataOdId: treeAnc.getAttribute('data-od-id'), label: me_semanticLabel(treeAnc, treeAnc.tagName ? treeAnc.tagName.toLowerCase() : '', treeAnc.textContent || '') });
        treeAnc = treeAnc.parentElement ? treeAnc.parentElement.closest('[data-od-id]') : null;
      }
      var treeChildren = [];
      var treeAll = treeRoot.querySelectorAll('[data-od-id]');
      for (var ti = 0; ti < treeAll.length && treeChildren.length < 20; ti++) {
        var tc = treeAll[ti];
        if (tc.parentElement && tc.parentElement.closest('[data-od-id]') === treeRoot) {
          treeChildren.push({ dataOdId: tc.getAttribute('data-od-id'), label: me_semanticLabel(tc, tc.tagName ? tc.tagName.toLowerCase() : '', tc.textContent || '') });
        }
      }
      window.parent.postMessage({ type: 'od:element-tree-result', elementId: d.elementId, ancestors: treeAncestors, children: treeChildren }, '*');
      return;
    }
    if (d.type === 'od:replace-element') {
      var oldEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (oldEl) {
        var template = document.createElement('div'); template.innerHTML = d.html;
        var newEl = template.firstElementChild;
        if (newEl) { newEl.setAttribute('data-od-id', d.elementId); if (d.attrs) { for (var k in d.attrs) { if (d.attrs[k]) newEl.setAttribute(k, d.attrs[k]); } } oldEl.parentNode.replaceChild(newEl, oldEl); me_dynTakeRecords(); }
      } else me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:track-rect') {
      var trackEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (trackEl) me_startTrack(d.elementId); else me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:stop-track-rect') { me_stopTrack(); me_forwardToNestedIframes(d); return; }
    if (d.type === 'od:selection-style') {
      me_applySelectionStyle(d.style);
      me_forwardToNestedIframes(d);
      return;
    }
  });

  var me_observer = null;
  if (typeof MutationObserver !== 'undefined' && document.body) {
    me_observer = new MutationObserver(function() { me_injectNestedIframes(); });
    me_observer.observe(document.body, { childList: true, subtree: true });
  }

  // ===== 静态页面判定（仅顶层文档；写回快照只覆盖顶层文档，嵌套 iframe 不上报） =====
  // direct 模式（快照写回 HTML）只对"DOM ≈ 源文件"的静态页面成立。此处全时监测脚本发起的
  // 结构性 DOM 变更（childList 增删节点 / characterData），判定页面是否由 JS 动态渲染：
  //   - load 后 3 秒内无脚本变更 → 上报 { dynamic: false }（静态初始判定），observer 继续保留
  //   - 之后任何时刻（含用户交互触发，如点击按钮后 JS 插入内容）出现脚本结构性变更 → 立即上报
  //     { dynamic: true }（粘性，本页面实例内不再翻转；reload 后重测）
  // 排除项：
  //   - 纯属性变更不监听（bridge 的实时预览/高亮/滚动恢复全走属性）
  //   - 带 data-od- 前缀属性的注入节点（各 bridge 的 script/style/pin/iframe 标记，L1 marker 过滤）
  //   - readyState === 'loading'（parser 阶段）投递的 records——HTML parser 追加节点不算脚本行为
  //   - bridge 自身"原地结构变更"（od:replace-element / 旧 edit bridge 的 od:edit-text /
  //     comment pin 等）在操作后调用 window.__odTakeDynamicRecords 丢弃自己的 records（L2 drain）
  var me_dynObserver = null;
  var me_dynDynamic = false;
  var me_dynVerdictSent = false;
  function me_dynReport(dynamic) {
    try { window.parent.postMessage({ type: 'od:page-dynamic', dynamic: dynamic }, '*'); } catch (e) {}
  }
  function me_dynHasBridgeMark(node) {
    var attrs = node.attributes;
    if (!attrs) return true;
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i].name.indexOf('data-od-') === 0) return true;
    }
    return false;
  }
  function me_dynInBridgeSubtree(node) {
    var el = node && node.parentElement;
    while (el && el !== document.documentElement) {
      if (me_dynHasBridgeMark(el)) return true;
      el = el.parentElement;
    }
    return false;
  }
  function me_dynTakeRecords() {
    if (me_dynObserver) { try { me_dynObserver.takeRecords(); } catch (e) {} }
  }
  function me_dynInEditing(m) {
    if (!me_editingText) return false;
    var t = m.target;
    if (!t) return false;
    var tEl = t.nodeType === 1 ? t : t.parentElement;
    if (!tEl || !tEl.contains) return false;
    return tEl === me_editingText || me_editingText.contains(tEl);
  }
  function me_dynCheck(mutations) {
    if (me_dynDynamic) return;
    if (document.readyState === 'loading') return; // parser 追加的节点不算脚本行为
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (me_dynInEditing(m)) continue;
      if (m.type === 'characterData') {
        if (!me_dynInBridgeSubtree(m.target)) { me_dynDynamic = true; break; }
        continue;
      }
      if (m.type !== 'childList') continue;
      var j, n, hit = false;
      for (j = 0; j < m.addedNodes.length; j++) {
        n = m.addedNodes[j];
        if (n.nodeType === 1) { if (!me_dynHasBridgeMark(n)) { hit = true; break; } }
        else if (n.nodeType === 3 || n.nodeType === 4) { hit = true; break; }
      }
      if (!hit) {
        for (j = 0; j < m.removedNodes.length; j++) {
          n = m.removedNodes[j];
          if (n.nodeType === 1) { if (!me_dynHasBridgeMark(n)) { hit = true; break; } }
          else if (n.nodeType === 3 || n.nodeType === 4) { hit = true; break; }
        }
      }
      if (hit) { me_dynDynamic = true; break; }
    }
    if (me_dynDynamic) me_dynReport(true);
  }
  if (me_depth === 0 && typeof MutationObserver !== 'undefined' && document.documentElement) {
    me_dynObserver = new MutationObserver(me_dynCheck);
    me_dynObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    // L2 共享防护：供其它 bridge 在自身"原地结构变更"后丢弃 records（可选链，检测未注入时无害）
    try { window.__odTakeDynamicRecords = me_dynTakeRecords; } catch (e) {}
    function me_dynVerdict() {
      if (me_editingText) { setTimeout(me_dynVerdict, 1000); return; }
      if (!me_dynDynamic && !me_dynVerdictSent) {
        me_dynVerdictSent = true;
        me_dynReport(false);
      }
    }
    if (document.readyState === 'complete') setTimeout(me_dynVerdict, 3000);
    else window.addEventListener('load', function() { setTimeout(me_dynVerdict, 3000); });
  }
}

me_runBridge();

})();</script>`
