/**
 * Resource Collector Bridge
 *
 * 注入到预览 iframe（通过 local: 协议处理器或 srcdoc-builder），
 * 抓取所有实际加载的网络资源 URL，通过 postMessage 上报给父窗口。
 *
 * 上报消息：{ type: 'od:resource-loaded', url: string }
 *
 * 抓取途径：
 *  1. 同步快照 
 *  2. PerformanceObserver — 增量条目（新语法失败 → 旧语法 entryTypes 兜底，错误上报）
 *  3. fetch hook — 动态 fetch 调用
 *  4. XMLHttpRequest.open hook — 动态 XHR 调用
 *
 * 仅上报 URL，不改变运行时行为。
 */
export const RESOURCE_COLLECTOR_BRIDGE_SCRIPT = `<script data-od-resource-collector>(function(){
  if (window.__od_resource_collector__) return
  window.__od_resource_collector__ = true

  function send(url){
    if (!url) return
    try { window.parent.postMessage({ type: 'od:resource-loaded', url: String(url) }, '*') } catch(_) {}
  }

  send('BOOT:' + String(location.href).slice(0, 80))

  try {
    if (performance && performance.getEntriesByType) {
      var cur = performance.getEntriesByType('resource')
      for (var i = 0; i < cur.length; i++) send(cur[i].name)
    }
  } catch (_) {}

  try {
    var nodes = document.querySelectorAll('link[href], script[src], img[src], source[src], video[src], audio[src], iframe[src], object[data], embed[src]')
    for (var j = 0; j < nodes.length; j++) {
      var raw = nodes[j].getAttribute('src') || nodes[j].getAttribute('href') || nodes[j].getAttribute('data')
      if (raw) {
        try {
          var u = new URL(raw, location.href).href
          if (u.indexOf('local:') === 0) send(u)
        } catch (_) {}
      }
    }
  } catch (_) {}

  // 1. PerformanceObserver：增量条目（双语法 + 错误上报，不再静默吞错）
  if (window.PerformanceObserver) {
    try {
      var obs = new PerformanceObserver(function(list){
        var entries = list.getEntries()
        for (var i = 0; i < entries.length; i++) {
          send(entries[i].name)
        }
      })
      try {
        obs.observe({ type: 'resource', buffered: true })
      } catch (e1) {
        try { obs.observe({ entryTypes: ['resource'] }) } catch (e2) {
          send('ERR:observe:' + String(e1).slice(0, 80) + '|' + String(e2).slice(0, 80))
        }
      }
    } catch (e0) {
      send('ERR:pobserver:' + String(e0).slice(0, 80))
    }
  } else {
    send('ERR:no-perfobs')
  }

  // 2. fetch hook
  var origFetch = window.fetch
  if (origFetch) {
    window.fetch = function(){
      try {
        var arg = arguments[0]
        var u = (typeof arg === 'string') ? arg : (arg && arg.url)
        send(u)
      } catch(_) {}
      return origFetch.apply(this, arguments)
    }
  }

  // 3. XMLHttpRequest.open hook
  var XHROpen = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function(method, url){
    try { send(url) } catch(_) {}
    return XHROpen.apply(this, arguments)
  }
})();</script>`
