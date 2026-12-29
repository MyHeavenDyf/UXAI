/**
 * 判断 HTML 源码是否包含"会被浏览器执行"的 <script>。
 * 快照写回安全（无需等待运行时观察窗）。
 *
 * 只认定浏览器实际执行的白名单类型（缺省 / text|application/javascript|ecmascript / module）；
 * application/ld+json、importmap、speculationrules 等非执行类型不算。
 */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'module',
])

export function hasExecutableScript(html: string): boolean {
  if (!html) return false
  const tagRe = /<script\b([^>]*)>/gi
  let tag: RegExpExecArray | null
  while ((tag = tagRe.exec(html))) {
    const typeMatch = /type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag[1])
    const type = (typeMatch ? (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? '') : '').trim().toLowerCase()
    if (EXECUTABLE_SCRIPT_TYPES.has(type)) return true
  }
  return false
}

/**
 * 源码级动态判定：可执行脚本里出现 document.write( → 必然动态。
 *
 */
export function hasDocumentWrite(html: string): boolean {
  if (!html) return false
  const blockRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let block: RegExpExecArray | null
  while ((block = blockRe.exec(html))) {
    const typeMatch = /type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(block[1])
    const type = (typeMatch ? (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? '') : '').trim().toLowerCase()
    if (!EXECUTABLE_SCRIPT_TYPES.has(type)) continue
    if (/document\s*\.\s*write\s*\(/.test(block[2])) return true
  }
  return false
}

/**
 * 判定 iframe 渲染后的 body 是否偏离源码。
 *
 * 调用方需先 cleanBridgeContent(snapshot) 清掉 data-od-* 痕迹再传入。
 */
export function renderedDiffersFromSource(sourceHtml: string, snapshotHtml: string): boolean {
  return parseBodyHtml(sourceHtml) !== parseBodyHtml(snapshotHtml)
}

function parseBodyHtml(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return doc.body ? doc.body.innerHTML : ''
}
