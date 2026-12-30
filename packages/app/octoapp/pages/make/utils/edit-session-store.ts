// EditOp 操作步骤栈 + 自动保存调度（od-docs/update-plan/升级实施文档.md §M0.2 / §M10.1）
//
// docs/07 的三个概念：
//  1. 操作步骤（undo/redo 用，记录每一步操作，只在本次编辑会话内有效，不算版本）→ 本文件
//  2. 文件保存（所有改动实时写入文件）→ persistTabChanges（make/index.tsx 现有链路，不经本文件）
//  3. 版本（可回到的快照）→ historyController.recordUserVersion（由 flushToVersion 触发）
//
// 版本生成时机（docs/07 二.2）：
//  - 停止编辑 2 分钟（IDLE_MS）/ 连续编辑满 15 分钟（CAP_MS）→ flushToVersion('auto')
//  - 手动保存 Cmd+S → flushToVersion('manual')（可命名）
//  - 关键节点前（发给模型/分享/归档/下载/切文件）→ flushToVersion('pre')
//
// 注意：本模块只持有栈与计时器，不直接写文件（persist 回调注入）也不直接写版本
// （controller 回调注入）——装配点在 make/index.tsx。

export type EditOp = {
  id: string
  tabId: string
  /** 撤销 toast 与版本 items 用的摘要，如「排行项 · 填充 → 品牌蓝」 */
  label: string
  /** 修改前完整 HTML（wrapHtmlContent 后的形态；手动编辑用） */
  before: string
  /** 修改后完整 HTML */
  after: string
  /** 模型轮（版本还原型 EditOp）：本轮记录的版本 id */
  modelVersionId?: string
  at: number
}

/** 停止编辑 2 分钟自动出版本（docs/07 正式值；demo 用 30s 仅为演示） */
const IDLE_MS = 2 * 60 * 1000
/** 连续编辑 15 分钟强制出版本 */
const CAP_MS = 15 * 60 * 1000
/** 撤销栈上限（每 tab） */
const MAX_OPS = 50

export type FlushReason = "auto-idle" | "auto-cap" | "pre" | "manual" | "switch"

export type RecordUserVersionArgs = {
  src: "auto" | "pre" | "manual"
  label: string
  items: string[]
  name?: string
}

export type EditSessionCallbacks = {
  /** 写回内容并刷新 iframe（undo/redo 用；不得再触发 recordOp——防循环） */
  persist: (tabId: string, content: string) => Promise<void>
  /** 产生一个版本；返回是否实际创建（同 hash 去重时为 false） */
  recordVersion: (tabId: string, meta: RecordUserVersionArgs) => Promise<boolean>
  /** 按 tabId 取当前内容（undo 需要 before/after 之外的最新态时用） */
  getContent?: (tabId: string) => string | undefined
  /** 模型轮 EditOp 的整轮还原（12/30 方案 A）：undo → 本轮版本的前一版（轮前状态）；
   *  redo → 本轮版本自身。由 make/index 走 historyController.switchVersion（版本系统已有全文件集快照） */
  restoreModelVersion?: (tabId: string, versionId: string, dir: "undo" | "redo") => Promise<void>
}

function genId(): string {
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export type TabEditState = {
  undoStack: EditOp[]
  redoStack: EditOp[]
  /** 未存为版本的手动修改步数（保存状态指示用） */
  dirty: number
  /** 最近 op 摘要（版本 items 用） */
  recentLabels: string[]
  idleTimer?: ReturnType<typeof setTimeout>
  capTimer?: ReturnType<typeof setTimeout>
}

export function createEditSession(callbacks: EditSessionCallbacks) {
  const tabs = new Map<string, TabEditState>()

  const stateOf = (tabId: string): TabEditState => {
    let s = tabs.get(tabId)
    if (!s) {
      s = { undoStack: [], redoStack: [], dirty: 0, recentLabels: [] }
      tabs.set(tabId, s)
    }
    return s
  }

  const clearTimers = (s: TabEditState) => {
    if (s.idleTimer) clearTimeout(s.idleTimer)
    s.idleTimer = undefined
    if (s.capTimer) clearTimeout(s.capTimer)
    s.capTimer = undefined
  }

  // ── 版本 flush ────────────────────────────────────────────────────
  // dirty>0 时把累计的手动修改存成一个版本；dirty=0 时 manual 场景用于给当前版本命名。
  async function flushToVersion(tabId: string, reason: FlushReason, opts?: { name?: string }): Promise<boolean> {
    const s = stateOf(tabId)
    clearTimers(s)
    if (s.dirty === 0) return false
    const src: RecordUserVersionArgs["src"] = reason === "manual" ? "manual" : reason === "pre" || reason === "switch" ? "pre" : "auto"
    const label =
      reason === "manual"
        ? opts?.name ?? `手动修改 ${s.dirty} 处`
        : reason === "pre"
          ? `手动修改 ${s.dirty} 处`
          : reason === "auto-cap"
            ? "自动保存 · 连续编辑"
            : reason === "switch"
              ? `手动修改 ${s.dirty} 处`
              : "自动保存 · 停止编辑"
    const created = await callbacks.recordVersion(tabId, {
      src,
      label,
      items: s.recentLabels.slice(-10),
      name: opts?.name,
    })
    s.dirty = 0
    s.recentLabels = []
    // 连续编辑的 cap 计时重新起算（idle 由下一次 recordOp 重置）
    armCapTimer(tabId)
    return created
  }

  function armCapTimer(tabId: string) {
    const s = stateOf(tabId)
    if (s.capTimer) clearTimeout(s.capTimer)
    s.capTimer = setTimeout(() => {
      void flushToVersion(tabId, "auto-cap").catch((err) => console.warn("[edit-session] auto-cap flush failed", err))
    }, CAP_MS)
  }

  // ── 操作步骤 ──────────────────────────────────────────────────────
  function recordOp(tabId: string, op: Pick<EditOp, "label" | "before" | "after">): EditOp {
    const s = stateOf(tabId)
    const full: EditOp = { id: genId(), tabId, ...op, at: Date.now() }
    s.undoStack.push(full)
    if (s.undoStack.length > MAX_OPS) s.undoStack.shift()
    s.redoStack.length = 0
    s.dirty += 1
    s.recentLabels.push(op.label)
    if (s.recentLabels.length > 20) s.recentLabels.shift()
    // 停止编辑计时：每次操作重置
    if (s.idleTimer) clearTimeout(s.idleTimer)
    s.idleTimer = setTimeout(() => {
      void flushToVersion(tabId, "auto-idle").catch((err) => console.warn("[edit-session] auto-idle flush failed", err))
    }, IDLE_MS)
    if (!s.capTimer) armCapTimer(tabId)
    return full
  }

  async function undo(tabId: string): Promise<EditOp | null> {
    const s = stateOf(tabId)
    const op = s.undoStack.pop()
    if (!op) return null
    s.redoStack.push(op)
    // 撤销后仍有未保存修改 → 重置 idle 计时；dirty 同步减一
    s.dirty = Math.max(0, s.dirty - 1)
    if (s.dirty === 0) {
      clearTimers(s)
    } else if (s.idleTimer) {
      clearTimeout(s.idleTimer)
      s.idleTimer = setTimeout(() => {
        void flushToVersion(tabId, "auto-idle").catch((err) => console.warn("[edit-session] auto-idle flush failed", err))
      }, IDLE_MS)
    }
    // 模型轮：整轮还原（版本系统的全文件集——含外部 css/js）；手动编辑：主 HTML 快照回写
    if (op.modelVersionId) {
      if (!callbacks.restoreModelVersion) throw new Error("模型轮还原回调未接线")
      await callbacks.restoreModelVersion(tabId, op.modelVersionId, "undo")
    } else {
      await callbacks.persist(tabId, op.before)
    }
    return op
  }

  async function redo(tabId: string): Promise<EditOp | null> {
    const s = stateOf(tabId)
    const op = s.redoStack.pop()
    if (!op) return null
    s.undoStack.push(op)
    if (s.undoStack.length > MAX_OPS) s.undoStack.shift()
    if (!op.modelVersionId) {
      s.dirty += 1
      s.recentLabels.push(op.label)
      if (s.recentLabels.length > 20) s.recentLabels.shift()
    }
    if (op.modelVersionId) {
      await callbacks.restoreModelVersion?.(tabId, op.modelVersionId, "redo")
    } else {
      await callbacks.persist(tabId, op.after)
    }
    return op
  }

  /** 模型一轮 = 一个 EditOp（Cmd+Z 一次撤回整轮，docs/07 四.2）。12/30 方案 A：版本还原型——
   *  存本轮记录的版本 id，undo/redo 经 restoreModelVersion 整轮还原（外部 css/js 一并回退）；
   *  此前的主 HTML before/after 形态撤不动 css-only 轮（改动全在外部文件时撤销毫无视觉效果） */
  function markModelTurn(tabId: string, versionId: string, label: string): EditOp {
    const s = stateOf(tabId)
    const full: EditOp = { id: genId(), tabId, label, before: "", after: "", modelVersionId: versionId, at: Date.now() }
    s.undoStack.push(full)
    if (s.undoStack.length > MAX_OPS) s.undoStack.shift()
    s.redoStack.length = 0
    // 模型轮不改变 dirty（版本由 agent 路径记录，不占手动保存的计数）
    return full
  }

  // ── 查询 ─────────────────────────────────────────────────────────
  const dirtyCount = (tabId: string) => stateOf(tabId).dirty
  const canUndo = (tabId: string) => stateOf(tabId).undoStack.length > 0
  const canRedo = (tabId: string) => stateOf(tabId).redoStack.length > 0
  const recentLabels = (tabId: string) => stateOf(tabId).recentLabels.slice()

  /** tab 关闭/session 切换时清理栈与计时器；flushFirst=true 先保存未出版本的修改 */
  async function disposeTab(tabId: string, opts?: { flushFirst?: boolean }): Promise<void> {
    const s = tabs.get(tabId)
    if (!s) return
    if (opts?.flushFirst && s.dirty > 0) await flushToVersion(tabId, "switch")
    clearTimers(s)
    tabs.delete(tabId)
  }

  return {
    recordOp,
    undo,
    redo,
    markModelTurn,
    flushToVersion,
    dirtyCount,
    canUndo,
    canRedo,
    recentLabels,
    disposeTab,
  }
}

export type EditSession = ReturnType<typeof createEditSession>
