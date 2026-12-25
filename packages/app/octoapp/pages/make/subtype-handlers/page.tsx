import { octoLog, octoLogLazy } from "@/utils/octo-log"
import type { SubtypeHandler, SubtypeHandlerContext } from './types'
import type { IconConfig, IconConfirmArgs, ModelEditConfig } from '../components/model-edit-items/types'
import defaultHandler, { defaultModelEditConfig, directModelEditConfig, DownloadCancelledError } from './default'

import { showOctoToast, dismissOctoToast } from '../components/octo-toast'
import { setAgentExecution } from '../utils/page-utils/agent-execution-state'
import antdToEviewOrchestrator from '../../pattern/agents/antd-to-eview-orchestrator'
import { createSignal, createRoot, createEffect } from 'solid-js'
import type { JSX } from 'solid-js'
import JSZip from 'jszip'
import { createHistoryStore, fnv1aHash, relativePathToId, resolveRelativePath, getExt, VERSION_MANIFEST_FILE } from '../utils/history-store'
import { iconColors } from '../components/model-edit-items/icon-data/icon-colors'
import { getDesktopApi } from '../lib/electron-api'

const [isDarkTheme, setDarkTheme] = createSignal(false)

window.addEventListener('message', (e) => {
  if ((e as MessageEvent).data?.type === 'od:components-theme-loaded') setDarkTheme(false)
})

function IconSun(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <circle cx="12" cy="12" r="5" />
      <line x1="12" y1="1" x2="12" y2="3" />
      <line x1="12" y1="21" x2="12" y2="23" />
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
      <line x1="1" y1="12" x2="3" y2="12" />
      <line x1="21" y1="12" x2="23" y2="12" />
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
    </svg>
  )
}

function IconMoon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  )
}

function wrapPagePrompt(filePath: string, body: string): string {
  const previewRoot = filePath.replace(/[/\\][^/\\]+$/, '')
  return [
    `预览页面源码根目录：${previewRoot}`,
    '（本页面是通过ict-coder skill动态编译生成的）',
    '',
    body,
    '',
    '操作要求：',
    '1. 在源代码中定位对应元素',
    '2. 直接修改源代码中的样式和内容',
    '3. 修改完后执行编译操作',
  ].join('\n')
}

const SELECTOR_HINT = '该元素可能是动态生成的，修改时请识别真正源码路径'

function applySelectorHint(body: string): string {
  return body.split('（该元素可能是动态生成的）').join(SELECTOR_HINT ? `（${SELECTOR_HINT}）` : '')
}

const pageAssetConfig = directModelEditConfig.assetConfig!

/**
 * 图标配置项（IconConfig）—— 提示词替换版本示例
 * 提示词模式：onConfirm 返回完整图标改动 prompt，由模型改源码后重新编译
 */
const pageIconConfig: IconConfig = {
  // 自定义图标上传目录：HTML 同级 public/uploads/（page 专属，区别于其他 subtype 的 uploads/）；无 filePath 时回退会话 public 目录
  getCustomIconDir: ({ sessionDir, filePath }) => {
    if (filePath) return `${filePath.replace(/[\\/][^\\/]+$/, '')}/public/uploads`
    return `${sessionDir}/.octo/${sessionDir}/public`
  },
  // 打开面板时从元素 data-icon-* 属性还原当前图标状态（回显）
  getInitialState: (dom) => ({
    name: dom.attributes['data-icon-name'] || '',
    id: dom.attributes['data-icon-id'] || '',
    isCustom: dom.attributes['data-icon-custom'] === 'true',
    size: dom.attributes['data-icon-size'] || '24',
    style: dom.attributes['data-icon-style'] || 'outline',
    color: dom.attributes['data-icon-color'] || '#191919',
    src: dom.attributes['data-icon-src'] || undefined,
  }),
  data: {
    // 形状选项：label 展示文案，value 写入 data-icon-style
    styles: [
      { key: '线性', label: '线性', value: 'outline' },
      { key: '面性', label: '面性', value: 'filled' },
      { key: '线性双色', label: '线性双色', value: 'two-tone' },
      { key: '方底托', label: '方底托', value: 'square' },
      { key: '圆底托', label: '圆底托', value: 'circle' },
    ],
    // 语义色表：键为面板选色 key，twoColor/threeColor 供双色/三色图标配色
    colors: iconColors,
    // 尺寸快捷选项（px），写入 data-icon-size
    sizes: ['12', '14', '16', '20', '24', '32', '36', '40'],
    // 自定义上传允许的文件类型
    acceptedFileTypes: '.svg,.png,.jpg,.jpeg',
  },
  onConfirm: async ({ current, dom, filePath }: IconConfirmArgs) => {
    // 不下载 SVG、不替换 DOM——只把图标弹窗面板拿到的数据给 AI，
    // 由 AI 在源码中定位图标代码并改成目标数据；已有的 icon 组件会根据这些数据
    // 请求 SVG 并展示，无需前端下载替换。
    const lines: string[] = []
    lines.push(`[文件路径: ${filePath}]`)
    lines.push('')
    lines.push('请修改以下元素的图标:')
    lines.push(`标签: <${dom.tagName}>`)
    if (dom.className) lines.push(`类名: ${dom.className}`)
    lines.push(`选择器: ${dom.selector}（该元素可能是动态生成的）`)
    lines.push(`当前HTML: ${dom.htmlHint}`)
    lines.push('')
    lines.push('目标图标数据:')
    lines.push(`  名称: ${current.name ?? ''}`)
    lines.push(`  尺寸: ${current.size ?? ''}`)
    lines.push(`  颜色: ${current.color ?? ''}`)
    lines.push(`  形状: ${current.style ?? ''}`)
    lines.push(`  是否自定义: ${current.isCustom ? '是' : '否'}`)
    if (current.isCustom && current.src) lines.push(`  自定义路径: ${current.src}`)
    lines.push('')
    lines.push('请将该元素的图标代码修改为使用上述数据（已有 Icon 组件会根据这些数据请求 SVG 并展示，无需下载 SVG 进行替换）。')

    return lines.join('\n')
  },
}

const pageModelEditConfig: ModelEditConfig = {
  saveCallback: async (args) => wrapPagePrompt(args.filePath, applySelectorHint(await defaultModelEditConfig.saveCallback(args))),
  deleteCallback: async (args) => wrapPagePrompt(args.filePath, applySelectorHint(await defaultModelEditConfig.deleteCallback(args))),
  promptCallback: (filePath, selector) => [
    `[文件: ${filePath}（本页面是通过ict-coder skill动态编译生成的）]`,
    `[选择器: ${selector}${SELECTOR_HINT ? `（${SELECTOR_HINT}）` : ''}]`,
    `[用户需求]:`
  ].join('\n'),
  /** 选中 svg/img 时开放图标替换弹窗（与 demo/components 一致）；
   *  确认产生的 prompt 包上 page 专属指引（定位源码 + 编译），与 saveCallback/deleteCallback/assetConfig 的包装模式一致 */
  iconConfig: {
    ...pageIconConfig,
    onConfirm: async (args) => wrapPagePrompt(args.filePath, applySelectorHint(await pageIconConfig.onConfirm(args))),
  },
  /** 产品资产库：复用 default 的选择器/状态/下载逻辑，仅把确认 prompt 包上 page 专属指引
   *  （定位源码 + 编译），与 saveCallback/deleteCallback 的包装模式一致 */
  assetConfig: {
    ...pageAssetConfig,
    onConfirm: async (args) => wrapPagePrompt(args.filePath, applySelectorHint(await pageAssetConfig.onConfirm(args))),
  },
}

/** 纳入历史的源码文件扩展名（文本类；图片/字体等二进制资源不记录） */
const HISTORY_FILE_EXTS = ['.html', '.css', '.less', '.scss', '.sass', '.js', '.mjs', '.ts', '.jsx', '.tsx', '.vue', '.json']
/** 递归发现时排除的目录：.history（版本目录自身，纳入会无限递归记录）、
 *  node_modules/.git（依赖与元数据）、dist/build（编译产物，可由源码重新编译） */
const HISTORY_SKIP_DIRS = ['.history', 'node_modules', '.git', 'dist', 'build']
/** 单版本记录的文件数上限（防御异常庞大的产物目录） */
const HISTORY_MAX_FILES = 200

/** page 产物 zip 单次投递缓存（key = sessionId, value = Blob）。
 *  generatePageArtifactZip 写入，getPageArtifactZip 取走即清（take-once：
 *  消费方拿到即拥有，跨轮不会误拿旧值）。按 sessionId 隔离，多会话不混淆。
 *  生成后自动设置 5 分钟过期定时器，未消费的残留条目自动释放，防止内存泄漏。 */
const pageArtifactZipCache = new Map<string, Blob>()
/** 缓存过期定时器（key = sessionId），到期自动删除缓存释放内存 */
const pageArtifactZipTimers = new Map<string, ReturnType<typeof setTimeout>>()
const PAGE_ZIP_CACHE_TTL_MS = 5 * 60 * 1000
/** ZIP 条目统一固定时间戳：字节级确定性生成——同内容重建结果一致，
 *  内容哈希去重（自动归档 E 链）跨轮/跨刷新稳定。默认取 now 会导致同内容每次重建字节漂移。 */
const PAGE_ZIP_ENTRY_DATE = new Date(0)
/** 等待 zip 生成的 Promise 解析器队列（key = sessionId）。
 *  getPageArtifactZip 每次调用都把 resolver 推入对应 session 的队列，
 *  generatePageArtifactZip 完成后 resolve 对应 session 的等待者。 */
const pageArtifactZipWaiters = new Map<string, Array<(blob: Blob | null) => void>>()
/** 进行中的 zip 生成（key = sessionId）：generatePageArtifactZip 开头登记（首个 await 前，
 *  同步可见）、finally 清除。消费方经 isPageArtifactZipPending 区分「生成中，该等」与
 *  「无生成排程，该主动触发」——替代竞态超时，waiter 由构造保证必然 resolve。 */
const pageArtifactZipPending = new Set<string>()

/** 设置缓存过期定时器，到期自动释放内存 */
function setPageArtifactZipExpiry(sessionId: string): void {
  const existing = pageArtifactZipTimers.get(sessionId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    pageArtifactZipTimers.delete(sessionId)
    pageArtifactZipCache.delete(sessionId)
  }, PAGE_ZIP_CACHE_TTL_MS)
  if (typeof timer === "object" && timer && "unref" in timer) {
    ;(timer as { unref: () => void }).unref()
  }
  pageArtifactZipTimers.set(sessionId, timer)
}

/** 动态发现预览根目录下的源码文件（相对路径，'./' 前缀）。
 *  page 产物目录结构由模型生成、不固定，无法像 gts 那样用固定清单，按扩展名白名单全量发现。
 *  listDirectory 已递归 walk，返回 path 相对所列目录。 */
async function discoverSourceFiles(ctx: SubtypeHandlerContext): Promise<string[]> {
  const { tab, getDesktopApi } = ctx
  const api = getDesktopApi()
  if (!api?.listDirectory || !tab.filePath) return []
  const selfName = tab.filePath.split(/[/\\]/).pop() ?? ''
  const dir = tab.filePath.replace(/[\\/][^\\/]+$/, '')
  const entries = await api.listDirectory(dir)
  return entries
    .filter(e => e.type === 'file')
    .map(e => e.path.replace(/\\/g, '/'))
    .filter(p => p !== selfName)
    .filter(p => !HISTORY_SKIP_DIRS.some(d => p === d || p.startsWith(d + '/')))
    .filter(p => HISTORY_FILE_EXTS.some(ext => p.toLowerCase().endsWith(ext)))
    .sort()
    .slice(0, HISTORY_MAX_FILES)
    .map(p => './' + p)
}

/** 编译入口（index.page.html）内容是否与最新版本一致。
 *  page 的可见状态由编译产物定义：模型一轮编辑先改源码后编译，入口重写前的中间态
 *  不可见（点开与上一版本无差别），却会被 'turn' 的静默期结算/step 边界提前记成
 *  多余版本（表现为"同一时间两条记录，前一条无变化"）。
 *  入口未变时 onHistoryTrigger 返回 null：trigger 不记录；controller 的变更检测
 *  （getTabFiles ?? ["."]）同步退化为只盯入口，源码中间写入不再触发记录流程 */
async function entryUnchanged(ctx: SubtypeHandlerContext): Promise<boolean> {
  const { tab, getDesktopApi } = ctx
  const api = getDesktopApi()
  if (!api?.readFileBuffer || !tab.filePath) return false
  const newest = (await createHistoryStore().listVersions(tab))[0]
  if (!newest) return false
  const current = await api.readFileBuffer(tab.filePath)
  const recorded = await api.readFileBuffer(
    newest.folderPath + (newest.folderPath.includes('\\') ? '\\' : '/') + relativePathToId('.') + getExt(tab.filePath),
  )
  if (!current || !recorded) return false
  return fnv1aHash(current) === fnv1aHash(recorded)
}

async function packOutputDir(ctx: SubtypeHandlerContext, outputDir: string): Promise<Blob> {
  const api = ctx.getDesktopApi()
  if (!api?.listDirectory || !api?.readFileBuffer) throw new Error('当前环境不支持目录读取')

  const entries = (await api.listDirectory(outputDir)) ?? []
  const files = entries.filter(e => e.type === 'file')
  if (files.length === 0) throw new Error(`输出目录为空：${outputDir}`)

  const base = outputDir.replace(/[\\/]+$/, '')
  const zip = new JSZip()
  for (const entry of files) {
    const buf = await api.readFileBuffer!(`${base}/${entry.path}`)
    if (!buf) continue
    const relPath = entry.path.replace(/\\/g, '/')
    zip.file(relPath, new Uint8Array(buf))
  }
  return zip.generateAsync({ type: 'blob' })
}

/** 生成 page 产物 zip：打包 index.page.html 同目录下所有文件产物，
 *  入口文件 index.page.html 重命名为 index.html，结果按 sessionId 缓存在内存中。
 *  在会话回复完成（busy→idle）时由 triggerPageArtifactZip 调用。
 *  每次生成会覆盖该 session 的旧缓存，并 resolve 所有等待中的 getPageArtifactZip Promise。
 *  条目时间戳固定（PAGE_ZIP_ENTRY_DATE）：字节级确定性生成，同内容重建结果一致。
 *  生成期间登记 pageArtifactZipPending（isPageArtifactZipPending 可查），finally 清除。 */
async function generatePageArtifactZip(filePath: string, sessionId: string): Promise<Blob | null> {
  pageArtifactZipPending.add(sessionId)
  try {
    const api = getDesktopApi()
    if (!api?.listDirectory || !api?.readFileBuffer) {
      resolveWaiters(sessionId, null)
      return null
    }

    const previewRoot = filePath.replace(/[/\\][^/\\]+$/, '').replace(/\\/g, '/')
    const entryFileName = filePath.split(/[/\\]/).pop() ?? ''

    const entries = await api.listDirectory(previewRoot)
    const files = (entries ?? [])
      .filter(e => e.type === 'file')
      .filter(e => {
        const p = e.path.replace(/\\/g, '/')
        return !(p === '.history' || p.startsWith('.history/'))
      })
    if (files.length === 0) {
      resolveWaiters(sessionId, null)
      return null
    }

    const zip = new JSZip()
    for (const entry of files) {
      const buf = await api.readFileBuffer(`${previewRoot}/${entry.path.replace(/\\/g, '/')}`)
      if (!buf) continue
      const relPath = entry.path.replace(/\\/g, '/')
      const zipPath = relPath === entryFileName ? 'index.html' : relPath
      zip.file(zipPath, new Uint8Array(buf), { date: PAGE_ZIP_ENTRY_DATE })
    }

    const zipBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' })
    pageArtifactZipCache.set(sessionId, zipBlob)
    setPageArtifactZipExpiry(sessionId)
    resolveWaiters(sessionId, zipBlob)
    return zipBlob
  } catch (err) {
    console.warn('[page-zip] generatePageArtifactZip 异常:', err)
    resolveWaiters(sessionId, null)
    return null
  } finally {
    pageArtifactZipPending.delete(sessionId)
  }
}

/** 在 session 一轮回复完成（busy→idle）时调用。
 *  优先用已打开的 page tab 的 filePath；找不到则从 session outputs 目录递归查找 index.page.html。
 *  找到后生成产物 zip 并 resolve 所有等待中的 getPageArtifactZip Promise。 */
export async function triggerPageArtifactZip(
  tabs: Array<{ subtype?: string; filePath?: string; absoluteFilePath?: string; sessionId?: string }>,
  sdkDirectory: string,
  sessionId?: string,
): Promise<void> {
  if (!sessionId) return
  // 1. 优先从已打开的 tab 找当前 session 的 page 产物（按 sessionId 关联，避免多会话拿错）
  const pageTab = tabs.find(t => t.subtype === 'page' && t.sessionId === sessionId && (t.filePath || t.absoluteFilePath))
  const pageFilePath = pageTab?.filePath || pageTab?.absoluteFilePath
  if (pageFilePath) {
    await generatePageArtifactZip(pageFilePath, sessionId)
    return
  }
  // 2. tab 未打开时，从 session outputs 目录递归查找 index.page.html
  if (!sdkDirectory) {
    resolveWaiters(sessionId, null)
    return
  }
  const api = getDesktopApi()
  if (!api?.listDirectory) {
    resolveWaiters(sessionId, null)
    return
  }
  const outputsDir = [sdkDirectory.replace(/\\/g, '/'), ".octo", sessionId, "outputs"].join("/")
  try {
    const result = await api.listDirectory(outputsDir)
    const pageFile = (result ?? []).find(e => e.type === 'file' && e.path.replace(/\\/g, '/').endsWith('index.page.html'))
    if (pageFile) {
      await generatePageArtifactZip(`${outputsDir}/${pageFile.path.replace(/\\/g, '/')}`, sessionId)
    } else {
      resolveWaiters(sessionId, null)
    }
  } catch {
    resolveWaiters(sessionId, null)
  }
}

/** 把生成结果 resolve 给对应 sessionId 的所有等待中的调用方 */
function resolveWaiters(sessionId: string | undefined, blob: Blob | null): void {
  if (!sessionId) return
  const waiters = pageArtifactZipWaiters.get(sessionId)
  if (!waiters || waiters.length === 0) return
  pageArtifactZipWaiters.delete(sessionId)
  waiters.forEach(fn => fn(blob))
}

/** 异步读取 page 产物 zip 内容（index.page.zip），take-once 语义：取走即拥有。
 *  按 sessionId 隔离，多会话不混淆。
 *  缓存命中 → 立即返回并清缓存（含 TTL 定时器），后续调用方不会拿到同轮旧值；
 *  未命中 → 挂 waiter pending Promise，下次生成完成时 resolve 直接递送
 *  （waiter 拿到的同样是一次即消费；生成侧残留缓存条目由 TTL 清理，晚到的
 *  同轮消费者仍可取到同轮内容）。
 *  注意 waiter 本身无超时：消费方应配合 hasPageArtifactZip/isPageArtifactZipPending
 *  探测——无缓存且无 in-flight 生成时先主动 triggerPageArtifactZip 再等待
 *  （其每条路径都会 resolveWaiters），即可保证 waiter 必然 resolve、无需超时。
 *  @param sessionId 当前会话 ID */
export function getPageArtifactZip(sessionId: string): Promise<Blob | null> {
  const cached = pageArtifactZipCache.get(sessionId)
  if (cached) {
    deletePageArtifactZip(sessionId)
    return Promise.resolve(cached)
  }
  return new Promise<Blob | null>(resolve => {
    const list = pageArtifactZipWaiters.get(sessionId) ?? []
    list.push(resolve)
    pageArtifactZipWaiters.set(sessionId, list)
  })
}

/** 缓存是否就绪（同步探测，不消费——take-once 消费走 getPageArtifactZip）。
 *  与 isPageArtifactZipPending 配合供消费方做「等待 / 主动触发」分流。 */
export function hasPageArtifactZip(sessionId: string): boolean {
  return pageArtifactZipCache.has(sessionId)
}

/** 该 session 是否有 zip 生成正在进行（同步探测）。 */
export function isPageArtifactZipPending(sessionId: string): boolean {
  return pageArtifactZipPending.has(sessionId)
}

/** 删除指定 session 的 page 产物 zip 缓存。
 *  getPageArtifactZip 命中时已自动取走（take-once），常规消费无需再调；
 *  显式丢弃未消费的缓存（如确认放弃该 session 的产物）时使用。
 *  @param sessionId 要删除的会话 ID */
export function deletePageArtifactZip(sessionId: string): void {
  pageArtifactZipCache.delete(sessionId)
  const timer = pageArtifactZipTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    pageArtifactZipTimers.delete(sessionId)
  }
}

function downloadZipBlob(blob: Blob, filename: string, ctx: SubtypeHandlerContext): Promise<void> {
  const api = ctx.getDesktopApi()
  if (api?.saveFilePicker && api?.writeFileBuffer) {
    return api.saveFilePicker({ defaultPath: filename }).then((chosen: string | null) => {
      if (!chosen) throw new DownloadCancelledError()
      return blob.arrayBuffer().then((buf: ArrayBuffer) => api.writeFileBuffer!(chosen, buf))
    })
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  return Promise.resolve()
}

/** 等待子 session 真正跑完（session_status 离开 busy/retry）。
 *  antd_to_eview_orchestrator 是多轮编排 agent，每轮都产出一条 completed 的
 *  assistant 消息，getResultFromMessages 会在首轮完成即返；用 session_status 兜底
 *  等整条流水线结束再继续归档/返回，避免内网偶发"agent 没跑完就往下走"。
 *  超时则放行（agent 仍可在后台继续，归档不会中断它）并返回 'timeout' 让调用方提示。
 *  返回 'idle' 表示 session_status 真正转闲；'timeout' 表示到达 timeoutMs 仍在忙。 */
function waitSessionIdle(
  sync: { data: { session_status?: Record<string, { type?: string } | undefined> } },
  sessionID: string,
  timeoutMs = 24 * 60 * 60 * 1000,
): Promise<'idle' | 'timeout'> {
  return new Promise<'idle' | 'timeout'>((resolve) => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (dispose: () => void, result: 'idle' | 'timeout') => {
      if (disposed) return
      disposed = true
      if (timer) clearTimeout(timer)
      dispose()
      resolve(result)
    }
    const dispose = createRoot((dispose) => {
      createEffect(() => {
        if (disposed) { dispose(); return }
        const status = sync?.data?.session_status?.[sessionID]
        const type = status?.type ?? 'idle'
        if (type === 'busy' || type === 'retry') return
        finish(dispose, 'idle')
      })
      return dispose
    })
    timer = setTimeout(() => finish(dispose, 'timeout'), timeoutMs)
  })
}

const downloadingTabs = new Set<string>()

const pageHandler = {
  ...defaultHandler,
  name: 'page',
  modelEditConfig: pageModelEditConfig,

  /** 下载下拉：两条转换路线都先走 umd-to-antd-vite，
   *  之后分别接 antd-to-eview-react / antd-to-eview-ui（骨架换血路线） */
  downloadOptions: [
    { value: 'eview-react', label: 'Eview-React' },
    // { value: 'eview-ui', label: 'Eview UI' },
  ],

  isDownloadBusy(ctx) {
    return downloadingTabs.has(ctx.tab.id)
  },

  async handleDownload(ctx, option?) {
    if (downloadingTabs.has(ctx.tab.id)) return true

    const { tab, sdk, modelKey, sync, sessionId } = ctx

    if (!sdk || !modelKey || !sessionId) {
      ctx.showOctoToast({ title: '缺少必要参数，无法生成代码' })
      return true
    }

    const filePath = tab.filePath || tab.absoluteFilePath
    if (!filePath) {
      ctx.showOctoToast({ title: '无法获取文件路径' })
      return true
    }

    const srcDirectory = filePath.replace(/[/\\][^/\\]+$/, '')
    const outputDir = `${srcDirectory}-vite`
    // 下拉选中项决定后续 skill 路线；未声明 option 的调用（如 buildArchiveSrc 触发）走默认 eview-react
    const target = option === 'eview-ui' ? 'eview-ui' : 'eview-react'
    let childSessionId: string | undefined

    // const loadingId = showOctoToast({ title: '正在运行编排 agent...', persistent: true })
    downloadingTabs.add(tab.id)
    try {
      const startTime = Date.now()
      const result = await antdToEviewOrchestrator({
        sdk: sdk!,
        sync,
        modelKey: modelKey!,
        rootSession: sessionId!,
        srcDirectory,
        target,
        onSessionCreated: (id: string) => {
          childSessionId = id
          setAgentExecution(prev => ({ ...prev, [ctx.tab.id]: { childSessionId: id, title: `antd→${target} 编排 Agent`, visible: true } }))
        },
      })

      if (result.error) throw new Error(result.error)
      if (!childSessionId) throw new Error('Agent session not created')

      // 编排 agent 多轮跑，getResultFromMessages 首轮即返；用 session_status 兜底等整条流水线结束再归档
      const idleState = await waitSessionIdle(sync, childSessionId)
      if (idleState === 'timeout') {
        ctx.showOctoToast({ title: '编排 Agent 运行超时（已超过 2 小时），建议检查运行状态' })
      }

      try {
        // const zipBlob = await packOutputDir(ctx, outputDir)
        // const zipName = `${tab.title.replace(/\.html?$/i, '')}-eview-react.zip`
        // await downloadZipBlob(zipBlob, zipName, ctx)
      } finally {
        await sdk!.client.session.update({
          sessionID: childSessionId,
          body: { time: { archived: Date.now() } },
        }).catch(() => {})
      }

      const elapsedMs = Date.now() - startTime
      const secs = Math.round(elapsedMs / 1000)
      const duration = secs < 60
        ? `${secs} 秒`
        : `${Math.floor(secs / 60)} 分 ${secs % 60} 秒`

      const msgResult = await sdk!.client.session.messages({ sessionID: childSessionId }).catch((err: unknown) => {
        console.warn('[antd→eview orchestrator] 获取消息失败:', err)
        return null
      })
      const msgItems = (msgResult?.data ?? []) as Array<{
        info: {
          role?: string
          agent?: string
          modelID?: string
          cost?: number
          tokens?: { input?: number; output?: number }
          time?: { created?: number; completed?: number }
        }
        parts: unknown[]
      }>
      const assistantMsgs = msgItems.filter(item => item.info.role === 'assistant')
      const totalCost = assistantMsgs.reduce((sum, item) => sum + (item.info.cost ?? 0), 0)
      const totalTokens = assistantMsgs.reduce((sum, item) => sum + ((item.info.tokens?.input ?? 0) + (item.info.tokens?.output ?? 0)), 0)

      octoLogLazy(() => ['[antd→eview orchestrator] 消息记录:', {
        childSessionId,
        messageCount: msgItems.length,
        duration,
        totalCost,
        totalTokens,
        messages: msgItems.map(item => ({
          role: item.info.role,
          agent: item.info.agent,
          model: item.info.modelID,
          time: item.info.time,
          cost: item.info.cost,
          tokens: item.info.tokens,
          partCount: item.parts.length,
        })),
      }])
      octoLog('[antd→eview orchestrator] 完整消息:', msgItems)

      const desktopApi = ctx.getDesktopApi()
      if (desktopApi?.writeFileBuffer) {
        const debugPath = `${sdk!.directory}/.octo/${sessionId}/debug-log/orchestrator-${childSessionId}.json`
        const payload = JSON.stringify({
          childSessionId,
          rootSessionId: sessionId,
          savedAt: Date.now(),
          duration,
          totalCost,
          totalTokens,
          messages: msgItems,
        }, null, 2)
        await desktopApi.writeFileBuffer(debugPath, new TextEncoder().encode(payload).buffer).then(
          () => octoLog('[antd→eview orchestrator] 消息已保存至:', debugPath),
          (err: unknown) => console.warn('[antd→eview orchestrator] 消息持久化失败:', err),
        )
      }

      const tokensStr = totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : `${totalTokens}`
      const costStr = totalCost > 0 ? ` · $${totalCost.toFixed(2)}` : ''

      // dismissOctoToast(loadingId)
      ctx.showOctoToast({
        title: '编排完成',
        description: `耗时 ${duration} · 上下文 ${tokensStr} tokens${costStr}`,
      })
      return true
    } catch (e) {
      // dismissOctoToast(loadingId)
      if (e instanceof DownloadCancelledError) throw e
      throw e
    } finally {
      downloadingTabs.delete(tab.id)
    }
  },
  components: {
    actionBar: {
      extraButtons: [
        {
          id: 'theme-toggle',
          label: () => isDarkTheme() ? '浅色' : '深色',
          icon: () => isDarkTheme() ? <IconSun /> : <IconMoon />,
          position: 'before-comment',
          tooltip: () => isDarkTheme() ? '切换为浅色模式' : '切换为深色模式',
          onClick: (ctx) => {
            const next = !isDarkTheme()
            setDarkTheme(next)
            ctx.postMessageToIframe?.({ type: 'od:toggle-theme' })
          },
        },
      ],
    },
  },

  async buildArchiveSrc(ctx) {
    try {
      const api = ctx.getDesktopApi()
      if (!api?.listDirectory || !api?.readFileBuffer) return null
      const filePath = ctx.tab.filePath || ctx.tab.absoluteFilePath
      if (!filePath) return null
      const codeDir = `${filePath.replace(/[/\\][^/\\]+$/, '')}-eview-react`

      const listFiles = async () =>
        ((await api.listDirectory!(codeDir)) ?? []).filter(e => e.type === 'file')

      let files = await listFiles()
      if (files.length === 0) {
        ctx.showOctoToast({ title: '代码包尚未生成，正在触发下载流程...' })
        await pageHandler.handleDownload(ctx)
        files = await listFiles()
      }
      if (files.length === 0) return null

      const skipFiles = new Set(['.umd-conversion.json', '.conversion-result.json', '.migration-result.json', '.icon-result.json', '.npmrc', 'package-lock.json'])
      const out: { path: string; content: Uint8Array }[] = []
      for (const entry of files) {
        const rel = entry.path.replace(/\\/g, '/')
        if (rel.startsWith('node_modules/') || rel.startsWith('.history/')) continue
        if (skipFiles.has(rel)) continue
        const buf = await api.readFileBuffer(`${codeDir}/${rel}`)
        if (buf) out.push({ path: `download-eview-react/${rel}`, content: new Uint8Array(buf) })
      }
      return { files: out }
    } catch (err) {
      console.warn('[Archive] buildArchiveSrc failed:', err)
      return null
    }
  },

  /** 历史记录入口 1：'.'（index.page.html 自身）+ 动态发现的源码文件（样式/脚本等）。
   *  agent-update 跳过：tab 内容先于磁盘文件变化，此时快照会复制到旧文件（同 gts）。
   *  edit/agent-file-edit 时入口未变则返回 null：中间态不产生版本（见 entryUnchanged）；
   *  open 事件不做该过滤（switchVersion 用它取恢复清单，返回 null 会导致无法还原） */
  async onHistoryTrigger(event, ctx) {
    if (event.type === 'agent-update') return null
    if ((event.type === 'edit' || event.type === 'agent-file-edit') && await entryUnchanged(ctx)) return null
    return ['.', ...(await discoverSourceFiles(ctx))]
  },

  /** 历史记录入口 2：把版本内每个文件拷回原路径，并同步 tab 内容（HTML 自身可能变化）。
   *  参照 components 的「记录什么就恢复什么」：优先按版本目录内的 __manifest.json
   *  （快照时的完整文件清单）还原——记录之后被删除的文件也能恢复回来；
   *  无清单的旧版本回退到 files（由当前目录发现结果 ∩ 版本内容交集而来） */
  async applyVersionFiles(ctx, files) {
    const { tab, getDesktopApi, updateTabContent } = ctx
    const api = getDesktopApi()
    const versionDir = files[0]?.filePath.replace(/[/\\][^/\\]+$/, '')
    if (!api?.copyFileTo || !api?.readFileBuffer || !tab.filePath || !versionDir) return

    const sep = versionDir.includes('\\') ? '\\' : '/'
    const rels = (await readVersionManifest(api.readFileBuffer, versionDir)) ?? files.map(f => f.relativePath)

    for (const rel of rels) {
      const dest = resolveRelativePath(rel, tab.filePath)
      try {
        await api.copyFileTo(versionDir + sep + relativePathToId(rel) + getExt(dest), dest)
      } catch {
        // 版本里缺该文件（快照时复制失败）时静默跳过
      }
    }

    const buf = await api.readFileBuffer(tab.filePath)
    if (buf && updateTabContent) {
      updateTabContent(tab.id, new TextDecoder().decode(buf))
    }
  },
} satisfies SubtypeHandler

export default pageHandler

/** 读版本目录内的快照文件清单；不存在/损坏返回 null（走回退路径） */
async function readVersionManifest(
  readFileBuffer: (path: string) => Promise<ArrayBuffer | null>,
  versionDir: string,
): Promise<string[] | null> {
  try {
    const buf = await readFileBuffer(versionDir + (versionDir.includes('\\') ? '\\' : '/') + VERSION_MANIFEST_FILE)
    if (!buf) return null
    const parsed = JSON.parse(new TextDecoder().decode(buf)) as { files?: unknown }
    return Array.isArray(parsed.files) && parsed.files.every(f => typeof f === 'string') ? parsed.files as string[] : null
  } catch {
    return null
  }
}

