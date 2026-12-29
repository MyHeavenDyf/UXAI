// SPEC-DES-013 §3.3:发起一次 DMG 评审 —— 拍快照 → 建 octo_critic 子会话 → 执行 /DMG预审(不等待)。
// 编排与界面解耦(依赖注入),便于单测在途保护、切换对话、发起失败等分支;接线在 make/index.tsx。

import { getCommandRequest, getModelRequest } from "@/context/model-variant"

import {
  CRITIC_AGENT,
  CRITIC_SKILL,
  criticArtifactFolderPrefix,
  criticCommandArguments,
  criticErrorText,
  criticSessionTitle,
  type CriticReviewMeta,
  type CriticSnapshot,
} from "./critic-review"

export type CriticModelKey = {
  providerID: string
  modelID: string
  variant?: string
  candidates?: string[]
  autoCandidates?: string[]
}

export type CriticCommandInput = {
  sessionID: string
  command: string
  arguments: string
  agent: string
  model: string
  variant?: string
  candidates?: string[]
  autoCandidates?: string[]
  parts: Array<{ type: "text"; text: string; synthetic: true; metadata?: Record<string, unknown> }>
}

export type CriticLaunchDeps = {
  /** 当前打开的主对话(每一步之后都重新读,判断用户是否已切走) */
  currentSessionID: () => string | undefined
  modelKey: () => CriticModelKey | undefined
  /** 本对话已有评审进行中(不含本次发起) */
  isBusy: () => boolean
  /** 这个页面还有修改没处理完(正在修改、等用户决定是否采用)时,返回给用户看的原因(SPEC-DES-014 §10.5) */
  blockedBy: (filePath: string) => string | undefined
  /** 在途标志:true 期间评审按钮 / 「重新评审」不可点 */
  setLaunching: (value: boolean) => void
  snapshot: (filePath: string) => Promise<CriticSnapshot>
  createSession: (input: { parentID: string; agent: string; title: string }) => Promise<string>
  /** 记下发起参数(会话里可能一条消息都没有,卡片与「重新评审」靠它) */
  remember: (criticID: string, meta: CriticReviewMeta) => void
  /** 加进当前对话的评审集合(卡片出现) */
  track: (criticID: string) => void
  setStarting: (criticID: string, starting: boolean) => void
  syncSession: (criticID: string) => Promise<void>
  /** 执行命令;resolve 为接口返回的 error(无错为 undefined)。请求在评审这一轮结束时才返回 */
  runCommand: (input: CriticCommandInput) => Promise<unknown>
  /** 命令请求失败时:记录原因(卡片显示) */
  setStartError: (criticID: string, message: string) => void
  /** critic 会话里已有 assistant 回复(评审已开始;此后的请求失败只是连接问题,不再提示发起失败) */
  hasStarted: (criticID: string) => boolean
  errorMessage: (err: unknown, fallback: string) => string
  notify: (toast: { title: string; description?: string; variant?: "error" }) => void
  log: (event: string, data: Record<string, unknown>) => void
  warn: (event: string, data: Record<string, unknown>) => void
  /** 命令请求结束(评审这一轮结束或请求失败) */
  onSettled?: (criticID: string) => void
}

export type CriticLaunchResult =
  | { kind: "started"; criticID: string; tracked: boolean }
  | { kind: "skipped"; reason: "launching" | "busy" | "not-ready" | "switched" }
  | { kind: "failed"; stage: "snapshot" | "create" }

export function createCriticLauncher(deps: CriticLaunchDeps) {
  let launching = false

  async function launch(filePath: string): Promise<CriticLaunchResult> {
    // 同步在途保护:拍快照 + 建会话期间(可能数百毫秒到数秒)会话还不在集合里、不算 busy,
    // 双击「重新评审」/ 再次点菜单会发起两次,同一秒内还会共用一个快照与输出目录
    if (launching) {
      deps.log("launch-skipped", { filePath, reason: "launching" })
      return { kind: "skipped", reason: "launching" }
    }
    if (deps.isBusy()) {
      deps.notify({ title: "当前对话已有评审在进行" })
      return { kind: "skipped", reason: "busy" }
    }
    const blocked = deps.blockedBy(filePath)
    if (blocked) {
      deps.notify({ title: blocked })
      return { kind: "skipped", reason: "busy" }
    }
    const sid = deps.currentSessionID()
    const modelKey = deps.modelKey()
    if (!sid || !modelKey) {
      deps.notify({ title: "评审发起失败", description: "会话未就绪，请稍后重试", variant: "error" })
      return { kind: "skipped", reason: "not-ready" }
    }

    launching = true
    deps.setLaunching(true)
    try {
      // 1. 快照:评审与主对话并行,原页面可能正被修改,评审对象固定为点击时刻的副本
      let snapshot: CriticSnapshot
      try {
        snapshot = await deps.snapshot(filePath)
      } catch (err) {
        deps.warn("snapshot-failed", { filePath, err: String(err) })
        deps.notify({ title: "评审发起失败", description: "无法创建页面快照，请确认页面文件存在", variant: "error" })
        return { kind: "failed", stage: "snapshot" }
      }
      deps.log("snapshot", {
        filePath,
        snapshot: snapshot.snapshotFile,
        output: snapshot.outputDir,
      })
      if (deps.currentSessionID() !== sid) {
        deps.log("launch-skipped", { filePath, reason: "switched", sessionID: sid })
        return { kind: "skipped", reason: "switched" }
      }

      // 2. 建子会话(parentID = 主对话)
      let criticID: string
      try {
        criticID = await deps.createSession({ parentID: sid, agent: CRITIC_AGENT, title: criticSessionTitle(filePath) })
      } catch (err) {
        deps.warn("create-failed", { sessionID: sid, err: String(err) })
        deps.notify({ title: "评审发起失败", description: criticErrorText(deps.errorMessage(err, "请稍后重试")), variant: "error" })
        return { kind: "failed", stage: "create" }
      }
      const meta: CriticReviewMeta = { source: filePath, snapshot: snapshot.snapshotFile, skill: CRITIC_SKILL }
      deps.remember(criticID, meta)

      // 建会话期间用户切到了别的对话:命令照发(评审属于原对话,切回时由恢复逻辑找回),
      // 但不加进当前集合,否则卡片挂到别的对话、那边的按钮也被锁住
      const tracked = deps.currentSessionID() === sid
      if (tracked) {
        deps.setStarting(criticID, true)
        deps.track(criticID)
        await deps.syncSession(criticID).catch(() => {})
      } else {
        deps.log("detached", { sessionID: sid, criticID, current: deps.currentSessionID() })
      }

      // 3. 执行 /DMG预审(文件夹名别名):SKILL.md 由服务端注入 critic 会话,不经模型判断。
      //    [Artifact Folder] 指向本次评审的报告目录,报告每次一份;快检输出写进评审输出目录。
      const parts: CriticCommandInput["parts"] = [
        { type: "text", text: criticArtifactFolderPrefix(snapshot.reportDir), synthetic: true },
        { type: "text", text: " ", synthetic: true, metadata: { criticReview: meta } },
      ]
      deps.log("start", {
        sessionID: sid,
        criticID,
        filePath,
        snapshot: snapshot.snapshotFile,
        report: snapshot.reportDir,
      })
      const fail = (err: unknown) => {
        // 卡片显示报错原文;提示只放得下前半句
        const message = deps.errorMessage(err, "评审未能开始")
        deps.warn("command-failed", { criticID, message })
        deps.setStartError(criticID, message)
        if (!deps.hasStarted(criticID)) {
          deps.notify({ title: "评审未能开始", description: criticErrorText(message), variant: "error" })
        }
      }
      // 命令请求在这一轮结束时才返回,不等待:评审与主对话并行
      const commandRequest = getCommandRequest(getModelRequest(modelKey))
      void deps
        .runCommand({
          sessionID: criticID,
          command: CRITIC_SKILL,
          arguments: criticCommandArguments(snapshot),
          agent: CRITIC_AGENT,
          model: commandRequest.model ?? `${modelKey.providerID}/${modelKey.modelID}`,
          variant: commandRequest.variant,
          ...(commandRequest.candidates !== undefined ? { candidates: commandRequest.candidates } : {}),
          ...(commandRequest.autoCandidates !== undefined ? { autoCandidates: commandRequest.autoCandidates } : {}),
          parts,
        })
        .then((error) => {
          if (error) fail(error)
        })
        .catch(fail)
        .finally(() => {
          deps.setStarting(criticID, false)
          deps.onSettled?.(criticID)
        })
      return { kind: "started", criticID, tracked }
    } finally {
      launching = false
      deps.setLaunching(false)
    }
  }

  return { launch, launching: () => launching }
}
