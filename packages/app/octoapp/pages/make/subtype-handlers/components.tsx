import { octoLog } from "@/utils/octo-log"
import type { SubtypeHandler, CanvasEditResult, SubtypeHandlerContext, HistoryTriggerEvent } from './types'
import type { ModelEditConfig } from '../components/model-edit-items/types'
import { defaultModelEditConfig, downloadBlob } from './default'
import { demoIconConfig } from './demo'
import type { JSX } from 'solid-js'
import type { DesktopApi } from '../lib/electron-api'
import { createSignal } from 'solid-js'
import JSZip from 'jszip'
import { showPromiseToast } from '../components/octo-toast'
import { registerCustomBridge } from '../utils/custom-bridge-registry'
import { relativePathToId, resolveRelativePath, getExt, type VersionFile } from '../utils/history-store'
import { saveCanvasDownload } from './c2d-save'

registerCustomBridge('components-theme', {
  script: `
(function() {
  octoLog('[ComponentsTheme] Loaded')
  window.parent.postMessage({ type: 'od:components-theme-loaded' }, '*')
  window.addEventListener('message', function(e) {
    var d = e && e.data
    if (!d || d.type !== 'od:toggle-theme') return
    document.documentElement.classList.toggle('dark')
  })
})()
  `,
  position: 'body',
})

const [busy, setBusy] = createSignal(false)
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

async function packDirFiles(api: DesktopApi, dir: string): Promise<{ path: string; content: Uint8Array }[]> {
  const entries = (await api.listDirectory!(dir)) ?? []
  const base = dir.replace(/[\\/]+$/, '')
  const files: { path: string; content: Uint8Array }[] = []
  for (const e of entries) {
    if (e.type !== 'file') continue
    const buf = await api.readFileBuffer!(`${base}/${e.path}`)
    if (buf) files.push({ path: e.path.replace(/\\/g, '/'), content: new Uint8Array(buf) })
  }
  return files
}

async function packDirZip(api: DesktopApi, dir: string): Promise<Blob> {
  const files = await packDirFiles(api, dir)
  const zip = new JSZip()
  for (const f of files) {
    zip.file(f.path, f.content)
  }
  return await zip.generateAsync({ type: 'blob' })
}

function wrapComponentsPrompt(filePath: string, body: string): string {
  const previewRoot = filePath.replace(/[/\\][^/\\]+$/, '')
  return [
    `预览页面源码根目录：${previewRoot}`,
    '该预览由 ict-component-creator skill 的 build.mjs 编译生成，index.components.html 是编译产物，不可直接编辑。',
    '真正的源码在 components/{组件名}/index.jsx、index.css 以及 demo.jsx 中。',
    '请按下方信息定位源码、应用变更，然后重新编译并验证。',
    '',
    body,
    '',
    '操作要求：',
    '1. 按类名在 components/*/index.jsx（结构、文本）和 index.css（样式）中定位对应代码；展示区布局改 demo.jsx',
    '2. 只改源码文件，不要改 index.components.html',
    `3. 重新编译：node scripts/build.mjs --dir "${previewRoot}"`,
    `4. 验证：node scripts/verify-build.mjs --dir "${previewRoot}"`,
    '5. build 产物 index.components.html 更新后预览会自动刷新',
  ].join('\n')
}

const componentsModelEditConfig: ModelEditConfig = {
  saveCallback: async (args) => wrapComponentsPrompt(args.filePath, await defaultModelEditConfig.saveCallback(args)),
  deleteCallback: async (args) => wrapComponentsPrompt(args.filePath, await defaultModelEditConfig.deleteCallback(args)),
  /** 选中 svg/img 元素时开放图标弹窗替换（与 demo 一致）；确认产生的 prompt 再包一层
   *  components 源码定位/重编译指引——index.components.html 是编译产物，改源码后 rebuild */
  iconConfig: {
    ...demoIconConfig,
    onConfirm: async (args) => wrapComponentsPrompt(args.filePath, await demoIconConfig.onConfirm(args)),
  },
}

export default {
  name: 'components',

  modelEditConfig: componentsModelEditConfig,

  async handleDownload(ctx) {
    const { tab, showOctoToast, getDesktopApi } = ctx
    if (busy()) return true
    setBusy(true)
    try {
      const api = getDesktopApi()
      if (!api?.listDirectory || !api?.readFileBuffer) {
        showOctoToast({ title: '当前环境不支持目录读取' })
        return true
      }
      const filePath = tab.filePath || tab.absoluteFilePath
      if (!filePath) {
        showOctoToast({ title: '无法获取文件路径' })
        return true
      }
      const dir = filePath.replace(/[/\\][^/\\]+$/, '')
      const parts = filePath.split(/[/\\]/).filter(Boolean)
      const layerName = parts.length >= 4 ? parts[parts.length - 4] : (parts[parts.length - 2] || 'export')
      const zipName = `${layerName}.zip`

      const p = (async () => {
        const blob = await packDirZip(api, dir)
        if (api.saveFilePicker && api.writeFileBuffer) {
          const chosen = await api.saveFilePicker({ defaultPath: zipName })
          if (!chosen) return '已取消'
          await api.writeFileBuffer(chosen, await blob.arrayBuffer())
          return '已保存'
        }
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = zipName
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        return '已下载'
      })()

      showPromiseToast(p, {
        loading: '正在打包…',
        success: (msg: string) => msg,
        error: (e: unknown) => `打包失败: ${e instanceof Error ? e.message : String(e)}`,
      })
      try { await p } catch { /* toast 已处理 */ }
      return true
    } finally {
      setBusy(false)
    }
  },

  async handleCanvasEdit(ctx): Promise<CanvasEditResult> {
    const { tab, showOctoToast, sessionId, observedUrlsGetter } = ctx

    // 失败回退 tab.content（打包器内再回退读盘），行为与原实现一致。
    const { requestLiveHtmlSnapshot, toStaticSnapshot } = await import('../utils/html-snapshot')
    const { cleanBridgeContent } = await import('../utils/bridge-cleaner')
    const snapshot = await requestLiveHtmlSnapshot(ctx.iframeElementGetter)
    if (!snapshot) {
      console.warn('[canvas-edit] 快照获取失败，回退源文件:', { hasGetter: !!ctx.iframeElementGetter })
      showOctoToast({ title: '快照获取失败，已使用源文件' })
    }
    const htmlContent = snapshot ? toStaticSnapshot(cleanBridgeContent(snapshot)) : ctx.extractCodeBlock(tab.content, 'html')
    const { createC2DZip } = await import('../utils/canvas-to-design')
    const buildZip = () => createC2DZip({
      htmlContent,
      contentIsFinal: !!snapshot,
      htmlFilePath: tab.filePath || '',
      tabTitle: tab.title,
      observedUrls: observedUrlsGetter?.() ?? [],
    })

    if (!localStorage.getItem('uiplusToken')) {
      showOctoToast({ title: '生成ZIP文件...' })
      const zipBlob = await buildZip()
      const zipName = tab.title.toLowerCase().endsWith('.html') ? tab.title.slice(0, -5) : tab.title
      await downloadBlob(new Uint8Array(await zipBlob.arrayBuffer()), `${zipName}.zip`, 'application/zip')
      return { handled: true }
    }

    return {
      handled: true,
      options: {
        getZip: async () => buildZip(),
        downloadHtml: (data) => saveCanvasDownload(data, ctx),
        config: { designName: tab.title, sessionId: sessionId ?? '' },
      },
    }
  },

  async handleComment() {
    return false
  },

  async buildArchiveSrc(ctx) {
    try {
      const { tab, getDesktopApi } = ctx
      const api = getDesktopApi()
      if (!api?.listDirectory || !api?.readFileBuffer) return null
      const filePath = tab.filePath || tab.absoluteFilePath
      if (!filePath) return null
      const dir = filePath.replace(/[/\\][^/\\]+$/, '')
      const files = await packDirFiles(api, dir)
      return { files }
    } catch (err) {
      console.warn('[Archive] buildArchiveSrc failed:', err)
      return null
    }
  },

  async onHistoryTrigger(_event: HistoryTriggerEvent, ctx: SubtypeHandlerContext) {
    /** '.' 必含；data.js（package-a2ui 结构产物）存在时一并纳入——components 页的图标等修改
     *  由模型直接写 data.js，漏了它历史就检测不到内容变化（永远"内容未变"不记录） */
    const api = ctx.getDesktopApi()
    const filePath = ctx.tab.filePath || ctx.tab.absoluteFilePath
    if (api?.statFile && filePath) {
      const dir = filePath.replace(/[/\\][^/\\]+$/, '')
      const st = await api.statFile(`${dir}/data.js`).catch(() => null)
      if (st) return ['.', 'data.js']
    }
    return ['.']
  },

  async applyVersionFiles(ctx, files: VersionFile[]) {
    const { tab, getDesktopApi, updateTabContent } = ctx
    const api = getDesktopApi()
    if (!api?.copyFileTo || !api?.readFileBuffer || !tab.filePath) return
    for (const rel of ['.', 'data.js']) {
      const id = relativePathToId(rel)
      const ext = getExt(resolveRelativePath(rel, tab.filePath))
      const vf = files.find(f => f.fileName === id + ext)
      if (!vf) continue
      try { await api.copyFileTo(vf.filePath, resolveRelativePath(rel, tab.filePath)) } catch {}
    }
    const buf = await api.readFileBuffer(tab.filePath)
    if (buf && updateTabContent) updateTabContent(tab.id, new TextDecoder().decode(buf))
  },

  components: {
    actionBar: {
      extraButtons: [
        // {
        //   id: 'components-action',
        //   label: '操作',
        //   position: 'after-download',
        //   order: 1,
        //   tooltip: '自定义操作',
        //   onClick: async (ctx) => {
        //     ctx.showOctoToast({ title: '已触发' })
        //   },
        // },
        {
          id: 'theme-toggle',
          label: () => isDarkTheme() ? '浅色' : '深色',
          icon: () => isDarkTheme() ? IconSun() : IconMoon(),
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
} satisfies SubtypeHandler
