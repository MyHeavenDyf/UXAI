import { createHistoryStore, fnv1aHash, type VersionEntry, type HistoryActor, resolveRelativePath } from "../utils/history-store"
import { getSubtypeHandler } from "../utils/subtype-registry"
import { getSubtypeConfig, isCanvasEditingEnabled } from "../utils/subtype-config"
import type { HistoryTriggerEvent, SubtypeHandlerContext } from "./types"
import type { ResultTab } from "../components/result-viewer/tab-store"
import { getDesktopApi } from "../lib/electron-api"
import { isCriticPath } from "../utils/critic-review"
import { showOctoToast } from "../components/octo-toast"
import { tracker } from "@/utils/tracker"

export interface HistoryControllerCallbacks {
  setVersionList: (updater: (prev: VersionEntry[]) => VersionEntry[]) => void
  setCurrentVersionId: (updater: (prev: string | null) => string | null) => void
  updateTabContent: (id: string, content: string) => void
  setFilesRefreshKey: (updater: (prev: number) => number) => void
  isActiveTab: (id: string) => boolean
  /** 用户操作（资产库/图标/模型编辑保存等）是否进行中——从 sendTextToAgent 调用开始
   *  到 model-edit:reply-done（或 session.idle 兜底）结束。
   *  'turn' 模式在此期间只 coalesce 不记录，避免模型轮内多次写文件产生多条中间态版本，
   *  只在操作结束时记一条最终态 */
  isUserActionPending?: () => boolean
  /** 画布直接编辑：模型轮版本记录成功后上抛本轮版本 id */
  onAgentTurnVersion?: (tabId: string, versionId: string) => void
}

export function removePersistedCurrentBySession(projectDir: string, sessionId: string): void {
  if (!projectDir || !sessionId) return
  const base = [projectDir.replace(/\\/g, "/"), ".octo", sessionId, "outputs"].join("/")
  const prefix = "octo:history:current:"
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k?.startsWith(prefix)) continue
      const p = k.slice(prefix.length).replace(/\\/g, "/")
      if (p === base || p.startsWith(base + "/")) keys.push(k)
    }
    keys.forEach((k) => localStorage.removeItem(k))
  } catch {}
}

export function createHistoryController(callbacks: HistoryControllerCallbacks) {
  const historyStore = createHistoryStore()
  const writingTabs = new Set<string>()
  const lastFileHash = new Map<string, string>()
  // 版本列表代数：loadVersions/refreshVersions 完成后校验，防止过期的磁盘快照覆盖新记录
  let listGeneration = 0

  /** 读文件并算 hash */
  async function getFileHash(filePath: string): Promise<string | null> {
    const api = getDesktopApi()
    const buf = await api?.readFileBuffer?.(filePath)
    if (!buf) return null
    return fnv1aHash(buf)
  }

  /** 取 tab 关联的全部文件相对路径（由 subtype handler 决定）。
   *  default 只关心 HTML 自身（"."），prototype 关心 a2ui-data 下各 .json（+孪生）或旧页 data.js。
   *  这样 onFileRefresh 能检测到 agent 对 A2UI 数据文件的修改（HTML 不变时也能触发）。 */
  async function getTabFiles(tab: ResultTab): Promise<string[]> {
    const handler = getSubtypeHandler(tab.subtype)
    const ctx = buildCtx(tab)
    return (await handler?.onHistoryTrigger?.({ type: "agent-file-edit" }, ctx)) ?? ["."]
  }

  /** 计算 tab 关联的所有文件的合并 hash。
   *  把每个文件的 hash 用 "|" 拼接，任一文件变化都会改变合并 hash。 */
  async function getTabFileSetHash(tab: ResultTab): Promise<string | null> {
    if (!tab.filePath) return null
    const files = await getTabFiles(tab)
    if (!files || files.length === 0) return null
    const hashes: string[] = []
    for (const rel of files) {
      const filePath = resolveRelativePath(rel, tab.filePath)
      const h = await getFileHash(filePath)
      if (h) hashes.push(h)
    }
    return hashes.length > 0 ? hashes.join("|") : null
  }

  function buildCtx(tab: ResultTab): SubtypeHandlerContext {
    return {
      tab,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock: (text: string, lang: string) => {
        const re = new RegExp("```" + lang + "\\s*\\n([\\s\\S]*?)\\n?```", "i")
        const m = text.match(re)
        return m ? m[1].trim() : text.trim()
      },
      usePixsoTransport: async () => ({ uploadResult: { webview: null }, actions: [] }),
      updateTabContent: callbacks.updateTabContent,
    }
  }

  function isEligible(tab: ResultTab): boolean {
    // 画布编辑可用的本地 HTML（设计文件面板打开）与产物 html 同等参与版本体系；
    const localHtmlEligible =
      tab.type === "local-file" &&
      isCanvasEditingEnabled(tab.subtype) &&
      /\.html?$/i.test(tab.title || "")
    if (tab.type !== "html" && !localHtmlEligible) return false
    if (!tab.filePath) return false
    // fastui:// 是预览卡片的产物身份,不是磁盘文件(SPEC-DES-004)
    if (tab.filePath.startsWith("http") || tab.filePath.startsWith("fastui://")) return false
    // 评审报告、快照、修改稿不是用户的产物,打开查看时不留历史版本(SPEC-DES-014 §4.4)
    if (isCriticPath(tab.filePath)) return false
    return true
  }

  function getPersistedCurrentId(filePath: string): string | null {
    try {
      return localStorage.getItem("octo:history:current:" + filePath)
    } catch {
      return null
    }
  }

  function setPersistedCurrentId(filePath: string, id: string): void {
    try {
      localStorage.setItem("octo:history:current:" + filePath, id)
    } catch {}
  }

  async function trigger(tab: ResultTab, event: HistoryTriggerEvent, actor: HistoryActor): Promise<VersionEntry | null> {
    if (!isEligible(tab)) return null
    const handler = getSubtypeHandler(tab.subtype)
    const ctx = buildCtx(tab)
    const files = await handler?.onHistoryTrigger?.(event, ctx)
    if (!files || files.length === 0) return null

    if (event.type === "open") {
      // init 条件：该文件无任何历史（不要求 tab 首次打开）。
      // 有历史则跳过——不补建（有 user/agent 版本但缺 init 时，补建的 init 内容是错的）
      const existing = await historyStore.listVersions(tab)
      if (existing.length > 0) {
        listGeneration++
        callbacks.setVersionList(() => existing)

        const persistedId = getPersistedCurrentId(tab.filePath!)
        const persistedEntry = persistedId ? existing.find((e) => e.id === persistedId) : undefined
        const compareEntry = persistedEntry ?? existing[0]
        if (await currentMatchesVersion(tab, files, compareEntry.id)) {
          callbacks.setCurrentVersionId(() => compareEntry.id)
          setPersistedCurrentId(tab.filePath!, compareEntry.id)
          return null
        }
        const entry = await historyStore.recordVersion(tab, "agent", files, getSubtypeConfig(tab.subtype).history?.maxVersions)
        if (entry) {
          setPersistedCurrentId(tab.filePath!, entry.id)
          if (callbacks.isActiveTab(tab.id)) {
            const list = await historyStore.listVersions(tab)
            callbacks.setVersionList(() => list)
            callbacks.setCurrentVersionId(() => entry.id)
          } else {
            callbacks.setVersionList((prev) => [entry, ...prev])
            callbacks.setCurrentVersionId(() => entry.id)
          }
        } else {
          callbacks.setCurrentVersionId(() => compareEntry.id)
        }
        return null
      }
    }

    // 同内容同 actor 去重：一次模型编辑会并发触发多路事件（file.edited / watcher /
    // tool.success / step.ended / onFilesRefresh，可能再加路径 A），每路都可能走到
    // recordVersion；若最新版本已由同一 actor 记录且内容一致，跳过本次记录。
    if (actor !== "init") {
      const existing = await historyStore.listVersions(tab)
      const newest = existing[0]
      if (newest && newest.actor === actor) {
        const currentHash = await getTabFileSetHash(tab)
        const versionFiles = await historyStore.getVersionFiles(newest.id, tab, files)
        const hashes: string[] = []
        for (const vf of versionFiles) {
          const h = await getFileHash(vf.filePath)
          if (h) hashes.push(h)
        }
        if (currentHash && hashes.join("|") === currentHash) {
          callbacks.setCurrentVersionId(() => newest.id)
          return newest
        }
      }
    }

    const entry = await historyStore.recordVersion(tab, actor, files, getSubtypeConfig(tab.subtype).history?.maxVersions)
    if (entry) {
      if (actor === "agent") {
        try {
          const api = getDesktopApi()
          const manifestPath = [entry.folderPath, "__manifest.json"].join("/")
          let manifest: Record<string, unknown> = {}
          try {
            const buf = await api?.readFileBuffer?.(manifestPath)
            if (buf) manifest = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>
          } catch { /* 无旧 manifest 时新建 */ }
          const summary = pendingAgentSummary.trim().slice(0, 60)
          const next = { ...manifest, src: "octo", name: summary ? `Octo · ${summary}` : "Octo" }
          const encoded = new TextEncoder().encode(JSON.stringify(next, null, 2))
          await api?.writeFileBuffer?.(manifestPath, encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer)
        } catch (err) {
          console.warn("[history] agent version manifest write failed", err)
        }
        pendingAgentSummary = ""
      }
      // 使进行中的 loadVersions/refreshVersions 失效（它们的快照可能不含本条记录）
      listGeneration++
      if (callbacks.isActiveTab(tab.id)) {
        // 激活 tab：重拉磁盘列表，自愈任何过期快照
        const list = await historyStore.listVersions(tab)
        callbacks.setVersionList(() => list)
        callbacks.setCurrentVersionId(() => entry.id)
      } else {
        callbacks.setVersionList((prev) => [entry, ...prev])
      }
      setPersistedCurrentId(tab.filePath!, entry.id)
    }
    return entry
  }

  /** 画布直接编辑的 tab（仅这类走新版本语义；其它 subtype 走旧指针语义） */
  function isCanvasEditingTab(tab: ResultTab): boolean {
    return isCanvasEditingEnabled(tab.subtype) && isEligible(tab)
  }

  async function switchVersion(entry: VersionEntry, tab: ResultTab): Promise<void> {
    const handler = getSubtypeHandler(tab.subtype)
    const ctx = buildCtx(tab)

    const load = (paths: string[]) => historyStore.getVersionFiles(entry.id, tab, paths)
    const files = (await handler?.resolveVersionFiles?.(ctx, load)) ??
      await load((await handler?.onHistoryTrigger?.({ type: "open", isNew: false }, ctx)) ?? ["."])

    writingTabs.add(tab.id)
    try {
      if (handler?.applyVersionFiles) {
        await handler.applyVersionFiles(ctx, files)
      }
      // 画布直接编辑（docs/07 三.3）：回到某版本 = 新建一条「回到旧版本」版本，不删除之后的版本。
      // 旧语义（仅移动 current 指针 + localStorage 持久化）仅保留给非 canvasEditing 的旧链路。
      if (isCanvasEditingTab(tab)) {
        // 恢复后的文件内容回写 tab（applyVersionFiles 已写源文件）
        const api = getDesktopApi()
        const buf = await api?.readFileBuffer?.(tab.filePath!)
        if (buf) callbacks.updateTabContent(tab.id, new TextDecoder().decode(buf))
        // 记录 restore 版本（recordUserVersion 自带同 hash 守卫 + manifest 元数据）
        await recordUserVersion(tab, { src: "restore", label: "回到旧版本", items: [] })
        callbacks.setFilesRefreshKey((k) => k + 1)
        return
      }
      callbacks.setCurrentVersionId(() => entry.id)
      setPersistedCurrentId(tab.filePath!, entry.id)
      callbacks.setFilesRefreshKey((k) => k + 1)
      const hash = await getTabFileSetHash(tab)
      if (hash) {
        lastFileHash.set(tab.filePath!, hash)
      }
    } finally {
      writingTabs.delete(tab.id)
    }
  }


  async function restoreFilesBefore(tab: ResultTab, cutoffMs: number): Promise<"restored" | "deleted" | "none"> {
    if (!isEligible(tab)) return "none"
    const list = await historyStore.listVersions(tab)
    if (list.length === 0) return "none"

    const handler = getSubtypeHandler(tab.subtype)
    const ctx = buildCtx(tab)
    const api = getDesktopApi()
    writingTabs.add(tab.id)
    try {
      // listVersions 按时间倒序，find 命中的第一个即 cutoff 之前最新的版本
      const target = list.find((v) => v.timestamp < cutoffMs)
      if (target) {
        const load = (paths: string[]) => historyStore.getVersionFiles(target.id, tab, paths)
        const resolvedFiles = await handler?.resolveVersionFiles?.(ctx, load)
        const configFiles = resolvedFiles
          ? []
          : (await handler?.onHistoryTrigger?.({ type: "open", isNew: false }, ctx)) ?? ["."]
        const files = resolvedFiles ?? await load(configFiles)
        if (handler?.applyVersionFiles) {
          await handler.applyVersionFiles(ctx, files)
        } else {
          for (const f of files) await api?.copyFileTo?.(f.filePath, f.originalPath)
        }
        const restored = new Set(files.map((f) => f.relativePath))
        for (const rel of configFiles) {
          // "." 是产物主文件，绝不在 sibling 清理范围（防版本文件夹形态异常时误删主文件）
          if (rel === "." || rel === "./" || restored.has(rel)) continue
          await api?.deleteFile?.(resolveRelativePath(rel, tab.filePath!))
        }
        const hash = await getTabFileSetHash(tab)
        if (hash) lastFileHash.set(tab.filePath!, hash)
        return "restored"
      }

      if (handler?.deleteCurrentArtifact) {
        await handler.deleteCurrentArtifact(ctx)
        return "deleted"
      }
      const configFiles = (await handler?.onHistoryTrigger?.({ type: "open", isNew: false }, ctx)) ?? ["."]
      const oldest = list[list.length - 1]!
      const files = await historyStore.getVersionFiles(oldest.id, tab, configFiles)
      for (const f of files) await api?.deleteFile?.(f.originalPath)
      return "deleted"
    } finally {
      writingTabs.delete(tab.id)
    }
  }

  async function recordInitIfNeeded(tab: ResultTab): Promise<void> {
    if (!isEligible(tab)) return
    const existing = await historyStore.listVersions(tab)
    if (existing.length > 0) return
    const files = await getTabFiles(tab)
    if (tab.subtype === "3d" && files.length === 0) return
    await historyStore.recordVersion(tab, "init", files.length > 0 ? files : ["."])
  }

  /** 返回当前内容是否已在历史版本里(刚记下,或最新版本就是它) */
  async function recordAgentIfNeeded(tab: ResultTab): Promise<boolean> {
    if (!isEligible(tab)) return false
    const files = await getTabFiles(tab)
    if (files.length === 0) return false
    const hashes: string[] = []
    for (const rel of files) {
      const h = await getFileHash(resolveRelativePath(rel, tab.filePath!))
      if (h) hashes.push(h)
    }
    if (hashes.length === 0) return false
    const currentHash = hashes.join("|")
    const existing = await historyStore.listVersions(tab)
    const newest = existing[0]
    if (newest) {
      const versionFiles = await historyStore.getVersionFiles(newest.id, tab, files)
      const versionHashes: string[] = []
      for (const vf of versionFiles) {
        const h = await getFileHash(vf.filePath)
        if (h) versionHashes.push(h)
      }
      if (versionHashes.length > 0 && versionHashes.join("|") === currentHash) return true
    }
    const entry = await historyStore.recordVersion(tab, "agent", files)
    return !!entry
  }

  /** 页面类型登记的关联文件(历史版本的记录范围);没有历史版本功能的类型返回 null */
  async function relatedFiles(tab: ResultTab): Promise<string[] | null> {
    const handler = getSubtypeHandler(tab.subtype)
    return (await handler?.onHistoryTrigger?.({ type: "open", isNew: false }, buildCtx(tab))) ?? null
  }

  /** 用外部内容替换页面文件(采用 DMG 修改稿,SPEC-DES-014 §4.6):write 前后各记一版,内容没变的不重复记。
   *  前端写文件没有 file.edited 事件,历史列表与变更基线在这里自己推进。
   *  修改前的内容没能存进历史版本时不写:写了就找不回来。文件已不存在则没有可记的,直接写 */
  async function replaceContent(tab: ResultTab, write: () => Promise<void>): Promise<void> {
    if (await getDesktopApi()?.readFileBuffer?.(tab.filePath!, true)) {
      await recordInitIfNeeded(tab)
      if (!(await recordAgentIfNeeded(tab))) {
        throw new Error("修改前的内容未能存入历史记录，原页面没有改动，请稍后重试")
      }
    }
    beginWrite(tab.id)
    try {
      await write()
      await recordInitIfNeeded(tab)
      await recordAgentIfNeeded(tab)
      await syncFileHash(tab)
      const list = await historyStore.listVersions(tab)
      if (list[0]) setPersistedCurrentId(tab.filePath!, list[0].id)
      if (callbacks.isActiveTab(tab.id)) {
        listGeneration++
        callbacks.setVersionList(() => list)
        callbacks.setCurrentVersionId(() => list[0]?.id ?? null)
      }
    } finally {
      endWrite(tab.id)
    }
  }

  async function onUserEdit(tab: ResultTab): Promise<void> {
    if (!isEligible(tab)) return
    /** 内容未变守卫：当前文件集 hash 与上次记录/同步基线一致（空提交、同一编辑的重复派发）时
     *  不再记 user 版本——recordVersion 无内容去重，同一分钟内两条会产生"内容与时间都一样"的重复记录 */
    const hash = await getTabFileSetHash(tab)
    if (hash && hash === lastFileHash.get(tab.filePath!)) return
    await trigger(tab, { type: "edit" }, "user")
    if (hash) {
      lastFileHash.set(tab.filePath!, hash)
    }
  }

  /** 画布直接编辑的版本入口（docs/07：手动修改延迟合并成版本；auto/pre/manual/restore 来源）。
   *  与 onUserEdit 的区别：返回是否实际创建（供 editSession 清 dirty），并接受来源元数据；
   *  元数据（name/named/src/items）写入版本文件夹的 __manifest.json（version-panel 展示用）。 */
  async function recordUserVersion(
    tab: ResultTab,
    meta: { src: "auto" | "pre" | "manual" | "restore"; label: string; items: string[]; name?: string }
  ): Promise<boolean> {
    if (!isEligible(tab)) return false
    const hash = await getTabFileSetHash(tab)
    if (hash && hash === lastFileHash.get(tab.filePath!)) return false
    const entry = await trigger(tab, { type: "edit" }, "user")
    if (hash) {
      lastFileHash.set(tab.filePath!, hash)
    }
    // 元数据写入版本文件夹 __manifest.json（best-effort；读侧缺省回退 actor 推导）
    if (entry) {
      try {
        const api = getDesktopApi()
        const manifestPath = [entry.folderPath, "__manifest.json"].join("/")
        let manifest: Record<string, unknown> = {}
        try {
          const buf = await api?.readFileBuffer?.(manifestPath)
          if (buf) manifest = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>
        } catch { /* 无旧 manifest 时新建 */ }
        const rels = Array.isArray(manifest.rels) ? (manifest.rels as string[]) : []
        const next = { ...manifest, rels, src: meta.src, name: meta.name ?? meta.label, items: meta.items.slice(-10), named: meta.src === "manual" && !!meta.name }
        const encoded = new TextEncoder().encode(JSON.stringify(next, null, 2))
        await api?.writeFileBuffer?.(manifestPath, encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer)
      } catch (err) {
        console.warn("[history] recordUserVersion manifest write failed", err)
      }
      listGeneration++
      if (callbacks.isActiveTab(tab.id)) {
        const fresh = await historyStore.listVersions(tab)
        callbacks.setVersionList(() => fresh)
      }
    }
    return !!entry
  }

  /** 仅刷新 tab 关联文件的合并 hash 基线，不记录版本。
   *  用于 prototype 状态同步落盘（非用户编辑）：persist 写了 a2ui-data 但不该产生 user 版本，
   *  此处把 lastFileHash 推进到写后值，避免随后 onFileRefresh 把这次写入误记为 agent 编辑。 */
  async function syncFileHash(tab: ResultTab): Promise<void> {
    if (!isEligible(tab)) return
    const hash = await getTabFileSetHash(tab)
    if (hash) {
      lastFileHash.set(tab.filePath!, hash)
    }
  }

  /** 标记 tab 开始写文件（避免 agent 路径 B 误判） */
  function beginWrite(tabId: string): void {
    writingTabs.add(tabId)
  }

  /** 标记 tab 写文件结束 */
  function endWrite(tabId: string): void {
    writingTabs.delete(tabId)
  }

  async function onTabOpen(tab: ResultTab, existingBefore: ResultTab | undefined): Promise<void> {
    if (!isEligible(tab)) return
    const t: ResultTab =
      tab.observedUrls?.length ? tab
      : existingBefore?.observedUrls?.length ? { ...tab, observedUrls: existingBefore.observedUrls }
      : tab
    const contentChanged = existingBefore && existingBefore.content !== tab.content
    if (!existingBefore) {
      await trigger(t, { type: "open", isNew: true }, "init")
    } else if (contentChanged) {
      // 内容变了但该文件无任何历史（首次 init 失败的残留场景）：建 init 作为首次快照，
      const existing = await historyStore.listVersions(tab)
      if (existing.length === 0) {
        await trigger(t, { type: "open", isNew: false }, "init")
      } else {
        await trigger(t, { type: "agent-update" }, "agent")
      }
    } else {
      // 已有 tab 重开（内容未变）：无历史时补建 init；有历史时 trigger 内部查重跳过
      await trigger(t, { type: "open", isNew: false }, "init")
    }
    const hash = await getTabFileSetHash(t)
    if (hash) {
      lastFileHash.set(t.filePath!, hash)
    }
  }

  // onFileRefresh 串行化：一次模型编辑会并发触发多路事件，若并发执行，
  // 各调用可能读到写入中间态的 hash（或基线读写交错），导致一次编辑记多条版本。
  // 在途时只置 pending 标记，当前轮跑完后补跑一轮（合并突发事件）。
  let refreshInFlight = false
  let refreshQueued = false
  let refreshQueuedTurnEnd = false

  // 'turn' 模式的静默期结算：轮内变化后若 SETTLE_DELAY_MS 内无新事件，
  // 自动补一次 turnEnd 记录。不依赖 turnEnd 事件时序——session.idle 可能赶在
  // 文件写入完成前到达（此时 hash==基线被跳过），之后的 file.edited 已无 turnEnd，
  // 改动会被永久搁置（表现为"停在原始版本/没有模型编辑记录"）。
  // 用户操作进行中（isUserActionPending）只顺延不结算，避免模型轮内多次写文件
  // （先替换元素再编译等）被记成多条中间态版本；操作结束时 forceRecord 强制记最终态。
  // SETTLE_MAX_DEFER_MS 是 reply-done/idle 事件丢失的兜底上限，超时仍强制结算。
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let settleArmedAt: number | undefined
  const SETTLE_DELAY_MS = 1500
  const turnStartContent = new Map<string, string>()
  const SETTLE_MAX_DEFER_MS = 300_000

  function scheduleSettle(tabs: ResultTab[]): void {
    if (settleTimer) clearTimeout(settleTimer)
    settleArmedAt = Date.now()
    settleTimer = setTimeout(() => {
      settleTimer = undefined
      // 用户操作仍在进行：模型可能在两个工具调用间停顿（思考/编译），此时结算会把中间态记成版本。
      // 顺延等待操作结束（reply-done/idle 会调 forceSettle 强制结算）；
      // 超过上限（事件丢失的兜底）仍强制结算
      if (callbacks.isUserActionPending?.() && settleArmedAt !== undefined && Date.now() - settleArmedAt < SETTLE_MAX_DEFER_MS) {
        settleTimer = setTimeout(() => {
          settleTimer = undefined
          settleArmedAt = undefined
          void onFileRefresh(tabs, { turnEnd: true, forceRecord: true })
        }, SETTLE_DELAY_MS)
        return
      }
      settleArmedAt = undefined
      void onFileRefresh(tabs, { turnEnd: true, forceRecord: true })
    }, SETTLE_DELAY_MS)
  }

  /** 用户操作结束（reply-done/idle）时调用：强制结算 pending 的 settle */
  function forceSettle(tabs: ResultTab[]): void {
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = undefined
    }
    settleArmedAt = undefined
    void onFileRefresh(tabs, { turnEnd: true, forceRecord: true })
  }

  async function onFileRefresh(tabs: ResultTab[], opts?: { turnEnd?: boolean; forceRecord?: boolean }): Promise<void> {
    if (refreshInFlight) {
      refreshQueued = true
      if (opts?.turnEnd) refreshQueuedTurnEnd = true
      return
    }
    refreshInFlight = true
    try {
      do {
        const turnEnd = !!opts?.turnEnd || refreshQueuedTurnEnd
        const forceRecord = !!opts?.forceRecord
        refreshQueued = false
        refreshQueuedTurnEnd = false
        for (const tab of tabs) {
          if (!isEligible(tab)) continue
          if (writingTabs.has(tab.id)) continue
          const hash = await getTabFileSetHash(tab)
          if (!hash) continue
          const prevHash = lastFileHash.get(tab.filePath!)
          if (prevHash === undefined) {
            // 首次见到：只建基线，不记录
            lastFileHash.set(tab.filePath!, hash)
            continue
          }
          if (prevHash === hash) continue
          /** 'turn' 模式在用户操作进行中（isUserActionPending）只 coalesce 不记录，
           *  避免模型轮内多次写文件（先替换元素再编译等）产生多条中间态版本。
           *  forceRecord=true（操作结束的 forceSettle 调用）绕过 coalesce 记最终态 */
          const coalesce = getSubtypeConfig(tab.subtype).history?.agentTurnRecord === "turn" && !forceRecord
          const api = getDesktopApi()
          if (coalesce) {
            // agent 轮内：只同步内存内容 + 刷新预览，不推进基线、不记录。
            // 安排静默期结算：1.5s 内无新事件（或到达 turnEnd）时记一条，
            // 避免依赖 turnEnd 事件时序导致改动被永久搁置。
            scheduleSettle(tabs)
            const buf = await api?.readFileBuffer?.(tab.filePath!)
            if (!buf) continue
            const fileContent = new TextDecoder().decode(buf)
            if (fileContent && fileContent !== tab.content) {
              if (!turnStartContent.has(tab.id)) turnStartContent.set(tab.id, tab.content)
              callbacks.updateTabContent(tab.id, fileContent)
              callbacks.setFilesRefreshKey((k) => k + 1)
            }
            continue
          }
          // 记录路径（forceRecord 或 'each' 模式）：推进基线 + 记录
          if (settleTimer) {
            clearTimeout(settleTimer)
            settleTimer = undefined
          }
          settleArmedAt = undefined
          lastFileHash.set(tab.filePath!, hash)
          const buf = await api?.readFileBuffer?.(tab.filePath!)
          if (!buf) continue
          const fileContent = new TextDecoder().decode(buf)
          if (!fileContent) continue
          const before = turnStartContent.get(tab.id) ?? tab.content
          turnStartContent.delete(tab.id)
          const mainHtmlChanged = before !== fileContent
          if (mainHtmlChanged) {
            // store 同步轮前快照（轮内已同步则幂等）
            callbacks.updateTabContent(tab.id, fileContent)
          }
          const entry = await trigger(tab, { type: "agent-file-edit" }, "agent")
          // 模型轮记录成功 → 版本还原型 EditOp（整轮可撤，含外部 css/js——css-only 轮同样生效）
          if (entry && isCanvasEditingTab(tab)) callbacks.onAgentTurnVersion?.(tab.id, entry.id)
          callbacks.setFilesRefreshKey((k) => k + 1)
        }
      } while (refreshQueued)
    } finally {
      refreshInFlight = false
    }
  }

  async function loadVersions(tab: ResultTab): Promise<void> {
    if (!isEligible(tab)) return
    const seq = ++listGeneration
    const list = await historyStore.listVersions(tab)
    if (seq !== listGeneration) return
    callbacks.setVersionList(() => list)

    const persistedId = getPersistedCurrentId(tab.filePath!)
    const persistedEntry = persistedId ? list.find((e) => e.id === persistedId) : undefined
    let currentId = persistedEntry?.id ?? list[0]?.id ?? null
    if (seq !== listGeneration) return
    callbacks.setCurrentVersionId(() => currentId)
    const hash = await getTabFileSetHash(tab)
    if (hash) {
      lastFileHash.set(tab.filePath!, hash)
    }
    if (currentId) {
      setPersistedCurrentId(tab.filePath!, currentId)
    }
  }

  /** 命名最新版本（docs/07 二.3：无新修改时给当前版本命名；命名版本永久保留 prune 豁免） */
  async function nameLatestVersion(tab: ResultTab, name: string): Promise<boolean> {
    if (!isEligible(tab)) return false
    const list = await historyStore.listVersions(tab)
    const latest = list[0]
    if (!latest) return false
    try {
      const api = getDesktopApi()
      const manifestPath = [latest.folderPath, "__manifest.json"].join("/")
      let manifest: Record<string, unknown> = {}
      try {
        const buf = await api?.readFileBuffer?.(manifestPath)
        if (buf) manifest = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>
      } catch { /* 无旧 manifest 时新建 */ }
      const next = { ...manifest, name, named: true }
      const encoded = new TextEncoder().encode(JSON.stringify(next, null, 2))
      await api?.writeFileBuffer?.(manifestPath, encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer)
    } catch (err) {
      console.warn("[history] nameLatestVersion failed", err)
      return false
    }
    // 重拉列表让面板立刻显示 ★ 与命名
    listGeneration++
    if (callbacks.isActiveTab(tab.id)) {
      const fresh = await historyStore.listVersions(tab)
      callbacks.setVersionList(() => fresh)
    }
    return true
  }

  /** 当前磁盘内容是否与版本内容一致：按版本文件夹内实际存在的文件逐个比对 hash。
   *  版本未包含的文件（记录后才新增的）不参与——switchVersion 本就不会删除它们，
   *  交集匹配才能在「切到旧版本后文件集有漂移」时仍正确识别当前所在版本 */
  async function currentMatchesVersion(tab: ResultTab, files: string[], versionId: string): Promise<boolean> {
    const versionFiles = await historyStore.getVersionFiles(versionId, tab, files)
    if (versionFiles.length === 0) return false
    for (const vf of versionFiles) {
      const hCur = await getFileHash(vf.originalPath)
      const hVer = await getFileHash(vf.filePath)
      if (!hCur || !hVer || hCur !== hVer) return false
    }
    return true
  }

  async function refreshVersions(tab: ResultTab): Promise<void> {
    if (!isEligible(tab)) return
    const seq = ++listGeneration
    const list = await historyStore.listVersions(tab)
    if (seq !== listGeneration) return
    callbacks.setVersionList(() => list)
  }

  let pendingAgentSummary = ""
  function setAgentTurnSummary(text: string) {
    pendingAgentSummary = (text || "").trim()
  }

  return {
    trigger,
    setAgentTurnSummary,
    switchVersion,
    restoreFilesBefore,
    recordInitIfNeeded,
    recordAgentIfNeeded,
    relatedFiles,
    replaceContent,
    onUserEdit,
    recordUserVersion,
    nameLatestVersion,
    syncFileHash,
    onTabOpen,
    onFileRefresh,
    forceSettle,
    loadVersions,
    refreshVersions,
    listVersions: historyStore.listVersions,
    removeVersionsAfter: historyStore.removeVersionsAfter,
    beginWrite,
    endWrite,
  }
}
