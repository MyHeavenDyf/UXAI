// SPEC-DES-014 的流程编排:收到报告的修改请求 → 确认 → 拷贝修改稿 → 建 octo_critic_fix 子会话 → 发修改指令;
// 以及采用、放弃、重新修改。与界面解耦(依赖注入),便于单测;接线在 make/index.tsx。
//
// 写回原页面和删除修改稿是仅有的两处会丢用户内容的操作,规则:
//  - 写回前比对原页面,与修改前不同必须由用户确认;写回后读回核对,核对不上就保留修改稿;
//  - 修改稿只由用户的操作删除(采用 / 放弃 / 重新修改 / 从报告重新发起),不根据状态自动删;
//    只删文件名是修改稿、且归本会话(owner)的文件。

import { getModelRequest } from "@/context/model-variant"
import { sessionErrorMessage } from "@/utils/session-delete"
import type { CriticModelKey } from "./critic-launch"
import { criticErrorText, fileNameOf } from "./critic-review"
import {
  CRITIC_FIX_AGENT,
  FIX_LOCK_MESSAGE,
  FIX_MESSAGE,
  criticFixSessionTitle,
  fixDraftPath,
  fixIntro,
  fixLockOfReport,
  fixPermission,
  isFixDraftPath,
  normalizePath,
  parseFixRequest,
  type CriticFixAck,
  type CriticFixDecision,
  type CriticFixItem,
  type CriticFixLock,
  type CriticFixMeta,
  type CriticFixRecord,
  type CriticFixState,
  type CriticFixSupport,
} from "./critic-fix"

export type CriticFixPromptInput = {
  sessionID: string
  agent: string
  parts: Array<{ type: "text"; text: string; metadata?: Record<string, unknown> }>
} & ReturnType<typeof getModelRequest>

export type CriticFixEntry = { id: string; meta: CriticFixMeta; state: CriticFixState }

export type CriticFixDeps = {
  currentSessionID: () => string | undefined
  modelKey: () => CriticModelKey | undefined
  /** 能不能修改这份报告对应的页面 */
  support: (reportPath: string) => Promise<CriticFixSupport>
  /** 本对话里的修改(不含正在确认 / 发起的) */
  entries: () => CriticFixEntry[]
  /** 本对话的修改记录还没查回来:entries 不完整,不能判断有没有进行中的修改 */
  restoring: () => boolean
  /** 向服务端查询正在运行的会话;查不到时抛出 */
  runningSessions: () => Promise<ReadonlySet<string>>
  /** 弹出确认面板,返回带上用户选择的条目;用任何方式离开都要返回 undefined */
  confirmFix: (input: {
    fileName: string
    items: CriticFixItem[]
    sourceChanged: boolean
  }) => Promise<CriticFixItem[] | undefined>
  confirmAdopt: (kind: "changed" | "missing", fileName: string) => Promise<boolean>
  /** 主对话正在回复 */
  mainBusy: () => boolean
  /** 内容哈希;文件不存在返回 null,其他读取错误抛出 */
  hashFile: (filePath: string) => Promise<string | null>
  copyFile: (from: string, to: string) => Promise<void>
  deleteFile: (filePath: string) => Promise<void>
  /** 把修改稿写回原页面,并记修改前、修改后的历史版本、刷新已打开的 tab */
  writeBack: (source: string, draft: string) => Promise<void>
  closeTab: (filePath: string) => void
  createSession: (input: {
    parentID: string
    agent: string
    title: string
    permission: ReturnType<typeof fixPermission>
  }) => Promise<string>
  record: (id: string) => CriticFixRecord | undefined
  save: (id: string, record: CriticFixRecord) => void
  /** 取回这次修改的指令全文 */
  instructionsOf: (id: string) => string | undefined
  track: (id: string) => void
  setStarting: (id: string, starting: boolean) => void
  syncSession: (id: string) => Promise<void>
  /** 发消息;resolve 为接口返回的 error(无错为 undefined)。请求在这一轮结束时才返回 */
  runPrompt: (input: CriticFixPromptInput) => Promise<unknown>
  /** 记录发起失败的报错原文,刷新后卡片仍能显示 */
  setStartError: (id: string, message: string) => void
  hasStarted: (id: string) => boolean
  /** 用户选定了采用或放弃(已生效;取消、失败的不算),用于埋点 */
  onDecided: (decision: CriticFixDecision, meta: CriticFixMeta) => void
  /** 修改稿或原页面变了:重读文件、更新卡片 */
  refresh: (id: string) => void
  errorMessage: (err: unknown, fallback: string) => string
  notify: (toast: { title: string; description?: string; variant?: "error" }) => void
  log: (event: string, data: Record<string, unknown>) => void
  warn: (event: string, data: Record<string, unknown>) => void
  now?: () => Date
}

const DECIDE_FAILED = "文件读写失败，可能正被其他程序占用，请稍后重试"

/** 采用 / 放弃失败的提示。代码里主动抛出的中文原因照常显示,系统报错(EBUSY、ENOSPC 等)换成固定说明:
 *  sessionErrorMessage 只认得一部分路径写法(如 D:/a.html 认不出),所以另外按错误码判断。原文在 decide-failed 日志里 */
function decideErrorText(err: unknown) {
  return /\bE[A-Z]{3,}\b/.test(String(err)) ? DECIDE_FAILED : sessionErrorMessage(err, DECIDE_FAILED)
}

export function createCriticFixer(deps: CriticFixDeps) {
  /** 正在确认或发起修改的原页面:会话还没建好,不在 entries 里 */
  const claimed = new Map<string, "confirming" | "launching">()
  /** 正在采用 / 放弃的修改,防止连点 */
  const deciding = new Set<string>()

  /** 现在不能用这份报告修改这个页面的原因。报告上的勾选平时已按阶段收起,这里是兜底 */
  function blockedBy(source: string, report: string): { message: string; lock?: CriticFixLock } | undefined {
    const key = normalizePath(source)
    const claim = claimed.get(key)
    if (claim) return { message: claim === "confirming" ? FIX_MESSAGE.confirming : FIX_MESSAGE.running }
    if (deps.restoring()) return { message: FIX_MESSAGE.loading }
    const entries = deps.entries()
    const lock = fixLockOfReport(report, source, entries)
    if (lock) return { message: FIX_LOCK_MESSAGE[lock], lock }
    const loading = entries.some((e) => e.state.kind === "loading" && normalizePath(e.meta.source) === key)
    return loading ? { message: FIX_MESSAGE.loading } : undefined
  }

  async function removeDraft(id: string, meta: CriticFixMeta) {
    if (meta.owner !== id || !isFixDraftPath(meta.draft)) throw new Error("不是本次修改的修改稿")
    deps.closeTab(meta.draft)
    await deps.deleteFile(meta.draft)
  }

  /**
   * 本对话里同一页面「未完成」「未改动」的修改,它们的修改稿在新的修改开始后清理。
   * 刚刷新页面时运行状态可能还没取回,进行中的修改会显示成「未完成」:以服务端为准,还在运行(或查不到)
   * 时不能开始新的修改,否则会删掉正在写的文件。
   */
  async function findStale(source: string): Promise<{ stale: CriticFixEntry[]; message?: string }> {
    const stale = deps
      .entries()
      .filter((e) => normalizePath(e.meta.source) === normalizePath(source))
      .filter((e) => e.state.kind === "failed" || e.state.kind === "unchanged")
    if (stale.length === 0) return { stale }
    try {
      const running = await deps.runningSessions()
      return stale.some((e) => running.has(e.id)) ? { stale: [], message: FIX_MESSAGE.running } : { stale }
    } catch (err) {
      deps.warn("status-failed", { source, err: String(err) })
      return { stale: [], message: FIX_MESSAGE.unknown }
    }
  }

  /** 失败只残留文件,不影响新的修改 */
  async function removeStaleDrafts(stale: CriticFixEntry[]) {
    for (const { id, meta } of stale) {
      try {
        await removeDraft(id, meta)
        deps.refresh(id)
      } catch (err) {
        deps.warn("stale-draft-failed", { id, draft: meta.draft, err: String(err) })
      }
    }
  }

  async function launch(input: {
    source: string
    report: string
    items: CriticFixItem[]
    instructions: string
    /** 要清理的旧修改。发起前就确定:建会话期间可能切走对话,entries 会变成别的对话的 */
    stale: CriticFixEntry[]
  }): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    const parentID = deps.currentSessionID()
    const modelKey = deps.modelKey()
    if (!parentID || !modelKey) return { ok: false, message: "会话未就绪，请稍后重试" }

    const draft = fixDraftPath(input.source, deps.now?.() ?? new Date())
    let sourceHash: string | null
    try {
      await deps.copyFile(input.source, draft)
      // 取修改稿的哈希,不取原页面的:两次读取之间原页面可能又被改
      sourceHash = await deps.hashFile(draft)
      if (!sourceHash) throw new Error("修改稿不存在")
    } catch (err) {
      deps.warn("draft-failed", { source: input.source, draft, err: String(err) })
      await deps.deleteFile(draft).catch(() => {})
      return { ok: false, message: "无法创建修改稿，请确认页面文件存在" }
    }

    let id: string
    try {
      id = await deps.createSession({
        parentID,
        agent: CRITIC_FIX_AGENT,
        title: criticFixSessionTitle(input.source),
        permission: fixPermission(draft),
      })
    } catch (err) {
      deps.warn("create-failed", { sessionID: parentID, err: String(err) })
      // 刚拷贝、还没有任何会话用到它
      await deps.deleteFile(draft).catch(() => {})
      return { ok: false, message: criticErrorText(deps.errorMessage(err, "修改未能开始，请稍后重试")) }
    }

    await removeStaleDrafts(input.stale)

    const { source, report, items, instructions } = input
    const meta: CriticFixMeta = { owner: id, source, draft, report, items, sourceHash }
    deps.save(id, { meta, instructions })
    // 期间切到了别的对话:修改照常进行,卡片不加到当前对话,切回时由恢复逻辑找回
    if (deps.currentSessionID() === parentID) {
      deps.setStarting(id, true)
      deps.track(id)
      await deps.syncSession(id).catch(() => {})
    } else {
      deps.log("detached", { sessionID: parentID, id })
    }
    deps.log("start", { sessionID: parentID, id, source, draft, items: items.map((i) => i.no) })

    const fail = (err: unknown) => {
      // 卡片显示报错原文;提示只放得下前半句
      const message = deps.errorMessage(err, "修改未能开始")
      deps.warn("prompt-failed", { id, message })
      deps.setStartError(id, message)
      if (deps.hasStarted(id)) return
      deps.notify({ title: "修改未能开始", description: criticErrorText(message), variant: "error" })
    }
    // 请求在这一轮结束时才返回,不等待:修改与主对话并行。不传 tools —— 会整个替换会话权限(prompt.ts)
    void deps
      .runPrompt({
        sessionID: id,
        agent: CRITIC_FIX_AGENT,
        ...getModelRequest(modelKey),
        parts: [
          { type: "text", text: fixIntro(draft, items) },
          { type: "text", text: instructions, metadata: { criticFix: meta } },
        ],
      })
      .then((error) => {
        if (error) fail(error)
      })
      .catch(fail)
      .finally(() => {
        // 消息已经建好:指令从消息里取,本地不再留一份
        if (deps.hasStarted(id)) {
          const decision = deps.record(id)?.decision
          deps.save(id, decision ? { meta, decision } : { meta })
        }
        deps.setStarting(id, false)
        deps.refresh(id)
      })
    return { ok: true, id }
  }

  /** 处理报告发来的 od:critic-fix */
  async function request(input: { report: string; data: unknown; reply: (ack: CriticFixAck) => void }) {
    const req = parseFixRequest(input.data)
    if (!req) {
      deps.warn("bad-request", { report: input.report })
      input.reply({ status: "rejected", reason: "failed", message: "修改请求不完整，请重新打开报告后再试" })
      return
    }
    const sid = deps.currentSessionID()
    /** 检查期间切走了对话:面板不能弹在别的对话里 */
    const switched = () => {
      if (deps.currentSessionID() === sid) return false
      input.reply({ status: "cancelled" })
      return true
    }
    const support = await deps.support(input.report)
    if (switched()) return
    if (!support.ok) {
      deps.log("rejected", { report: input.report, reason: support.reason })
      input.reply({ status: "rejected", reason: support.reason, message: support.message })
      return
    }
    const { source } = support
    const key = normalizePath(source)
    const blocked = blockedBy(source, input.report)
    if (blocked) {
      deps.log("rejected", { report: input.report, reason: "busy", ...blocked })
      input.reply({ status: "rejected", reason: "busy", ...blocked })
      return
    }

    claimed.set(key, "confirming")
    try {
      const { stale, message } = await findStale(source)
      if (switched()) return
      if (message) {
        deps.log("rejected", { report: input.report, reason: "busy", message })
        input.reply({ status: "rejected", reason: "busy", message })
        return
      }
      input.reply({ status: "received" })
      const before = support.snapshot ? await deps.hashFile(support.snapshot).catch(() => null) : null
      const current = await deps.hashFile(source).catch(() => null)
      if (switched()) return
      const items = await deps.confirmFix({
        fileName: fileNameOf(source),
        items: req.items,
        sourceChanged: before !== null && current !== null && before !== current,
      })
      if (switched()) return
      if (!items) {
        input.reply({ status: "cancelled" })
        return
      }
      claimed.set(key, "launching")
      const { instructions } = req
      const result = await launch({ source, report: input.report, items, instructions, stale })
      input.reply(result.ok ? { status: "started" } : { status: "rejected", reason: "failed", message: result.message })
    } catch (err) {
      deps.warn("request-failed", { report: input.report, err: String(err) })
      input.reply({ status: "rejected", reason: "failed", message: "修改未能开始，请稍后重试" })
    } finally {
      claimed.delete(key)
    }
  }

  /** 用同一批条目和指令,基于当前原页面重新改一份;另起一张卡片 */
  async function retry(id: string) {
    const entry = deps.entries().find((e) => e.id === id)
    const instructions = deps.instructionsOf(id)
    if (!entry || !instructions) {
      deps.notify({ title: "无法重新修改", description: "修改指令已丢失，请从评审报告重新发起", variant: "error" })
      return
    }
    const { source, report, items } = entry.meta
    const blocked = blockedBy(source, report)
    if (blocked) {
      deps.notify({ title: "无法重新修改", description: blocked.message })
      return
    }
    const key = normalizePath(source)
    claimed.set(key, "launching")
    try {
      const sid = deps.currentSessionID()
      const { stale, message } = await findStale(source)
      if (deps.currentSessionID() !== sid) return
      if (message) {
        deps.notify({ title: "无法重新修改", description: message })
        return
      }
      const result = await launch({ source, report, items, instructions, stale })
      if (!result.ok) deps.notify({ title: "无法重新修改", description: result.message, variant: "error" })
    } finally {
      claimed.delete(key)
    }
  }

  async function decide(
    id: string,
    run: (meta: CriticFixMeta) => Promise<CriticFixDecision | undefined>,
    title: string,
  ) {
    const entry = deps.entries().find((e) => e.id === id)
    if (!entry || entry.state.kind !== "pending" || deciding.has(id)) return
    deciding.add(id)
    try {
      const decision = await run(entry.meta)
      if (!decision) return
      // 先记选择再删修改稿:删除失败只残留一个隐藏文件,不会让已采用的修改又变回「待采用」
      deps.save(id, { meta: entry.meta, decision })
      deps.log(decision, { id, source: entry.meta.source, draft: entry.meta.draft })
      deps.onDecided(decision, entry.meta)
      await removeDraft(id, entry.meta).catch((err) =>
        deps.warn("draft-delete-failed", { id, draft: entry.meta.draft, err: String(err) }),
      )
    } catch (err) {
      deps.warn("decide-failed", { id, err: String(err) })
      deps.notify({ title, description: decideErrorText(err), variant: "error" })
    } finally {
      deciding.delete(id)
      deps.refresh(id)
    }
  }

  function adopt(id: string) {
    return decide(
      id,
      async (meta) => {
        if (deps.mainBusy()) return undefined
        const draftHash = await deps.hashFile(meta.draft)
        if (!draftHash) throw new Error("修改稿已不存在")
        // 用户确认期间原页面可能又变:确认过的内容与写回前读到的一致才写
        let accepted: string | null = meta.sourceHash
        for (;;) {
          const current = await deps.hashFile(meta.source)
          if (current === accepted) break
          const kind = current === null ? "missing" : "changed"
          if (!(await deps.confirmAdopt(kind, fileNameOf(meta.source)))) return undefined
          accepted = current
        }
        if (deps.mainBusy()) {
          deps.notify({ title: "当前对话正在回复，请完成后再采用" })
          return undefined
        }
        await deps.writeBack(meta.source, meta.draft)
        if ((await deps.hashFile(meta.source)) !== draftHash) throw new Error("写入的内容与修改稿不一致，修改稿已保留")
        return "adopted"
      },
      "采用失败",
    )
  }

  function discard(id: string) {
    return decide(id, async () => "discarded", "操作失败")
  }

  return { request, retry, adopt, discard }
}
