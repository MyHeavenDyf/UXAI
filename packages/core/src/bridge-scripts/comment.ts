import { insertAfterOpenTag, insertBeforeCloseTag } from "./insertion"

export const COMMENT_OUTLINE_CSS = `
html[data-od-comment-mode] body * { cursor: pointer !important; }

/* hover 只显示最深层元素（与 EDIT_BRIDGE_STYLE 同款修法：:hover 沿祖先链全部命中，
   :not(:has(:hover)) 排除"包含 hover 后代"的祖先） */
html[data-od-comment-mode] [data-od-id]:hover:not(:has(:hover)) {
  outline: 2px solid #1677ff;
  outline-offset: 2px;
}

/* 激活元素高亮不再门控评论模式（12/29：全部评论面板从选择模式打开线程也要亮轮廓；
   弹窗 onClose 发 od:comment-clear 负责清除） */
[data-od-comment-active] {
  outline: 2px solid #1677ff;
  outline-offset: 2px;
}

[data-od-comment-pin] {
  display: none !important;
}

/* 图钉显示只由 data-od-comment-pins 一个属性控制（父窗口驱动：
   canvasEditing 下 = pinsVisible 计算（评论模式 && 未隐藏）；
   旧链路（independentPins 未置）= 评论模式开启即显示——由 bridge 在
   od:comment-mode / od:comment-pins-visible 两个 handler 里归一 toggle）。
   注意：不允许再写 html[data-od-comment-mode] 的图钉显示规则——会绕过隐藏开关（已修复的 bug）。 */
html[data-od-comment-pins] [data-od-comment-pin] {
  display: flex !important;
}

[data-od-comment-pin-active] {
  border: 1.5px solid #0a59f7 !important;
}
`

export const COMMENT_BRIDGE_SCRIPT = `<script data-od-comment-bridge>(function(){
  let commentEnabled = false
  let pinsVisible = false
  // 旧链路（无 independentPins 标志）：图钉跟随评论模式显示（缺省 true）
  let pinsFollowMode = true
  let hoveredElementId = null
  let savedPins = []
  let lastUpdateTime = 0
  let animationFrameId = null
  let annotationCounter = 0
  var SKIP_ANNOTATE_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, LINK: 1, META: 1, TITLE: 1 }

  // 图钉显示归一：pinsVisible 开关 || (评论模式 && 图钉跟随模式)
  // canvasEditing（independentPins=true）完全由父窗口的 od:comment-pins-visible 驱动，
  // 评论模式内「隐藏评论图钉」开关由此生效
  function applyPinsVisibility() {
    document.documentElement.toggleAttribute('data-od-comment-pins', pinsVisible || (commentEnabled && pinsFollowMode))
  }

  // Annotate live DOM with data-od-id="el-<n>" (continuing from existing max).
  // Needed for SPA shells (e.g. prototype) whose real content is rendered at runtime,
  // after the static-string annotateElementsWithIds pass has already run on the empty shell.
  function annotateLiveDom() {
    var maxId = -1
    var existing = document.querySelectorAll('[data-od-id]')
    for (var i = 0; i < existing.length; i++) {
      var attr = existing[i].getAttribute('data-od-id')
      if (attr && attr.indexOf('el-') === 0) {
        var n = parseInt(attr.substring(3), 10)
        if (!isNaN(n) && n > maxId) maxId = n
      }
    }
    annotationCounter = maxId + 1
    function walk(el) {
      var tag = el.tagName
      if (SKIP_ANNOTATE_TAGS[tag]) return
      // bridge 注入的 overlay（评论/评估图钉）不是页面内容：不打 data-od-id（hover 轮廓 CSS 不匹配）
      if (el.hasAttribute && (el.hasAttribute('data-od-comment-pin') || el.hasAttribute('data-od-assessment-pin'))) return
      if (!el.hasAttribute('data-od-id')) {
        el.setAttribute('data-od-id', 'el-' + (annotationCounter++))
      }
      var children = el.children
      for (var j = 0; j < children.length; j++) walk(children[j])
    }
    if (document.body) walk(document.body)
  }

  window.addEventListener('message', function(ev) {
    var data = ev && ev.data
    if (!data || !data.type) return

    if (data.type === 'od:comment-mode') {
      commentEnabled = !!data.enabled
      // canvasEditing（independentPins=true）：图钉显示完全由 od:comment-pins-visible 驱动，不跟随本模式
      pinsFollowMode = data.independentPins !== true
      document.documentElement.toggleAttribute('data-od-comment-mode', commentEnabled)
      applyPinsVisibility()
      if (commentEnabled) {
        document.body.style.cursor = 'pointer'
        annotateLiveDom()
        window.parent.postMessage({ type: 'od:comment-request-pins' }, '*')
        updatePinPositionsLoop()
        document.addEventListener('mousedown', blockEvent, true)
        document.addEventListener('mouseup', blockEvent, true)
        document.addEventListener('keydown', blockEvent, true)
        document.addEventListener('keyup', blockEvent, true)
        document.addEventListener('dblclick', blockEvent, true)
      } else {
        document.body.style.cursor = ''
        hoveredElementId = null
        var activeElements = document.querySelectorAll('[data-od-comment-active]')
        for (var i = 0; i < activeElements.length; i++) {
          activeElements[i].removeAttribute('data-od-comment-active')
        }
        if (animationFrameId) {
          cancelAnimationFrame(animationFrameId)
          animationFrameId = null
        }
        document.removeEventListener('mousedown', blockEvent, true)
        document.removeEventListener('mouseup', blockEvent, true)
        document.removeEventListener('keydown', blockEvent, true)
        document.removeEventListener('keyup', blockEvent, true)
        document.removeEventListener('dblclick', blockEvent, true)
      }
      // 图钉常显时位置循环不能被评论模式关闭误停（renderSavedPins 由常显或模式任一驱动）
      if (pinsVisible) updatePinPositionsLoop()
      return
    }

    // 画布直接编辑（M7.3）：图钉可见性开关——canvasEditing 下评论模式内的「隐藏评论图钉」由此生效
    if (data.type === 'od:comment-pins-visible') {
      pinsVisible = !!data.visible
      applyPinsVisibility()
      if (pinsVisible) {
        annotateLiveDom()
        window.parent.postMessage({ type: 'od:comment-request-pins' }, '*')
        updatePinPositionsLoop()
      } else if (!commentEnabled) {
        if (animationFrameId) {
          cancelAnimationFrame(animationFrameId)
          animationFrameId = null
        }
      }
      return
    }

    if (data.type === 'od:comment-saved-pins') {
      savedPins = data.comments || []
      annotateLiveDom()
      renderSavedPins(savedPins)
      return
    }
    
    if (data.type === 'od:comment-clear') {
      var activeElements = document.querySelectorAll('[data-od-comment-active]')
      for (var i = 0; i < activeElements.length; i++) {
        activeElements[i].removeAttribute('data-od-comment-active')
      }
      var activePins = document.querySelectorAll('[data-od-comment-pin-active]')
      for (var j = 0; j < activePins.length; j++) {
        activePins[j].removeAttribute('data-od-comment-pin-active')
      }
      return
    }
    
    if (data.type === 'od:comment-set-active') {
      var prevActive = document.querySelector('[data-od-comment-active]')
      if (prevActive) prevActive.removeAttribute('data-od-comment-active')
      
      var prevActivePin = document.querySelector('[data-od-comment-pin-active]')
      if (prevActivePin) prevActivePin.removeAttribute('data-od-comment-pin-active')
      
      var targetElement = findElementByStrategies(data)
      if (targetElement) {
        targetElement.setAttribute('data-od-comment-active', 'true')
        
        var rect = targetElement.getBoundingClientRect()
        var isInViewport = rect.top >= 0 && 
                           rect.left >= 0 && 
                           rect.bottom <= window.innerHeight && 
                           rect.right <= window.innerWidth
        if (!isInViewport) {
          targetElement.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' })
        }
      }
      
      if (data.commentId) {
        var targetPin = document.querySelector('[data-od-comment-pin="' + data.commentId + '"]')
        if (targetPin) targetPin.setAttribute('data-od-comment-pin-active', 'true')
      }
      
      if (data.commentId) {
        var pin = document.querySelector('[data-od-comment-pin="' + data.commentId + '"]')
        if (pin) {
          var rect = pin.getBoundingClientRect()
          window.parent.postMessage({
            type: 'od:comment-pin-position',
            commentId: data.commentId,
            pinPosition: {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height
            }
          }, '*')
        }
      }
      return
    }
    
    if (data.type === 'od:comment-get-pin-position') {
      var pin = document.querySelector('[data-od-comment-pin="' + data.commentId + '"]')
      if (pin) {
        var rect = pin.getBoundingClientRect()
        window.parent.postMessage({
          type: 'od:comment-pin-position',
          commentId: data.commentId,
          pinPosition: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height
          }
        }, '*')
      }
      return
    }
  })

  function blockEvent(ev) {
    if (!commentEnabled) return
    var el = ev.target
    while (el && el !== document.documentElement) {
      if (el.getAttribute && el.getAttribute('data-od-comment-pin')) return
      el = el.parentElement
    }
    ev.preventDefault()
    ev.stopPropagation()
  }

  document.addEventListener('click', function(ev) {
    if (!commentEnabled) return
    
// Check if clicking on a comment pin - let pin's own handler handle it
  var clickedElement = ev.target
  while (clickedElement && clickedElement !== document.documentElement) {
    if (clickedElement.getAttribute && clickedElement.getAttribute('data-od-comment-pin')) {
      return
    }
    clickedElement = clickedElement.parentElement
  }
  
  ev.preventDefault()
  ev.stopPropagation()
  
  // 检查是否正在编辑评论（有 active 元素）
  var activeElement = document.querySelector('[data-od-comment-active]')
  if (activeElement) {
    // 正在编辑评论，点击 iframe 内部元素
    // 发送消息到父窗口，表示外部点击
    window.parent.postMessage({ type: 'od:comment-external-click' }, '*')
    return
  }
  
  var result = findCommentTarget(ev.target)
    if (result) {
      var target = result.target
      
      var prevActive = document.querySelector('[data-od-comment-active]')
      if (prevActive) {
        prevActive.removeAttribute('data-od-comment-active')
      }
      
      target.setAttribute('data-od-comment-active', 'true')
      
      var payload = buildTargetPayload(target)
      payload.hoverPoint = { x: ev.clientX, y: ev.clientY }
      window.parent.postMessage(Object.assign({}, payload, { type: 'od:comment-target' }), '*')
      return
    }
    
    // Free-pin fallback for elements without data-od-id
    if (!canUseDomFallback()) return
    
    var scrollX = window.scrollX || document.documentElement.scrollLeft
    var scrollY = window.scrollY || document.documentElement.scrollTop
    var docWidth = document.documentElement.scrollWidth
    var docHeight = document.documentElement.scrollHeight
    
    var x = (ev.clientX + scrollX) / docWidth
    var y = (ev.clientY + scrollY) / docHeight
    
    window.parent.postMessage({
      type: 'od:comment-target',
      elementId: null,
      selector: '',
      label: 'Free pin',
      text: '',
      position: { x: x, y: y, w: 0.02, h: 0.02 },
      htmlHint: '',
      hoverPoint: { x: ev.clientX, y: ev.clientY }
    }, '*')
  }, true)

  function findCommentTarget(el) {
    if (el && el !== document.documentElement && el.getAttribute && !el.getAttribute('data-od-id') && !SKIP_ANNOTATE_TAGS[el.tagName]) {
      el.setAttribute('data-od-id', 'el-' + (annotationCounter++))
      return { target: el }
    }
    while (el && el !== document.documentElement) {
      if (el.getAttribute && el.getAttribute('data-od-id')) {
        return { target: el }
      }
      el = el.parentElement
    }
    return null
  }

  function buildTargetPayload(target) {
    var rect = target.getBoundingClientRect()
    var scrollX = window.scrollX || document.documentElement.scrollLeft
    var scrollY = window.scrollY || document.documentElement.scrollTop
    var docWidth = document.documentElement.scrollWidth
    var docHeight = document.documentElement.scrollHeight
    
    var position = {
      x: (rect.left + scrollX) / docWidth,
      y: (rect.top + scrollY) / docHeight,
      w: rect.width / docWidth,
      h: rect.height / docHeight
    }
    
    return {
      elementId: target.getAttribute('data-od-id'),
      selector: buildSelector(target),
      contentSignature: buildContentSignature(target),
      nativeId: getNativeId(target),
      label: inferLabel(target),
      text: (target.textContent || '').trim().slice(0, 40),
      position: position,
      htmlHint: target.outerHTML.slice(0, 200)
    }
  }

  function buildSelector(el) {
    if (el === document.body) {
      return 'body'
    }
    
    var parts = []
    while (el && el !== document.body) {
      var part = el.tagName.toLowerCase()
      
      if (el.id && !el.id.match(/^el-\d+$/)) {
        parts.unshift(part + '#' + CSS.escape(el.id))
        return parts.join(' > ')
      } else {
        var classAttr = el.getAttribute('class')
        if (classAttr) {
          var classes = classAttr.split(' ').filter(function(c) { 
            return c && !c.match(/^[._]?[a-f0-9]{6,}$/i)
          }).slice(0, 3)
          if (classes.length > 0) {
            part += '.' + classes.map(function(c) { return CSS.escape(c) }).join('.')
          }
        }
        
        var parent = el.parentElement
        if (parent) {
          var siblings = Array.prototype.filter.call(parent.children, function(c) { 
            return c.tagName === el.tagName 
          })
          if (siblings.length > 1) {
            var index = Array.prototype.indexOf.call(siblings, el) + 1
            part += ':nth-of-type(' + index + ')'
          }
        }
      }
      
      parts.unshift(part)
      el = el.parentElement
    }
    return parts.join(' > ')
  }
  
  function buildContentSignature(el) {
    var text = (el.textContent || '').trim().slice(0, 100)
    var tag = el.tagName.toLowerCase()
    var classAttr = el.getAttribute('class') || ''
    var firstClass = classAttr.split(' ')[0] || ''
    return tag + '|' + firstClass + '|' + text
  }
  
  function getNativeId(el) {
    var id = el.id
    if (id && !id.match(/^el-\d+$/)) {
      return id
    }
    return null
  }
  
  function buildStructureSelector(selector) {
    if (!selector || selector === 'body') return null
    var segments = selector.split(' > ')
    var rebuilt = []
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i]
      if (seg === 'body') continue
      var idMatch = seg.match(/#[^.\s:]+/)
      var tagMatch = seg.match(/^[a-z][a-z0-9]*/i)
      if (!tagMatch && !idMatch) return null
      var out = ''
      if (tagMatch) out = tagMatch[0]
      if (idMatch) out += idMatch[0]
      var nthMatch = seg.match(/:nth-of-type\(\d+\)/)
      if (nthMatch && tagMatch) out += nthMatch[0]
      if (out) rebuilt.push(out)
    }
    if (rebuilt.length === 0) return null
    var hasIdAnchor = rebuilt[0].indexOf('#') !== -1
    if (!hasIdAnchor) {
      return 'body > ' + rebuilt.join(' > ')
    }
    return rebuilt.join(' > ')
  }

  function matchStructureSelector(structureSelector) {
    try {
      var candidates = document.querySelectorAll(structureSelector)
      if (candidates.length === 1) return candidates[0]
    } catch (e) {}
    return null
  }

  function findElementByStrategies(comment) {
    var targetElement = null
    
    if (comment.selector) {
      try {
        targetElement = document.querySelector(comment.selector)
      } catch (e) {}
      
      if (!targetElement) {
        var structureSelector = buildStructureSelector(comment.selector)
        if (structureSelector) {
          targetElement = matchStructureSelector(structureSelector)
        }
      }
    }
    
    if (!targetElement && comment.contentSignature) {
      targetElement = findByContentSignature(comment.contentSignature, comment.position)
    }
    
    if (!targetElement && comment.nativeId) {
      targetElement = document.getElementById(comment.nativeId)
    }
    
    if (!targetElement && comment.elementId) {
      targetElement = document.querySelector('[data-od-id="' + comment.elementId + '"]')
    }
    
    return targetElement
  }
  
  function findByContentSignature(signature, position) {
    var parts = signature.split('|')
    if (parts.length < 3) return null
    
    var tag = parts[0]
    var firstClass = parts[1]
    var text = parts.slice(2).join('|')
    
    var selector = tag
    if (firstClass) {
      try {
        selector += '.' + CSS.escape(firstClass)
      } catch (e) {
        selector += '.' + firstClass
      }
    }
    
    var candidates = document.querySelectorAll(selector)
    var matches = []
    
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i]
      var elText = (el.textContent || '').trim().slice(0, 100)
      if (elText === text) {
        matches.push(el)
      }
    }
    
    if (matches.length === 1) return matches[0]
    
    if (matches.length > 1 && position) {
      var scrollX = window.scrollX || document.documentElement.scrollLeft
      var scrollY = window.scrollY || document.documentElement.scrollTop
      var docWidth = document.documentElement.scrollWidth
      var docHeight = document.documentElement.scrollHeight
      
      var bestMatch = null
      var bestDistance = Infinity
      
      for (var j = 0; j < matches.length; j++) {
        var el = matches[j]
        var rect = el.getBoundingClientRect()
        var elX = (rect.left + scrollX) / docWidth
        var elY = (rect.top + scrollY) / docHeight
        
        var distance = Math.abs(elX - position.x) + Math.abs(elY - position.y)
        if (distance < bestDistance) {
          bestDistance = distance
          bestMatch = el
        }
      }
      
      if (bestDistance < 0.1) return bestMatch
    }
    
    return null
  }

  function inferLabel(el) {
    var tag = el.tagName.toLowerCase()
    var id = el.id
    var classAttr = el.getAttribute('class')
    var firstClass = classAttr ? classAttr.split(' ')[0] : null
    if (id) return tag + '#' + id
    if (firstClass) return tag + '.' + firstClass
    return tag.charAt(0).toUpperCase() + tag.slice(1)
  }

  function canUseDomFallback() {
    return true
  }

  function isElementVisible(el) {
    if (!el) return false
    if (!document.body.contains(el)) return false
    
    var current = el
    while (current && current !== document.documentElement) {
      var style = window.getComputedStyle(current)
      
      if (style.display === 'none') return false
      if (style.visibility === 'hidden') return false
      if (current === el && style.pointerEvents === 'none') return false
      
      current = current.parentElement
    }
    
    return true
  }

  function renderSavedPins(comments) {
    comments.forEach(function(comment) {
      var existingPin = document.querySelector('[data-od-comment-pin="' + comment.id + '"]')
      var targetElement = findElementByStrategies(comment)
      
      if (!isElementVisible(targetElement)) {
        if (existingPin) {
          existingPin.style.display = 'none'
        }
        return
      }
      
      var rect = targetElement.getBoundingClientRect()
      var scrollX = window.scrollX || document.documentElement.scrollLeft
      var scrollY = window.scrollY || document.documentElement.scrollTop
      var viewportWidth = document.documentElement.clientWidth
      
      var bodyRect = document.body.getBoundingClientRect()
      var bodyOffsetX = bodyRect.left + scrollX
      var bodyOffsetY = bodyRect.top + scrollY
      
      var leftPx = rect.left + scrollX + rect.width - bodyOffsetX
      var topPx = rect.top + scrollY - 40 - bodyOffsetY
      
      var overflowTop = rect.top + scrollY - bodyOffsetY < 40
      var overflowRight = leftPx + 40 > viewportWidth + scrollX - bodyOffsetX
      
      var pinLeft = overflowRight ? (leftPx - 40) : leftPx
      var pinTop = overflowTop ? (rect.top + scrollY) : topPx
      
      var showOverlap = overflowTop || overflowRight
      
      if (existingPin) {
        existingPin.style.display = 'flex'
        existingPin.style.left = pinLeft + 'px'
        existingPin.style.top = pinTop + 'px'
        // 画布直接编辑改版：图钉状态实时刷新（紫=@Octo / 灰=已解决 / 绿=普通批注；未读蓝点）
        var stateColor = comment.resolved ? '#98a2b3' : (comment.msgs && comment.msgs.some(function(m) { return m && m.at }) ? '#7b4dff' : '#0e9f6e')
        var inner = existingPin.querySelector('[data-od-pin-fallback]')
        if (inner) inner.style.background = stateColor
        if (comment.resolved) {
          existingPin.setAttribute('data-od-pin-resolved', 'true')
          if (!existingPin.querySelector('[data-od-pin-check]')) {
            var check = document.createElement('span')
            check.setAttribute('data-od-pin-check', '1')
            check.style.cssText = 'position:absolute;left:-4px;top:-4px;width:14px;height:14px;border-radius:50%;background:#2f6bff;border:2px solid #fff;color:#fff;font-size:9px;display:flex;align-items:center;justify-content:center;'
            check.textContent = '✓'
            existingPin.appendChild(check)
          }
        } else {
          existingPin.removeAttribute('data-od-pin-resolved')
          var oldCheck = existingPin.querySelector('[data-od-pin-check]')
          if (oldCheck) oldCheck.remove()
        }
        // 未读蓝点（Octo 回复写回后出现；父窗口用 comment._unread 传入）
        if (comment._unread) {
          if (!existingPin.querySelector('[data-od-pin-unread]')) {
            var dot = document.createElement('span')
            dot.setAttribute('data-od-pin-unread', '1')
            dot.style.cssText = 'position:absolute;right:-4px;top:-4px;width:10px;height:10px;border-radius:50%;background:#2f6bff;border:2px solid #fff;'
            existingPin.appendChild(dot)
          }
        } else {
          var oldDot = existingPin.querySelector('[data-od-pin-unread]')
          if (oldDot) oldDot.remove()
        }
      } else {
        var pin = document.createElement('div')
        pin.setAttribute('data-od-comment-pin', comment.id)
        if (showOverlap) {
          pin.setAttribute('data-od-comment-pin-overlap', 'true')
        }

        // 画布直接编辑改版：紫=@Octo / 灰=已解决 / 绿=普通批注
        var pinColor = comment.resolved ? '#98a2b3' : (comment.msgs && comment.msgs.some(function(m) { return m && m.at }) ? '#7b4dff' : '#0e9f6e')

        pin.style.cssText = 'position:absolute;left:' + pinLeft + 'px;top:' + pinTop + 'px;width:40px;height:40px;background:#fff;border:none;border-radius:999px 999px 999px 0;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:2147483647;box-sizing:border-box;box-shadow:0 2px 8px rgba(0,0,0,0.15);'

        if (comment.commenterAvatar) {
          pin.innerHTML = '<img src="' + comment.commenterAvatar + '" style="width:32px;height:32px;border-radius:50%;object-fit:cover;display:block;" />'
        } else {
          var fallback = document.createElement('div')
          fallback.setAttribute('data-od-pin-fallback', '1')
          fallback.style.cssText = 'width:32px;height:32px;border-radius:50%;background:' + pinColor + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:600;position:relative;'
          fallback.textContent = comment.resolved ? '✓' : ((comment.commenterName || '用户').charAt(0))
          pin.appendChild(fallback)
        }
        if (comment.resolved) {
          pin.setAttribute('data-od-pin-resolved', 'true')
        }
        if (comment._unread) {
          var dot = document.createElement('span')
          dot.setAttribute('data-od-pin-unread', '1')
          dot.style.cssText = 'position:absolute;right:-4px;top:-4px;width:10px;height:10px;border-radius:50%;background:#2f6bff;border:2px solid #fff;'
          pin.appendChild(dot)
        }

        pin.addEventListener('pointerenter', function(e) {
          e.stopPropagation()
          var rect = pin.getBoundingClientRect()
          var showOverlap = pin.getAttribute('data-od-comment-pin-overlap') === 'true'
          window.parent.postMessage({
            type: 'od:comment-pin-hover',
            commentId: comment.id,
            position: {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height
            },
            showOverlap: showOverlap
          }, '*')
        })

        pin.addEventListener('click', function(e) {
          e.stopPropagation()

          var prevActive = document.querySelector('[data-od-comment-active]')
          if (prevActive) {
            prevActive.removeAttribute('data-od-comment-active')
          }

          var prevActivePin = document.querySelector('[data-od-comment-pin-active]')
          if (prevActivePin) {
            prevActivePin.removeAttribute('data-od-comment-pin-active')
          }

          var targetElement = findElementByStrategies(comment)
          if (targetElement) {
            targetElement.setAttribute('data-od-comment-active', 'true')
          }

          pin.setAttribute('data-od-comment-pin-active', 'true')

          var rect = pin.getBoundingClientRect()
          window.parent.postMessage({
            type: 'od:comment-pin-click',
            commentId: comment.id,
            pinPosition: {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height
            }
          }, '*')
        })

        document.body.appendChild(pin)
      }
    })
    
    // 2. 移除不再存在的评论的 pin
    var currentIds = comments.map(function(c) { return c.id })
    document.querySelectorAll('[data-od-comment-pin]').forEach(function(p) {
      var pinId = p.getAttribute('data-od-comment-pin')
      if (currentIds.indexOf(pinId) === -1) {
        p.remove()
      }
    })
  }
  
  function updatePinPositionsLoop() {
    const now = Date.now()
    if (now - lastUpdateTime >= 60) {
      lastUpdateTime = now
      if ((commentEnabled || pinsVisible) && savedPins.length > 0) {
        renderSavedPins(savedPins)
      }
    }
    animationFrameId = requestAnimationFrame(updatePinPositionsLoop)
  }
  
  window.addEventListener('resize', function() {
    if (commentEnabled) {
      renderSavedPins(savedPins)
    }
  })
  
  // Request saved comments from parent on load
  setTimeout(function() {
    window.parent.postMessage({ type: 'od:comment-request-pins' }, '*')
  }, 100)
})();</script>`

export function injectCommentBridge(doc: string): string {
  // Inject outline CSS in <head>（data-od- 标记是 cleanBridgeContent 识别的前提，缺失会残留进保存文件）
  const styleTag = '<style data-od-comment-bridge-style>' + COMMENT_OUTLINE_CSS + '</style>'
  doc = insertAfterOpenTag(doc, "head", styleTag) ?? insertAfterOpenTag(doc, "body", styleTag) ?? doc

  // Inject bridge script before </body>
  return insertBeforeCloseTag(doc, "body", COMMENT_BRIDGE_SCRIPT) ?? doc + COMMENT_BRIDGE_SCRIPT
}