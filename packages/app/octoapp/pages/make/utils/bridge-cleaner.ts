/**
 * Clean bridge scripts/styles/attributes/pins injected into the preview iframe.
 * Ensures saved HTML files don't contain runtime-only bridge content.
 *
 * Preserves:
 * - deck-bridge script (slide navigation functionality for deck artifacts;
 *   its data-od-deck-bridge attribute is still stripped like other data-od-* attrs)
 *
 *
 * 新增 bridge 的约定（由 packages/core 的守卫测试保证）：
 * - 注入的 <script>/<style> 标签必须带 data-od- 前缀属性（前缀匹配，不必是第一个属性）
 * - 注入的 overlay/pin 型元素：标记属性加进下方 OVERLAY_MARKERS 清单
 */

/** overlay/pin 型注入元素的标记属性清单（整元素移除，含子树） */
const OVERLAY_MARKERS = ['data-od-comment-pin', 'data-od-assessment-pin']

export function cleanBridgeContent(html: string): string {
  return cleanWithDom(html) ?? cleanWithRegex(html)
}

function hasAnyOdMarker(el: Element): boolean {
  for (let i = 0; i < el.attributes.length; i++) {
    if (el.attributes[i].name.startsWith('data-od-')) return true
  }
  return false
}

function cleanWithDom(html: string): string | null {
  if (typeof DOMParser === 'undefined') return null
  const head = html.trimStart().slice(0, 64).toLowerCase()
  if (!head.startsWith('<!doctype') && !head.startsWith('<html')) return null // 片段走正则，避免被补全文档壳
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
  } catch {
    return null
  }

  // 1. overlay/pin 元素（含子树）整移除——必须在属性剥离前，检测依赖标记属性
  if (OVERLAY_MARKERS.length > 0) {
    doc.querySelectorAll(OVERLAY_MARKERS.map(m => `[${m}]`).join(',')).forEach(el => el.remove())
  }

  // 2. bridge script（deck-bridge 除外）/ style 标签整移除
  doc.querySelectorAll('script, style').forEach(el => {
    if (el.tagName === 'SCRIPT' && el.hasAttribute('data-od-deck-bridge')) return
    if (hasAnyOdMarker(el)) el.remove()
  })

  // 3. 剥离所有 data-od-* 属性（通用前缀匹配，兼容历史/未来标记）
  doc.querySelectorAll('*').forEach(el => {
    for (let i = el.attributes.length - 1; i >= 0; i--) {
      const name = el.attributes[i].name
      if (name.startsWith('data-od-')) el.removeAttribute(name)
    }
  })

  // 4. 序列化（doctype 从原文提取，无损保留）
  const doctypeMatch = /<!doctype[^>]*>/i.exec(html)
  return (doctypeMatch ? doctypeMatch[0] : '') + doc.documentElement.outerHTML
}

function cleanWithRegex(html: string): string {
  return html
    // 1. Remove bridge script tags except deck-bridge（标记不必是第一个属性；兼容数字/下划线标记）
    .replace(/<script\b[^>]*?\sdata-od-(?!deck-bridge)[a-z0-9_-]+[^>]*>[\s\S]*?<\/script>/gi, '')

    // 2. Remove bridge style tags (including content)
    .replace(/<style\b[^>]*?\sdata-od-[a-z0-9_-]+[^>]*>[\s\S]*?<\/style>/gi, '')

    // 3. Remove comment pin elements（片段路径兜底；完整文档由 DOM 路径处理，含 assessment pin）
    .replace(/<div[^>]*data-od-comment-pin[^>]*>[\s\S]*?<\/div>/gi, '')

    // 4. Remove all data-od-* attributes from elements (includes data-od-effect-state)
    .replace(/\s+data-od-[a-z0-9_-]+(?:="[^"]*")?/gi, '')

    // 5. Clean empty script/style tags that might remain
    .replace(/<script><\/script>/gi, '')
    .replace(/<style><\/style>/gi, '')
}
