export const MODEL_EDIT_BRIDGE_SCRIPT = `<script data-od-model-edit-bridge>(function(){

function me_runBridge() {
  var me_enabled = false;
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
      me_ensureAnnotatedId(el);
      for (var i = 0; i < el.children.length; i++) walk(el.children[i]);
    }
    walk(document.body);
  }

  // 组件 size（rem 字符串 / 数字）→ 面板尺寸（px 数字串，rem 基准 16）
  function me_remToPx(size) {
    if (size == null) return '';
    var s = String(size).trim();
    var m = s.match(/^([\\d.]+)rem$/);
    if (m) return String(Math.round(parseFloat(m[1]) * 16));
    return /^\\d+(?:\\.\\d+)?$/.test(s) ? String(Math.round(parseFloat(s))) : '';
  }

  // 从 React Fiber 向上查找 IconPlus / Icon 组件 props，合成 data-icon-* 回显元数据（组件 props 即数据源）
  function me_readIconProps(el, attributes) {
    try {
      // IconPlus 的 svg 由 innerHTML 注入、自身无 React 关联，向上找宿主节点（组件渲染的 span）
      var host = el;
      var fiberKey = null;
      for (var up = 0; host && up < 3 && !fiberKey; up++) {
        var keys = Object.keys(host);
        for (var k = 0; k < keys.length; k++) {
          if (keys[k].indexOf('__reactFiber$') === 0) { fiberKey = keys[k]; break; }
        }
        if (!fiberKey) host = host.parentElement;
      }
      if (!fiberKey) return;
      var fiber = host[fiberKey];
      for (var i = 0; fiber && i < 20; i++) {
        var props = fiber.memoizedProps;
        var type = fiber.type;
        var typeName = (type && type.name) || '';
        if (props) {
          if (typeName === 'IconPlus') {
            // icon+ 在线组件：name / variant / color / size
            if (props.name) attributes['data-icon-name'] = String(props.name);
            var variant = props.variant || 'lined';
            attributes['data-icon-style'] = variant === 'lined' ? 'outline' : String(variant);
            if (props.color) attributes['data-icon-color'] = String(props.color);
            attributes['data-icon-size'] = me_remToPx(props.size) || '16';
            return;
          }
          if (typeName === 'Icon' && props.src) {
            // 本地图片图标：src / size —— lucide 文件名或自定义上传图
            var src = String(props.src).replace(/^\\.\\//, '');
            var lm = src.match(/\\/icons\\/([a-z0-9-]+)\\.svg$/i);
            attributes['data-icon-name'] = lm ? lm[1] : decodeURIComponent(src.split('/').pop() || '').replace(/^icon_/, '').replace(/\\.[^.]*$/, '');
            if (!lm) attributes['data-icon-custom'] = 'true';
            attributes['data-icon-src'] = src;
            attributes['data-icon-size'] = me_remToPx(props.size) || '16';
            // svg 图标颜色来自 currentColor，取计算色转 hex（img 不参与染色）
            var c = el.tagName && el.tagName.toLowerCase() !== 'img' && window.getComputedStyle(el).color.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
            if (c) attributes['data-icon-color'] = '#' + [1, 2, 3].map(function(n) { return ('0' + parseInt(c[n], 10).toString(16)).slice(-2); }).join('');
            return;
          }
        }
        fiber = fiber.return;
      }
    } catch (e) {}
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
    var styleProps = ['fontFamily','fontSize','fontWeight','color','textAlign','lineHeight','letterSpacing','width','height','minHeight','gap','flexDirection','justifyContent','alignItems','backgroundColor','opacity','padding','paddingTop','paddingRight','paddingBottom','paddingLeft','margin','marginTop','marginRight','marginBottom','marginLeft','border','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth','borderStyle','borderColor','borderRadius','boxShadow','filter','backdropFilter','backgroundImage','maskImage','webkitMaskImage','overflow','borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius','verticalAlign'];
    styleProps.forEach(function(p) { styles[p] = computed[p] || ''; });
    if (me_includeDocumentSelector) styles.display = computed.display || '';
    var attributes = {};
    var attrNames = ['class','id','href','src','alt','title','data-od-label','aria-label','data-icon-name','data-icon-id','data-icon-custom','data-icon-src','data-icon-size','data-icon-style','data-icon-color'];
    if (me_htmlFlag) attrNames.push(me_htmlFlag);
    if (me_componentFlag) attrNames.push(me_componentFlag);
    attrNames.forEach(function(name) { var val = el.getAttribute(name); if (val) attributes[name] = val; });
    // 无 data-icon-* 属性时，从 React 组件 props（IconPlus / Icon）合成回显元数据（源码无需额外写 data-icon-* 属性）
    if (!attributes['data-icon-name'] && !attributes['data-icon-id']) me_readIconProps(el, attributes);
    return {
      dataOdId: id, tagName: tag, className: el.getAttribute('class') || '', attributes: attributes, styles: styles,
      outerHTML: el.outerHTML.slice(0, 500), rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      text: (elementKind === 'mixed' ? directText : allText).trim().slice(0, 200), selector: me_buildSelector(el),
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

  function me_handleMouseDown(ev) { if (!me_enabled) return; ev.preventDefault(); }

  function me_handleClick(ev) {
    if (!me_enabled) return;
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
    if (me_enabled) {
      me_annotateRendered();
      document.body.addEventListener('mousedown', me_handleMouseDown, true);
      document.body.addEventListener('click', me_handleClick, true);
      me_injectNestedIframes();
    } else {
      document.body.removeEventListener('mousedown', me_handleMouseDown, true);
      document.body.removeEventListener('click', me_handleClick, true);
      me_clearSelected();
      me_forwardToNestedIframes({ type: 'od:model-edit-mode', enabled: false });
    }
  }

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d) return;
    // Relay messages from nested iframes to parent
    if (ev.source !== window.parent && ev.source !== window) {
      if (d.type === 'od:model-edit-selected' || d.type === 'od:rect-update') {
        window.parent.postMessage(d, '*');
        return;
      }
    }
    if (d.type === 'od:model-edit-mode') {
      me_componentFlag = d.componentFlag || null;
      me_htmlFlag = d.htmlFlag || null;
      me_includeDocumentSelector = d.includeDocumentSelector === true;
      me_applyMode(d.enabled);
      me_forwardToNestedIframes(d);
      return;
    }
    if (d.type === 'od:model-edit-clear') { me_clearSelected(); me_forwardToNestedIframes(d); return; }
    if (d.type === 'od:edit-attr') {
      var attrEl = document.querySelector('[data-od-id="' + d.elementId + '"]');
      if (attrEl) attrEl.setAttribute(d.attr, d.value); else me_forwardToNestedIframes(d);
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
  function me_dynCheck(mutations) {
    if (me_dynDynamic) return;
    if (document.readyState === 'loading') return; // parser 追加的节点不算脚本行为
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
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
