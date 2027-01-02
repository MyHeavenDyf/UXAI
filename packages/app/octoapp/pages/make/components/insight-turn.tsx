import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2/client"
import type { SessionStatus } from "@opencode-ai/sdk/v2"
import { useData, useI18n } from "@opencode-ai/ui/context"
import { isRecoveryContinuing, latestAssistantError, resolveErrorPresentation } from "@opencode-ai/ui/error-presentation"
import { Spinner } from "@opencode-ai/ui/spinner"
import { SessionRecoveryNotice } from "@opencode-ai/ui/session-recovery-notice"
import { SessionRetry } from "@opencode-ai/ui/session-retry"
import { Markdown } from "@opencode-ai/ui/markdown"
import { CommandStatusRow, MessageDivider, readCommandMetadata, unwrapMetaTool } from "@opencode-ai/ui/message-part"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { createEffect, createMemo, createResource, createRoot, createSignal, on, onCleanup, Show, For, Index, untrack, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { IconCardTable, IconCardMindmap, IconCardJson, IconCardFile, IconCardMarkdown, IconCardHtml, IconCardDeck, IconCardSvg, IconCardReact, IconCardDiagram, IconUndo, IconTrash, IconEdit, IconWarn, IconCopy, IconCheckmark, IconRedo } from "../icons"
import { sortMessagesByTime } from "../utils/message-order"
import { optionalRuntimeComposition } from "@/components/agent-task-center/agent-topology"
import branchIcon from "../icons/branch.svg"
import { createArtifactParser, isTruncatedHtml, repairTruncatedHtml } from "../utils/artifact-parser"
import { splitOnQuestionForms, type FormSegment, type QuestionForm } from "../utils/question-form"
import { collectRevertedFiles, buildRevertDraft, revertSkillsFromConfig, revertDocToClipboard, writeRichClipboard, type RevertDraftPart } from "../utils/restore-draft"
import { dedupeArtifactCards, matchStreamingArtifacts, parseAllArtifactsFromText, scanArtifactHeaders } from "../utils/artifact-cards"
import {
  collectAssistantTurnSegments,
  collectRecoveryReplyText,
  isContinueRecoveryTurn,
  isHiddenCompactionTurn,
  selectLogicalUserMessages,
} from "../utils/visible-message"
import {
  groupChildMessagesByTask,
  messagesInTaskWindow,
  taskCallIdOfParts,
  taskDisplayStatus,
  taskResultOf,
  type TaskDisplayStatus,
} from "../utils/task-call"
import { autoSaveArtifact, SAVEABLE_ARTIFACT_TYPES } from "../utils/artifact-auto-save"
import { QuickBriefFormView } from "./quick-brief-form"
import './quick-brief-form.css'
import './insight-turn-meta.css'
import './revert-panel.css'
import { createReportedSet } from "../utils/track-dedup"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { tracker } from "@/utils/tracker"
import { octoInfo, octoWarn } from "@/utils/octo-log"
import { parseUploadedFiles } from "../../insight/lib/upload"
import { ExpandableBubble } from "@/components/expandable-bubble"
import { useLanguage } from "@/context/language"
import { displayOnlyNoticeKey } from "@/utils/runtime-capability"
import type { PluginInstallIntent } from "@/utils/plugin-install-intent"
import { pluginMarketInstallCandidates as readPluginMarketInstallCandidates } from "@/utils/plugin-market-install"

import { PlanReviewHistoryCard, ToolCallGroupCard, type ToolCallInfo } from "./tool-call-card"
import { resolveToolStatus, type ToolStatusContext } from "../utils/tool-interruption"
import { FileOpsSummary } from "./file-ops-summary"
import { getFileIcon } from "../icons/file-type-icons"
import { kindFromMime, mimeFromFilename } from "./attachment-bar"
import { isElectronDesktop, pathToLocalUrl } from "../utils/artifact-file-api"
import { lookupDisplayName } from "./skill-config-types"
import { absoluteLinkPath, fastuiPreviewUrl, fastuiProjectOfFile, parseFastuiPreview } from "../utils/fastui-export"
import { fastuiDeliveryNotice, toolFilePath, usedDeliverySkill, type SourceBaseline, type TurnPart } from "../utils/fastui-delivery-notice"
import { getDesktopApi } from "../lib/electron-api"

function renderMentionText(text: string): JSX.Element {
  // 正则终止符用零宽空格 ​(不是普通 \s),这样 chip 名内的普通空格不会被截断。
  // getDocTextWithMentions 在 chip 前后各插入一个 ​ 作为边界标记。
  const parts = text.split(/(@[^​@]+)/g)

  return (
    <>
      {parts.map((part) => {
        if (part.startsWith("@") && part.length > 1) {
          return (
            <span style={{ "margin-left": "8px", "margin-right": "8px" }}>
              {part}
            </span>
          )
        }
        return part
      })}
    </>
  )
}

export function MakeErrorNotice(props: { title?: JSX.Element; children?: JSX.Element; class?: string }) {
  return (
    <div
      role="alert"
      class={`px-4 py-3 ${props.class ?? ""}`}
      style={{
        "border-radius": "8px",
        background: "rgba(254, 231, 232, 1)",
        color: "#191919",
        "font-size": "14px",
        "line-height": "22px",
      }}
    >
      <div class="flex items-start gap-2">
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none" class="mt-1 shrink-0" aria-hidden="true">
          <path d="M5.79 2.1a1.4 1.4 0 0 1 2.42 0l4.24 7.35a1.4 1.4 0 0 1-1.21 2.1H2.76a1.4 1.4 0 0 1-1.21-2.1L5.79 2.1Z" fill="#E02128" />
          <path d="M7 4.3v3.15M7 9.38v.17" stroke="white" stroke-width="1.05" stroke-linecap="round" />
        </svg>
        <div class="min-w-0 flex-1">
          <Show when={props.title}>
            <div class="font-medium">{props.title}</div>
          </Show>
          {props.children}
        </div>
      </div>
    </div>
  )
}

// 跟踪已 autoSave 的 artifact（避免重复调用）
const autoSavedArtifacts = new Set<string>()

// 跟踪已上报打点的 artifact（localStorage 持久化去重，跨重启不重报）
const artifactTrackReported = createReportedSet("octo:make:artifact-reported")

export type DeltaLogEntry = {
  timestamp: number
  eventType: string
  sessionID: string
  messageID: string
  partID: string
  field: string
  delta: string
}

export type OutputCardType =
  | "table" | "mindmap" | "markdown" | "file" | "json" | "html"
  | "deck" | "svg" | "markdown-document" | "code-snippet"
  | "react-component" | "diagram"
  | "image" | "video" | "audio" | "pdf" | "text"
  | "design-plan"
  | "link"

export type ArtifactExportKind = "html" | "pdf" | "zip" | "pptx" | "svg" | "md" | "txt" | "json" | "csv"

export type OutputCard = {
  id: string
  title: string
  type: OutputCardType
  subtype?: string
  content: string
  filePath?: string
  commentFilePath?: string
  sessionId?: string
  artifactKind?: string
  artifactIdentifier?: string
  exports?: ArtifactExportKind[]
  designSystemId?: string | null
  truncated?: boolean
  // 文件类卡片打开时磁盘上读不到内容(文件已被删除等):渲染层显示「文件不存在」占位
  fileMissing?: boolean
  createdAt: Date
  fromAttachment?: boolean  // 会话区点击附件打开 → 隐藏历史按钮(对齐 insight design 风格)
}

export type UserAttachment = {
  filename: string
  url?: string
  mime?: string
  isLocal: boolean
  path?: string
}

function isMarkdownTable(text: string): boolean {
  if (/\|[\s]*[-:]+[-:\s|]*\|/.test(text)) return true
  const tableLines = text
    .split("\n")
    .filter((l) => l.trim().startsWith("|") && (l.match(/\|/g) ?? []).length >= 3)
  return tableLines.length >= 2
}

function decodeDataUrl(url: string): string {
  try {
    const match = url.match(/^data:[^;]*;base64,(.+)$/)
    if (match) return atob(match[1])
    return url
  } catch {
    return url
  }
}

function getToolEndTime(state: Record<string, unknown> | undefined): number {
  const time = state?.time as Record<string, unknown> | undefined
  const end = time?.end as number | undefined
  return end ?? Date.now()
}

function getTextPartTime(part: Record<string, unknown>): number {
  const time = part.time as Record<string, unknown> | undefined
  const end = time?.end as number | undefined
  return end ?? Date.now()
}

function CardTypeIcon(props: { type: OutputCardType }): JSX.Element {
  switch (props.type) {
    case "table": return <IconCardTable size={16} />
    case "mindmap": return <IconCardMindmap size={16} />
    case "json": return <IconCardJson size={16} />
    case "file": return <IconCardFile size={16} />
    case "markdown": return <IconCardMarkdown size={16} />
    case "html": return <IconCardHtml size={16} />
    case "deck": return <IconCardDeck size={16} />
    case "svg": return <IconCardSvg size={16} />
    case "markdown-document": return <IconCardMarkdown size={16} />
    case "code-snippet": return <IconCardFile size={16} />
    case "react-component": return <IconCardReact size={16} />
    case "diagram": return <IconCardDiagram size={16} />
  }
}

function cardTypeIconSrc(_type: OutputCardType): string {
  return "/AI_doc_plaintext.svg"
}

function formatTime(d: Date): string {
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function formatDeltaTime(ms: number): string {
  const d = new Date(ms)
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
}

type InsightTranslate = ReturnType<typeof useLanguage>["t"]

function formatBlockTime(secs: number, t: InsightTranslate): string {
  if (secs < 60) return t("insightTurn.duration.seconds", { count: secs })
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return t("insightTurn.duration.minutesSeconds", { minutes: m, seconds: s })
}

// ── Internal: WaitingPill ──────────────────────────────────

type SubtaskArtifactOutput = Omit<OutputCard, "id" | "createdAt"> & {
  identifier: string
}

type SubtaskInfo = {
  key: string
  callID: string
  taskDescription: string
  subSessionID: string
  childMessageID?: string
  status: TaskDisplayStatus
  textParts: string[]
  artifactOutputs: SubtaskArtifactOutput[]
  childMessages: Message[]
  childUserMessages: Message[]
  completedAt?: number
  /** 与主行进度共用的派生运行状态（避免子任务区域重复扫描消息）。 */
  active: boolean
  hasToolError: boolean
  hasProcess: boolean
  hasReasoning: boolean
  /** 运行中子任务当前所处阶段；仅在可判定时提供。 */
  stepLabel?: string
}

/** 由任务自身终态与子会话消息派生的运行状态；运行中的任务跳过终态错误扫描。 */
function deriveSubtaskRuntime(
  info: SubtaskInfo,
  sessionStatus: { type: string },
  partsOf: (messageID: string) => readonly { type: string; text?: string }[] | undefined,
  t: InsightTranslate,
) {
  const sharedActive = sessionStatus.type === "busy" || sessionStatus.type === "retry"
  // 已完成/失败/中止等终态任务不得因复用子会话正忙而被重新激活。
  const active = info.status === "running" && sharedActive
  let hasToolError = false
  if (info.status === "done" && !active) {
    const childAssistantMessages = info.childMessages.filter(
      (msg) => msg.role === "assistant" && (msg as { summary?: unknown }).summary !== true,
    )
    const lastAssistant = childAssistantMessages.at(-1) as { error?: { name?: string } } | undefined
    if (
      childAssistantMessages.length > 0 &&
      lastAssistant?.error?.name !== "MessageAbortedError" &&
      !latestAssistantError(childAssistantMessages)
    ) {
      const childAssistantParts = childAssistantMessages.flatMap((msg) => partsOf(msg.id) ?? [])
      hasToolError = hasUnresolvedToolErrorInParts(childAssistantParts)
    }
  }
  const flags =
    info.childUserMessages.length > 0
      ? processFlagsInMessages(info.childMessages, partsOf)
      : { hasProcess: false, hasReasoning: false }
  const stepLabel = info.status === "running" ? currentAssistantStep(info.childMessages, partsOf, t) : undefined
  return {
    active,
    hasToolError,
    hasProcess: flags.hasProcess,
    hasReasoning: flags.hasReasoning,
    stepLabel,
  }
}

/** 稳定任务结构：只由父轮 task 工具调用派生，不依赖子会话流式正文。 */
type SubtaskSpec = {
  key: string
  callID: string
  taskDescription: string
  subSessionID: string
  childMessageID?: string
  status: TaskDisplayStatus
  output: string
  timeStart?: number
  timeEnd?: number
  completedAt?: number
}

function patternAgentReasoningText(parts: readonly { type: string; text?: string }[]): string {
  const textPart = [...parts].reverse().find((p) => p.type === "text") as { type: "text"; text?: string } | undefined
  if (!textPart?.text) return ""
  return textPart.text
    .replace(/<pattern-match[^>]*>[\s\S]*?<\/pattern-match>/gi, "")
    .replace(/<module-list[^>]*>[\s\S]*?<\/module-list>/gi, "")
    .replace(/<pattern-match[^>]*>[\s\S]*$/gi, "")
    .replace(/<module-list[^>]*>[\s\S]*$/gi, "")
    .trim()
}

/** 一次遍历同时得到过程/思考标记，主行聚合与子任务展开入口共用。 */
function processFlagsInMessages(
  messages: Message[],
  partsOf: (messageID: string) => readonly { type: string; text?: string }[] | undefined,
): { hasProcess: boolean; hasReasoning: boolean } {
  let hasProcess = false
  let hasReasoning = false
  for (const msg of messages) {
    if ((msg as { summary?: unknown }).summary === true) continue
    const parts = partsOf(msg.id) ?? []
    if (msg.role === "assistant") {
      if (parts.some((p) => p.type === "reasoning" && (p as { text?: string }).text)) {
        hasProcess = true
        hasReasoning = true
      }
      if (parts.some((p) => p.type === "tool")) hasProcess = true
      if ((msg as Record<string, unknown>).agent === "ict_pattern" && patternAgentReasoningText(parts).length > 0) {
        hasProcess = true
        hasReasoning = true
      }
    } else if (parts.some((p) => p.type === "tool" && (p as Record<string, unknown>).tool === "skill")) {
      // 用户消息中的 skill 调用由子轮次的 skillToolCalls 展示，也需要展开入口。
      hasProcess = true
    }
    if (hasProcess && hasReasoning) break
  }
  return { hasProcess, hasReasoning }
}

function progressTaskLabel(description: string, t: InsightTranslate): string {
  const cleaned = description
    .replace(/(?:^|\s)(?:[A-Za-z]:)?[\\/][^\s]+/g, " ")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (!cleaned || cleaned === t("insightTurn.task.subtask")) return "正在处理请求"
  // 明显的内部实现信息（Agent 名、原始命令、系统路径）不进入主行，回退为通用文案。
  if (/\b(?:octo_(?:code|make|design|ai)|octo_make_plan|ict_pattern|subagent)\b/i.test(cleaned)) return "正在处理请求"
  if (/(?:^|\s)(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|~[\\/]|[A-Za-z]:[\\/]|\\\\)/.test(description)) return "正在处理请求"
  if (/^(?:bash|sh|zsh|cmd|powershell|node|bun|npm|pnpm|yarn|git|curl|wget|python|rg|grep|cat|ls|find|sed|awk)\b/i.test(cleaned)) {
    return "正在处理请求"
  }
  return cleaned.length > 32 ? `${cleaned.slice(0, 32)}…` : cleaned
}

/** 子任务思考标题：任务名可靠时直接归属，否则回退为通用子任务标题。 */
function subtaskReasoningLabel(description: string, t: InsightTranslate): string {
  const label = progressTaskLabel(description, t)
  if (label === "正在处理请求" || label === t("insightTurn.task.subtask")) return "子任务思考"
  return label
}

type ProgressTone = "warning" | "danger" | "muted" | "running"

function ProgressStatusBadge(props: { label: string; tone: ProgressTone }): JSX.Element {
  const style = () => {
    if (props.tone === "danger") return { background: "rgba(239,68,68,0.08)", color: "#dc2626" }
    if (props.tone === "warning") return { background: "rgba(234,179,8,0.12)", color: "#a16207" }
    if (props.tone === "muted") return { background: "rgba(156,163,175,0.1)", color: "#6b7280" }
    return { background: "rgba(59,130,246,0.1)", color: "#3b82f6" }
  }
  return (
    <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={style()}>
      <Show when={props.tone === "running"}>
        <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "#3b82f6" }} />
      </Show>
      {props.label}
    </span>
  )
}

/** 主行右侧的补充信息：当前步骤、已执行时间与主状态徽标。 */
function TurnProgressMeta(props: {
  stepLabel?: string
  elapsedText?: string
  statusLabel?: string
  tone?: ProgressTone
}): JSX.Element {
  return (
    <>
      <Show when={props.stepLabel}>
        <span class="min-w-0 max-w-[40%] truncate text-[11px]" style={{ color: "var(--octo-text-secondary)" }}>
          {props.stepLabel}…
        </span>
      </Show>
      <Show when={props.elapsedText}>
        <span class="shrink-0 text-[11px] tabular-nums" style={{ color: "var(--octo-text-disabled)" }}>
          已执行 {props.elapsedText}
        </span>
      </Show>
      <Show when={props.statusLabel && props.tone}>
        <ProgressStatusBadge label={props.statusLabel!} tone={props.tone!} />
      </Show>
    </>
  )
}

function artifactProseText(text: string): string {
  const parser = createArtifactParser()
  let prose = ""
  for (const ev of parser.feed(text)) {
    if (ev.type === "text") prose += ev.delta
  }
  // 降级结果已经结束：消费流式解析器暂存的代码围栏/尾部正文。
  // 只取 text 事件，未闭合 artifact 的 chunk/end 不会进入正文。
  for (const ev of parser.finish()) {
    if (ev.type === "text") prose += ev.delta
  }
  return prose.trim()
}

function bareArtifactKind(text: string): "html" | "svg" | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  // 只认从内容开头开始的裸 HTML/SVG，避免把 Markdown 教程、代码块或行内示例误判为产物。
  const body = trimmed.replace(/^(?:<!--[\s\S]*?-->\s*)+/, "")
  if (/^<svg\b/i.test(body)) return "svg"
  if (/^(?:<!doctype\s+html|<html|<body|<div|<section|<style|<nav|<header|<footer|<main|<article|<form|<table)\b/i.test(body)) {
    return "html"
  }
  return undefined
}

function toolPartName(part: Record<string, unknown>): string {
  const state = part.state as Record<string, unknown> | undefined
  const unwrapped = unwrapMetaTool(part.tool as string, state?.input)
  return unwrapped?.tool ?? ((part.tool as string) ?? (part.name as string) ?? (state?.name as string) ?? "unknown")
}

function nonEmptyId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined
}

/**
 * 工具调用的局部唯一身份：优先非空 part.id，其次非空 callID。
 * 真实 ID 都缺失时用 messageID + 原始 part 位置兜底，避免同类型工具仅按名称分组而互相覆盖。
 */
function toolCallIdentity(
  part: Record<string, unknown>,
  fallbackMessageID: string | undefined,
  fallbackPosition: number,
  sourceParts: (messageID: string) => readonly unknown[] | undefined,
): string {
  const id = nonEmptyId(part.id) ?? nonEmptyId(part.callID)
  if (id) return id
  const messageID = nonEmptyId(part.messageID) ?? nonEmptyId(fallbackMessageID) ?? "message"
  const sourceIndex = sourceParts(messageID)?.indexOf(part)
  const position = sourceIndex !== undefined && sourceIndex >= 0 ? sourceIndex : fallbackPosition
  return `part:${messageID}:${position}`
}

function isCancelledToolPart(part: Record<string, unknown>): boolean {
  const state = part.state as Record<string, unknown> | undefined
  if (state?.status === "error" && state.error === "Cancelled") return true
  const metadata = state?.metadata as Record<string, unknown> | undefined
  return metadata?.aborted === true
}

function hasUnresolvedToolErrorInParts(parts: readonly unknown[]): boolean {
  let lastToolIndex = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i] as Record<string, unknown> | undefined
    if (part?.type === "tool") {
      lastToolIndex = i
      break
    }
  }
  if (lastToolIndex < 0) return false
  const lastTool = parts[lastToolIndex] as Record<string, unknown>
  if (/task/i.test(toolPartName(lastTool))) return false
  if (isCancelledToolPart(lastTool)) return false
  const state = lastTool.state as Record<string, unknown> | undefined
  const metadata = state?.metadata as Record<string, unknown> | undefined
  if (
    resolveToolStatus({
      stateStatus: typeof state?.status === "string" ? state.status : undefined,
      stateError: typeof state?.error === "string" ? state.error : undefined,
      metadata,
    }) !== "error"
  ) return false
  // 最后一次工具失败后没有后续有效正文：视为尚未被解释/恢复的失败。
  return !parts.slice(lastToolIndex + 1).some((value) => {
    const part = value as Record<string, unknown> | undefined
    return part?.type === "text" && typeof part.text === "string" && part.text.trim().length > 0
  })
}

function deriveStatusLabel(parts: readonly { type: string; text?: string }[], t: InsightTranslate): string {
  const toolParts = parts.filter((p) => p.type === "tool")
  const hasRunningTool = toolParts.some((p) => {
    const state = (p as Record<string, unknown>).state as Record<string, unknown> | undefined
    if (!state) return true
    const status = state.status as string | undefined
    return status !== "completed" && status !== "error"
  })
  if (hasRunningTool) return t("insightTurn.status.tool")
  // 从最近的内容判断当前阶段，避免历史文本/思考覆盖当前工具状态。
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.type === "reasoning" && (part as { text?: string }).text?.trim()) return t("insightTurn.status.deepThinking")
    if (part.type === "text" && (part as { text?: string }).text?.trim()) return t("insightTurn.status.generating")
    if (part.type === "tool") break
  }
  if (toolParts.length > 0) return t("insightTurn.status.generating")
  return "运行中"
}

/** 当前运行中 assistant 消息的阶段；已完成的旧消息不能代表正在执行的步骤。 */
function currentAssistantStep(
  messages: Message[],
  partsOf: (messageID: string) => readonly { type: string; text?: string }[] | undefined,
  t: InsightTranslate,
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== "assistant") continue
    if ((message as { summary?: unknown }).summary === true) continue
    if (typeof message.time?.completed === "number") continue
    return deriveStatusLabel(partsOf(message.id) ?? [], t)
  }
  return undefined
}

function WaitingPill(props: {
  parts: Array<{ type: string; text?: string }>
  partStore: Record<string, { type: string; text?: string }[]>
  messageID: string
  sessionID: string
  deltaLog: DeltaLogEntry[]
  msgStore: Record<string, Message[]>
  subtasks: SubtaskInfo[]
  showDetail?: boolean
}): JSX.Element {
  const language = useLanguage()
  const statusLabel = createMemo(() => {
    const parts = props.parts
    const toolParts = parts.filter((p) => p.type === "tool")
    const hasText = parts.some((p) => p.type === "text")
    const hasReasoning = props.deltaLog.some(e => e.sessionID !== props.sessionID && e.field === "reasoning")
    if (hasReasoning) return language.t("insightTurn.status.deepThinking")
    if (hasText) return language.t("insightTurn.status.generating")
    if (toolParts.length === 0) return language.t("insightTurn.status.thinking")
    const lastTool = toolParts[toolParts.length - 1] as Record<string, unknown>
    const state = lastTool.state as Record<string, unknown> | undefined
    if (!state?.output) return language.t("insightTurn.status.tool")
    return language.t("insightTurn.status.generating")
  })

  const accumulatedText = createMemo(() => {
    if (props.showDetail === false) return { reasoning: "", artifact: "" }
    if (!props.messageID) return { reasoning: "", artifact: "" }
    
    let reasoningContent = ""
    let artifactContent = ""
    
    const parts = props.partStore?.[props.messageID] ?? []
    const textPart = [...parts]
      .reverse()
      .find((p) => p.type === "text") as { type: "text"; text?: string } | undefined
    if (textPart?.text) {
      const parser = createArtifactParser()
      for (const ev of parser.feed(textPart.text)) {
        if (ev.type === "artifact:chunk") artifactContent += ev.delta
      }
      for (const ev of parser.flush()) {
        if (ev.type === "artifact:chunk") artifactContent += ev.delta
      }
    }
    
    const childReasoningDeltas = props.deltaLog
      .filter(entry => entry.sessionID !== props.sessionID && entry.field === "reasoning")
      .slice(-30)
    for (const entry of childReasoningDeltas) {
      reasoningContent += entry.delta
    }
    
    const childTextDeltas = props.deltaLog
      .filter(entry => entry.sessionID !== props.sessionID && entry.field === "text")
      .slice(-50)
    for (const entry of childTextDeltas) {
      if (/<artifact/i.test(entry.delta)) {
        const childParser = createArtifactParser()
        for (const ev of childParser.feed(entry.delta)) {
          if (ev.type === "artifact:chunk") artifactContent += ev.delta
        }
        for (const ev of childParser.flush()) {
          if (ev.type === "artifact:chunk") artifactContent += ev.delta
        }
      }
    }
    
    const runningSubtasks = props.subtasks.filter(t => t.status === "running" && t.subSessionID)
    for (const subtask of runningSubtasks) {
      const subMessages = props.msgStore?.[subtask.subSessionID] ?? []
      for (const msg of subMessages) {
        if (msg.role !== "assistant") continue
        const subParts = props.partStore?.[msg.id] ?? []
        for (const part of subParts) {
          if (part.type === "reasoning" && (part as { text?: string }).text) {
            reasoningContent += (part as { text: string }).text + "\n"
          }
        }
        const subTextPart = [...subParts]
          .reverse()
          .find((p) => p.type === "text") as { type: "text"; text?: string } | undefined
        if (subTextPart?.text) {
          const subParser = createArtifactParser()
          for (const ev of subParser.feed(subTextPart.text)) {
            if (ev.type === "artifact:chunk") artifactContent += ev.delta
          }
          for (const ev of subParser.flush()) {
            if (ev.type === "artifact:chunk") artifactContent += ev.delta
          }
        }
      }
    }
    
    return { reasoning: reasoningContent.trim(), artifact: artifactContent.trim() }
  })

  let contentRef: HTMLDivElement | undefined

  createEffect(() => {
    const text = accumulatedText()
    if ((text.reasoning || text.artifact) && contentRef) {
      contentRef.scrollTop = contentRef.scrollHeight
    }
  })

  const displayText = createMemo(() => {
    const { reasoning, artifact } = accumulatedText()
    return reasoning || artifact
  })

  return (
    <div
      class="mx-3"
        style={{
          "border-radius": "var(--octo-radius-md)",
          background: "var(--octo-brand-a3)",
          border: "1.5px dashed var(--octo-brand-a25)",
        }}
      >
      <div class="px-3 py-2 flex items-center gap-2">
        <div
          class="w-1.5 h-1.5 rounded-full animate-pulse"
          style={{
            background: "var(--octo-brand, #3b82f6)",
          }}
        />
        <span class="text-xs" style={{ color: "var(--octo-text-secondary)" }}>
          {statusLabel()}…
        </span>
      </div>
      <Show when={props.showDetail !== false && displayText().length > 0}>
        <div
          ref={(el) => { contentRef = el }}
          class="px-3 pb-2"
          style={{
            "max-height": "120px",
            overflow: "auto",
            "font-size": "11px",
            "font-family": "'SF Mono', 'Monaco', 'Consolas', 'Courier New', monospace",
            color: "var(--octo-text-primary)",
          }}
        >
          <pre class="whitespace-pre-wrap word-break-word" style={{ margin: "0" }}>{displayText()}</pre>
        </div>
      </Show>
    </div>
  )
}

// ── Internal: ProducedFilesList ────────────────────────────

const PRODUCED_FILES_MAX_VISIBLE = 3

function ProducedFilesList(props: { files: Array<{ path: string; name: string }>; onOpenFile?: (path: string) => void }): JSX.Element {
  const language = useLanguage()
  const [expanded, setExpanded] = createSignal(false)
  const hasOverflow = createMemo(() => props.files.length > PRODUCED_FILES_MAX_VISIBLE)
  const visibleFiles = createMemo(() =>
    expanded() || !hasOverflow() ? props.files : props.files.slice(0, PRODUCED_FILES_MAX_VISIBLE),
  )
  return (
    <div class="mx-3">
      <div
        class="px-2.5 py-1.5 flex flex-col gap-1"
        style={{
          "border-radius": "var(--octo-radius-md)",
          background: "var(--octo-surface-page)",
          border: "1px solid rgba(0,0,0,0.1)",
        }}
      >
        <div class="flex items-center">
          <span class="text-[11px]" style={{ color: "var(--octo-text-secondary)" }}>
            {language.t("insightTurn.files")}
          </span>
          <Show when={hasOverflow()}>
            <button
              type="button"
              title={
                expanded()
                  ? language.t("insightTurn.collapse")
                  : language.t("insightTurn.expandRemaining", {
                      count: props.files.length - PRODUCED_FILES_MAX_VISIBLE,
                    })
              }
              onClick={() => setExpanded(!expanded())}
              style={{
                "margin-left": "auto",
                display: "inline-flex",
                "align-items": "center",
                background: "none",
                border: "none",
                padding: "2px",
                cursor: "pointer",
                color: "var(--octo-text-disabled)",
              }}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                style={{ transform: expanded() ? "rotate(-90deg)" : "rotate(90deg)", transition: "transform 0.15s" }}
              >
                <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
              </svg>
            </button>
          </Show>
        </div>
        <For each={visibleFiles()}>
          {(file) => (
            <button
              type="button"
              title={file.path}
              onClick={() => props.onOpenFile?.(file.path)}
              class="flex items-center gap-1.5 text-xs"
              style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", "text-align": "left" }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <rect x="2" y="1" width="8" height="10" rx="1" stroke="currentColor" stroke-width="1" />
                <path d="M5 4h3M5 6h3M5 8h2" stroke="currentColor" stroke-width="0.7" />
              </svg>
              <span class="truncate" style={{ color: "var(--octo-text-primary)" }}>{file.name}</span>
            </button>
          )}
        </For>
      </div>
    </div>
  )
}

// ── Internal: ReasoningCollapsed ───────────────────────────

function ReasoningCollapsed(props: { texts: string[]; duration: string; label?: string }): JSX.Element {
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  return (
    <div style={{ width: "100%" }}>
      <button
        type="button"
        onClick={() => setOpen(!open())}
        style={{
          display: "inline-flex",
          "align-items": "center",
          gap: "2px",
          padding: "0",
          background: "none",
          border: "none",
          cursor: "pointer",
          color: "#191919",
          "font-size": "12px",
          "line-height": "18px",
          "user-select": "none",
          "text-align": "left",
        }}
      >
        <span style={{ "flex-shrink": 0 }}>{props.label ?? language.t("insightTurn.thinkingProcess")}</span>
        <Show when={props.duration}>
          <span style={{ "flex-shrink": 0, color: "#191919" }}>
            {language.t("insightTurn.durationLabel", { duration: props.duration })}
          </span>
        </Show>
        <span
          style={{
            "flex-shrink": 0,
            display: "inline-flex",
            "align-items": "center",
            color: "var(--icon-base, #777)",
            transition: "transform 0.2s ease",
            transform: open() ? "rotate(180deg)" : "rotate(0deg)",
          }}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
          </svg>
        </span>
      </button>
      <Show when={open()}>
        <div
          style={{
            "margin-top": "16px",
            "padding-left": "12px",
            "border-left": "1px solid rgba(0,0,0,0.08)",
            "font-size": "12px",
            "line-height": "18px",
            color: "#777",
            "max-height": "300px",
            overflow: "auto",
          }}
        >
          <For each={props.texts}>
            {(text, i) => (
              <>
                <Show when={i() > 0}>
                  <div class="my-1.5" style={{ "border-top": "1px dashed rgba(0,0,0,0.08)" }} />
                </Show>
                <div class="whitespace-pre-wrap" style={{ "user-select": "text" }}>{text}</div>
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

// ── Main: InsightTurn ──────────────────────────────────────

export function InsightTurn(props: {
  sessionID: string
  messageID: string
  status: SessionStatus
  active: boolean
  /** 目录级 session_status 快照是否已加载；未加载时不能把 idle 当作真实空闲。 */
  sessionStatusReady?: boolean
  elapsedText?: string
  blockTime?: number
  onAbort?: () => void
  onOpenResult: (card: OutputCard) => void
  onOpenLocalFile?: (filePath: string) => void
  onOpenAttachment?: (att: UserAttachment) => void
  /** M15 T2.3: open the native plugin settings confirmation prefilled from a market result. */
  onPluginInstall?: (intent: PluginInstallIntent) => void
  projectDir?: string
  onContinue?: (card: OutputCard) => void
  /** 继续生成同一会话（服务端会再次校验最后一条 assistant 是否可继续） */
  onSessionContinue?: () => void | Promise<void>
  onChildSession?: (subSessionID: string) => void
  deltaLog?: DeltaLogEntry[]
  onFormSubmit?: (text: string) => void
  compactDisabled?: boolean
  onCompact?: () => void
  /** 任务卡片内嵌子会话的上下文压缩入口（父页面按子会话 id 触发） */
  onCompactSession?: (sessionID: string) => void
  hasQuestionRequest?: boolean
  /** 当前主轮次是否有待用户处理的权限请求/等待授权 */
  hasPermissionRequest?: boolean
  /** 思考过程标题；子任务轮次传入有归属的任务名，缺省沿用「思考过程」。 */
  reasoningLabel?: string
  hasRunningTool?: boolean
  onFilesRefresh?: () => void
  skillToolCalls?: ToolCallInfo[]
  skillConfig?: import("./skill-config-types").SkillConfig
  /** 主会话 id:task 子会话 turn 的 autoSave 归属主会话产物目录(.octo/<mainSid>/outputs) */
  mainSessionID?: string
  /** 隐藏用户气泡:task 子会话的 user 消息是路由派发的 task prompt,不是用户输入 */
  hideUserBubble?: boolean
  /** 作为任务卡片内嵌子轮次渲染：保留内容与交互，不重复渲染主回复操作区。 */
  embedded?: boolean
  /** 顶层主会话启用「执行详情」折叠；默认 false，保护 critic 卡片等既有调用方。 */
  collapsibleDetails?: boolean
  /** 父任务卡传入的受控展开值，仅用于 embedded 子轮次。 */
  detailsOpen?: boolean
  /** 轮次内任意执行详情被用户展开时通知父级，供虚拟列表保持该行挂载。 */
  onExpandedChange?: (expanded: boolean) => void
  /** 主会话下的子任务子会话 id 集合:回退面板的产物清单要预告子任务落盘文件(仅主 turn 使用) */
  childSessionIDs?: string[]
  canRevert?: boolean
  showRevert?: boolean
  showContinue?: boolean
  showRegenerate?: boolean
  revertPanelOpen?: boolean
  onRevertPanelOpenChange?: (open: boolean) => void
  onRevertToMessage?: () => Promise<void> | void
  onContinueFromMessage?: () => Promise<void> | void
  onRegenerateMessage?: () => Promise<void> | void
  /** 在新对话中继续(fork 分支):以本回复所属 turn 为分支点复制历史 */
  onBranchMessage?: () => Promise<void> | void
  onArtifactSaved?: (filePath: string) => void
  /** html 类型产物自动落盘成功后回调（自动归档等后台流程的触发点； */
  onHtmlArtifactSaved?: (card: OutputCard, filePath: string, sessionID: string) => void
  fastuiNotification?: {
    baseline: (id: string) => SourceBaseline | undefined
    messages: (id: string) => Promise<Array<{ info: { id: string; role: string; parentID?: string; time: { created: number } }; parts: { type: string }[] }>>
    since: number
    enabled: () => boolean
    reported?: (key: string) => boolean
    mark?: (key: string) => void
    send: (sessionID: string, key: string) => void
  }
  /** link 卡片 gts/gts-ep 监听（卡片名以 .gts/.gts-ep 结尾时归档指向的 html 文件）*/
  onGtsLinkArtifact?: (filePath: string, sessionID: string) => void
  /** link 卡片 .page 监听（卡片名以 .page 结尾时归档 page 产物 ZIP——E 链专属通道；
   *  sessionID 传主会话 id，对齐 busy→idle 生成的 ZIP 缓存 key）*/
  onPageLinkArtifact?: (link: string, sessionID: string) => void
}): JSX.Element {
  const data = useData()
  const i18n = useI18n()
  const language = useLanguage()
  // M10-C-2: on a DSH session revert/regenerate only change the product's
  // display layer — the DSH context keeps every message. Say so in the panel.
  const displayOnlyNotice = createMemo(() =>
    displayOnlyNoticeKey(
      (data.store.session as Array<{ id: string; slug?: string }> | undefined)?.find((s) => s.id === props.sessionID),
    ),
  )
  // 代码工作区:产物自动保存落项目根 (kind="code");普通工作区:.octo/<sid>/outputs
  const workspaceKind = useWorkspaceKind()
  const partStore = data.store.part as Record<string, { type: string; text?: string }[]>
  const msgStore = data.store.message as Record<string, Message[]>

  // Lifted expand state for subtasks (persists across re-renders)
  const [subtaskExpandState, setSubtaskExpandState] = createStore<Record<string, boolean>>({})
  // 工具分组展开状态按稳定分组 key 保存在当前轮次：父级执行详情收起/展开后仍可恢复。
  const [toolGroupExpanded, setToolGroupExpanded] = createStore<Record<string, boolean>>({})
  // 顶层主会话的过程详情开关；embedded 子轮次由父任务卡通过 detailsOpen 受控。
  const [detailsExpanded, setDetailsExpanded] = createSignal(false)
  // 单任务继承到多任务时的展开状态（不写入用户手动状态，手动选择始终优先）。
  const [singleSubtask, setSingleSubtask] = createSignal<{ key: string; open: boolean }>()
  const processOpen = createMemo(() => {
    if (props.detailsOpen !== undefined) return props.detailsOpen
    if (props.collapsibleDetails) return detailsExpanded()
    return true
  })

  // 虚拟列表会卸载离屏行：顶层主轮次只按主执行详情是否展开决定是否保持挂载。
  // 工具分组、子任务等内部展开状态在轮次仍挂载时继续保留；主详情收起后不再作为常驻依据，
  // 避免隐藏的历史展开状态（含单任务继承值）长期占住虚拟列表。
  const hasExpandedContent = createMemo(() =>
    props.collapsibleDetails
      ? processOpen()
      : detailsExpanded() ||
        !!singleSubtask()?.open ||
        Object.values(subtaskExpandState).some(Boolean) ||
        Object.values(toolGroupExpanded).some(Boolean),
  )
  createEffect(
    on(
      hasExpandedContent,
      (expanded) => {
        untrack(() => props.onExpandedChange?.(expanded))
      },
    ),
  )

  /** M13: a DSH command row keeps its input in text and its direct output in metadata. */
  const command = createMemo(() => {
    for (const part of partStore?.[props.messageID] ?? []) {
      const command = readCommandMetadata(part)
      if (command) return command
    }
    return undefined
  })

  const userText = createMemo(() => {
    const parts = partStore?.[props.messageID] ?? []

    // A command/done row without its run row is output, not user input.
    if (command() && command()?.name === undefined) return ""

    // 自动压缩续跑注入(overflow 回放 / "Continue..." 提示):非用户输入,不渲染气泡
    if (isHiddenCompactionTurn(parts)) return ""

    // 优先查找带有 metadata.displayText 的 text part（用于 @mention 显示）
    const displayTextPart = parts.find(
      (p) => p.type === "text" && (p as { metadata?: { displayText?: string } }).metadata?.displayText
    )
    if (displayTextPart) {
      const metadata = (displayTextPart as { metadata?: { displayText?: string } }).metadata
      return metadata?.displayText?.trim() ?? ""
    }
    
    // 否则查找第一个 text part
    const textPart = parts.find((p) => p.type === "text")
    if (!textPart?.text) return ""
    
    const raw = textPart.text
    const sepIdx = raw.lastIndexOf("\n---\n")
    if (sepIdx !== -1) return raw.slice(sepIdx + 5).trim()
    return raw.trim()
  })

  // FilePart entries (images with S3 URL)
  const userFileParts = createMemo(() => {
    const parts = partStore?.[props.messageID] ?? []
    return parts.filter((p) => p.type === "file" && (p as { filename?: string }).filename) as Array<{ type: "file"; mime?: string; filename?: string; url?: string }>
  })

  // Synthetic [附件] manifest (local file references)
  const userInputManifest = createMemo((): Array<{ filename: string; path: string }> => {
    const parts = partStore?.[props.messageID] ?? []
    const block = parts.find(
      (p) => p.type === "text" && (p as { synthetic?: boolean }).synthetic && typeof (p as { text?: string }).text === "string" && (p as { text?: string }).text!.startsWith("[附件]")
    )
    if (!block) return []
    return parseUploadedFiles((block as { text: string }).text)
  })

  // Merged attachments for display
  // local 文件清单只存了 {filename, path},没带 mime。从扩展名推断图片类型,
  // Electron 桌面用 local:// 协议直接显示;浏览器环境无此协议,保持文件图标 fallback。
  const userAttachments = createMemo(() => {
    const files = userFileParts()
    const locals = userInputManifest()
    const desktop = isElectronDesktop()
    return [
      ...files.map(f => ({ filename: f.filename ?? "file", url: f.url as string | undefined, mime: f.mime, isLocal: false, path: undefined })),
      ...locals.map(l => {
        const mime = mimeFromFilename(l.filename)
        const isImage = mime.startsWith("image/")
        return {
          filename: l.filename,
          url: (desktop && isImage) ? pathToLocalUrl(l.path) : undefined,
          mime,
          isLocal: true,
          path: l.path,
        }
      }),
    ]
  })

  // DSH message ids are UUIDs, so the store's id-sorted array is not
  // chronological. Order by `time.created` before scanning so a committed
  // assistant row that sorts before the user id still renders.
  const orderedMessages = createMemo(() => sortMessagesByTime(msgStore?.[props.sessionID] ?? []))

  // Collect ALL assistant messages between this user message and the next real user message.
  // Backend agent loop can produce multiple assistant messages per user turn
  // (e.g. first does reasoning + tool calls, second generates the actual artifact).
  // 自动压缩/手动继续生成注入的续跑消息不截断逻辑轮次；手动继续生成会切成新的恢复段。
  const assistantSegments = createMemo((): AssistantMessage[][] => {
    return collectAssistantTurnSegments(
      orderedMessages(),
      (messageID) => partStore?.[messageID] ?? [],
      props.messageID,
    ) as AssistantMessage[][]
  })
  const assistantMsgs = createMemo((): AssistantMessage[] => assistantSegments().flat())

  // ict_pattern agent 的 turn：弱模型可能输出纯文字而非 <pattern-match>/<module-list> 标签，
  // 这类文字应作为"思考过程"（reasoning）展示，而非常规 prose 回复
  const isPatternAgentTurn = createMemo(() =>
    assistantMsgs().some((m) => (m as Record<string, unknown>).agent === "ict_pattern"),
  )

  const isLatestTurn = createMemo(() => {
    const roots = selectLogicalUserMessages(
      orderedMessages().filter((message) => message.role === "user"),
      (messageID) => partStore?.[messageID] ?? [],
    )
    return roots.at(-1)?.id === props.messageID
  })

  // 会话级的等待/重试/权限状态只归属当前主轮次，历史轮次保持自身终态。
  const isCurrentMainTurn = createMemo(
    () => isLatestTurn() && (!props.mainSessionID || props.sessionID === props.mainSessionID),
  )
  const waitingForQuestion = createMemo(() => isCurrentMainTurn() && !!props.hasQuestionRequest)
  const waitingForPermission = createMemo(() => isCurrentMainTurn() && !!props.hasPermissionRequest)

  // 手动 /compact 压缩 turn:用户消息带 compaction part(后端手动路径附带 synthetic text part 回显输入)。
  // 自动压缩的 compaction 消息无 text part,不进入 userMessages;压缩后的续跑注入消息
  // (compaction_continue/replay,有 text part)会进入,但 userText 判定后不渲染气泡。
  const isCompactionTurn = createMemo(() => {
    const parts = partStore?.[props.messageID] ?? []
    return parts.some((p) => p.type === "compaction")
  })

  // 自动压缩回填轮(compaction_replay / compaction_continue):压缩后服务端重建的用户消息。
  // 通常由上层 selectLogicalUserMessages 合并回原轮次；只有会话没有更早锚点时才作为
  // 顶层轮次保留，此时不渲染用户气泡，改显示分割线提示。
  const isReplayTurn = createMemo(() => isHiddenCompactionTurn(partStore?.[props.messageID] ?? []))
  // session.continue 错误恢复注入的合成轮:分割线文案与自动压缩区分
  const replayTurnLabel = createMemo(() =>
    isContinueRecoveryTurn(partStore?.[props.messageID] ?? [])
      ? language.t("insightTurn.continueFromHere")
      : language.t("insightTurn.contextCompressed"),
  )

  // 压缩完成 = 摘要 assistant 消息(summary: true)已 finish 且无 error,与标准 session-turn 判定一致
  const compacted = createMemo(() =>
    isCompactionTurn() && assistantMsgs().some((m) => m.summary === true && !!m.finish && !m.error),
  )

  const compactionFailed = createMemo(() =>
    isCompactionTurn() && !compacted() && assistantMsgs().some((m) => !!m.error),
  )

  // 兜底:压缩 turn 不再活跃(已不是最新 turn 或 session 已 idle)但既未成功也无 error 标记
  // —— 典型场景是模型超时/中断导致 processor 未产出 summary 消息,assistantMsgs 为空。
  const compactionStalled = createMemo(() =>
    isCompactionTurn() && !compacted() && !compactionFailed() && (!isLatestTurn() || !props.active),
  )

  const isAborted = createMemo(() => {
    const err = (assistantMsgs().at(-1) as Record<string, unknown> | undefined)?.error as Record<string, unknown> | undefined
    return err?.name === "MessageAbortedError"
  })

  const messageError = createMemo(() => {
    const err = latestAssistantError(assistantMsgs())
    if (!err) return null
    const data = err.data
    const message =
      typeof data?.message === "string" ? data.message : typeof err.message === "string" ? err.message : ""
    return { name: String(err.name ?? ""), message, data }
  })
  const turnAssistantParts = createMemo(() =>
    assistantMsgs().flatMap((message) => partStore?.[message.id] ?? []),
  )
  const assistantError = createMemo(() => (isCompactionTurn() ? null : messageError()))
  const compactionError = createMemo(() => (isCompactionTurn() ? messageError() : null))
  const assistantParts = createMemo(() => {
    const msgs = assistantMsgs()
    if (msgs.length === 0) return []
    // Aggregate parts from all assistant messages in order
    const allParts: { type: string; text?: string }[] = []
    for (const msg of msgs) {
      // 压缩摘要 assistant 是内部消息，不进入工具/产物/思考等用户可见内容。
      if ((msg as { summary?: unknown }).summary === true) continue
      const parts = partStore?.[msg.id] ?? []
      allParts.push(...parts)
    }
    return allParts
  })

  const latestAssistantMessageID = createMemo(() => {
    const msgs = assistantMsgs()
    if (msgs.length === 0) return ""
    return msgs[msgs.length - 1].id
  })

  const toolStatusContext = (
    message: AssistantMessage,
    extra?: Pick<ToolStatusContext, "childActive" | "hasNewerTaskCall">,
  ): ToolStatusContext => ({
    assistantCompleted: message.time?.completed !== undefined,
    isLatestTurn: isLatestTurn(),
    isLatestAssistantMessage: message.id === latestAssistantMessageID(),
    sessionStatus: props.status.type,
    sessionStatusReady: props.sessionStatusReady === true,
    waiting: waitingForQuestion() || waitingForPermission(),
    retrying: props.status.type === "retry",
    messageAborted: (message as { error?: { name?: string } }).error?.name === "MessageAbortedError",
    ...extra,
  })

  const toolEntries = createMemo(() => {
    const entries: Array<{ part: Record<string, unknown>; message: AssistantMessage; index: number }> = []
    let index = 0
    for (const message of assistantMsgs()) {
      if ((message as { summary?: unknown }).summary === true) continue
      for (const part of partStore?.[message.id] ?? []) {
        if (part.type === "tool") entries.push({ part: part as Record<string, unknown>, message, index })
        index++
      }
    }
    return entries
  })

  const errorTime = createMemo(() => {
    const last = assistantMsgs().at(-1)
    return last?.time?.completed ?? last?.time?.created
  })
  const errorResolution = createMemo(() =>
    resolveErrorPresentation({
      error: assistantError(),
      parts: turnAssistantParts(),
      // active 抑制只保留给「本轮仍在流式生成」的场景(瞬态错误防闪烁):错误消息的
      // time.completed 已写 = 本轮已终结,错误是终态——即使会话仍忙(子 agent 运行中/
      // 自动重试未翻转状态)也要立即显示,否则错误卡片被会话级 busy 掩没,拖到整个
      // 回复结束才出现。retry 状态由 statusType 独立抑制,恢复语义不受影响。
      active: isLatestTurn() && props.active && !assistantMsgs().at(-1)?.time?.completed,
      statusType: isLatestTurn() ? props.status.type : undefined,
      errorTime: errorTime(),
    }),
  )
  const canContinue = createMemo(() => {
    const last = assistantMsgs().at(-1)
    if (!last?.error || !isLatestTurn()) return false
    if (last.finish && last.finish !== "tool-calls" && last.finish !== "unknown") return false
    // 子会话(task 子代理)的失败轮不提供「继续生成」:恢复主体是父会话——失败详情已
    // 透出给父代理(父 busy 期间自行重派),父终态失败后由主会话的「继续生成」入口
    // 恢复(服务端注入续跑指令)。在子会话层给按钮,点它会续跑已被父代理放弃的
    // 孤儿子会话,与父重派双轨竞争。身份判定(而非 active/status)不受状态同步与
    // 跨会话盲区影响,与 canRevert 的主会话限制同款。
    if (props.sessionID !== props.mainSessionID) return false
    return errorResolution().action === "continue"
  })
  const errorPresentation = createMemo(() => errorResolution().level)
  const noticeAction = createMemo(() => {
    if (props.active || !isLatestTurn()) return undefined
    const resolution = errorResolution()
    if (canContinue() && props.onSessionContinue) {
      return {
        label: resolution.reason === "recovery_pending" ? "继续执行" : "继续生成",
        onAction: () => {
          if (!canContinue() || props.active || !isLatestTurn()) return
          return props.onSessionContinue?.()
        },
      }
    }
    if (
      resolution.action === "retry" &&
      props.showRegenerate &&
      props.canRevert &&
      props.onRegenerateMessage
    ) {
      return {
        label: "重试",
        onAction: () => {
          if (props.active || !isLatestTurn()) return
          return props.onRegenerateMessage?.()
        },
      }
    }
    return undefined
  })

  // 提取 reasoning 内容
  const reasoningTexts = createMemo(() => {
    const parts = assistantParts()
    const texts: string[] = []
    for (const p of parts) {
      if (p.type === "reasoning" && (p as { text?: string }).text) {
        texts.push((p as { text: string }).text)
      }
      if (p.type === "tool") {
        const state = (p as Record<string, unknown>).state as Record<string, unknown> | undefined
        const reasoning = state?.reasoning as string | undefined
        if (reasoning) texts.push(reasoning)
      }
    }
    // ict_pattern agent：输出中的非标签文字（标签外的额外说明、或弱模型未按格式输出的纯文字）
    // 一律作为"思考过程"展示，prose 只保留引导提示语
    if (isPatternAgentTurn()) {
      const cleaned = patternAgentReasoningText(parts)
      if (cleaned) texts.push(cleaned)
    }
    return texts
  })

  const showGenerating = createMemo(() => props.active && isLatestTurn())

  const reasoningDuration = createMemo(() => {
    const msgs = assistantMsgs()
    if (msgs.length === 0) return ""
    const lastMsg = msgs[msgs.length - 1] as AssistantMessage
    const completed = lastMsg.time?.completed
    const created = lastMsg.time?.created
    if (typeof completed !== "number" || typeof created !== "number") return ""
    const secs = Math.round((completed - created) / 1000)
    if (secs <= 0) return ""
    if (secs < 60) return `${secs}s`
    const m = Math.floor(secs / 60)
    const s = secs % 60
    return s > 0 ? `${m}m ${s}s` : `${m}m`
  })

  const turnMeta = createMemo(() => {
    const msgs = assistantMsgs()
    if (msgs.length === 0) return ""
    if (showGenerating()) return ""
    const firstMsg = msgs[0] as AssistantMessage
    const lastMsg = msgs[msgs.length - 1] as AssistantMessage
    const start = firstMsg.time?.created
    const completed = lastMsg.time?.completed
    if (typeof start !== "number" || typeof completed !== "number") return ""
    if (completed < start) return ""
    const secs = Math.round((completed - start) / 1000)
    if (secs < 0) return ""
    const duration =
      secs < 60
        ? language.t("insightTurn.duration.seconds", { count: secs })
        : language.t("insightTurn.duration.minutesSeconds", {
            minutes: Math.floor(secs / 60),
            seconds: secs % 60,
          })

    let agent = lastMsg.agent
    if (agent === 'octo_ai' || agent === 'octo_make' || agent === 'octo_make_plan' || agent === 'octo_design') agent = 'Octo_Design'
    if (agent === 'octo_code') agent = 'Octo_Code'
    if (agent === 'plan') agent = 'Octo_Plan'
    const agentLabel = agent ? agent[0]?.toUpperCase() + agent.slice(1) : ""
    const modelLabel = (() => {
      const match = data.store.provider?.all?.find((p) => p.id === lastMsg.providerID)
      return match?.models?.[lastMsg.modelID]?.name ?? lastMsg.modelID ?? ""
    })()
    const interruptedLabel = isAborted() ? i18n.t("ui.message.interrupted") : ""
    return [agentLabel, modelLabel, duration, interruptedLabel]
      .filter(Boolean)
      .join(" · ")
  })

  // ── NEW: tool calls ──
  const toolCalls = createMemo((): ToolCallInfo[] => {
    const skillData = props.skillConfig?.skill

    return toolEntries().flatMap(({ part: raw, message, index }): ToolCallInfo[] => {
      const id = toolCallIdentity(raw, props.messageID, index, (messageID) => partStore?.[messageID])
      const state = raw.state as Record<string, unknown> | undefined
      if (!state) return [{ id, name: "unknown", status: "running" as const }]
      // execute_tool(渐进式披露)按内层工具名/入参统计
      const unwrapped = unwrapMetaTool(raw.tool as string, state.input)
      const stateInput =
        typeof state.input === "object" && state.input !== null ? (state.input as Record<string, unknown>) : undefined
      const input = unwrapped?.input ?? stateInput
      const filePath = toolFilePath(input) ?? ""
      const hasOutput = typeof state.output === "string" && (state.output as string).length > 0
      const metadata = state.metadata as Record<string, unknown> | undefined
      const exitCode = typeof metadata?.exit === "number" ? metadata.exit : undefined
      const toolName = toolPartName(raw)

      // 查找 displayName（仅对 skill 工具）
      let displayName: string | undefined
      if (toolName === "skill" && input && typeof input.name === "string") {
        displayName = lookupDisplayName(skillData, input.name as string)
      }

      // 历史计划复审（M15-T7）：exit_plan_mode 的批准/拒绝结果从工具输出恢复。
      const outputValue = state.output
      const outputApproved =
        typeof outputValue === "object" &&
        outputValue !== null &&
        typeof (outputValue as { approved?: unknown }).approved === "boolean"
          ? (outputValue as { approved: boolean }).approved
          : typeof outputValue === "string" && /Plan approved/i.test(outputValue)
            ? true
            : typeof outputValue === "string" && /dismissed the plan review/i.test(outputValue)
              ? false
              : undefined
      const metadataApproved = typeof metadata?.approved === "boolean" ? (metadata.approved as boolean) : undefined
      const approved = outputApproved ?? metadataApproved
      const decision =
        toolName === "exit_plan_mode"
          ? approved === true
            ? ("approved" as const)
            : approved === false
              ? ("declined" as const)
              : ("pending" as const)
          : undefined

      return [{
        id,
        name: toolName,
        status: resolveToolStatus({
          stateStatus: typeof state.status === "string" ? state.status : undefined,
          stateError: typeof state.error === "string" ? state.error : undefined,
          metadata,
          context: toolStatusContext(message),
        }),
        input: input ?? undefined,
        output: hasOutput ? (state.output as string) : undefined,
        filePath: filePath || undefined,
        displayName,
        exitCode,
        decision,
      }]
    })
  })

  // Non-task tool calls (for ToolCallGroupCard — task calls shown separately as subtask cards)

  // 用户通过 @ / / 激活的技能:后端在 createUserMessage 时为 user message 注入
  // type="tool" tool="skill" 的 part(source: "user")。assistantParts 不包含 user parts,
  // 需单独从 partStore[messageID] 取,合并到 skillToolCalls 前面展示。
  const userSkillToolCalls = createMemo((): ToolCallInfo[] => {
    const parts = (partStore?.[props.messageID] ?? []) as Array<Record<string, unknown>>
    const skillData = props.skillConfig?.skill
    return parts.flatMap((p, index): ToolCallInfo[] => {
      if (p.type !== "tool" || (p.tool as string | undefined) !== "skill") return []
      const state = (p.state as Record<string, unknown> | undefined) ?? {}
      const input = state.input as { name?: string } | undefined
      const displayName = input?.name
        ? lookupDisplayName(skillData, input.name)
        : undefined
      const id = toolCallIdentity(p, props.messageID, index, (messageID) => partStore?.[messageID])
      return [{
        id,
        name: "skill",
        status: "done" as const,
        input: input ?? undefined,
        output: undefined,
        filePath: undefined,
        displayName,
      }]
    })
  })

  const skillToolCalls = createMemo(() => [
    ...userSkillToolCalls(),
    ...toolCalls().filter((c) => c.name === "skill"),
  ])

  const planReviewCalls = createMemo(() => toolCalls().filter((c) => c.name === "exit_plan_mode"))

  const otherToolCalls = createMemo(() =>
    toolCalls().filter((c) => c.name !== "skill" && c.name !== "exit_plan_mode" && !/task/i.test(c.name))
  )

  const pluginMarketInstallCandidates = createMemo(() =>
    props.onPluginInstall
      ? readPluginMarketInstallCandidates(
          toolCalls().map((call) => ({
            name: call.name,
            done: call.status === "done",
            output: call.output,
          })),
        )
      : [],
  )

  // 父轮次自身是否有可折叠的过程内容（思考、技能调用、非 task 工具）。
  const hasParentProcess = createMemo(
    () => reasoningTexts().length > 0 || skillToolCalls().length > 0 || otherToolCalls().length > 0,
  )

  // 重试、错误、用户确认优先由各自入口展示，运行状态徽标不与之重复。
  const canShowTurnStatus = createMemo(
    () => showGenerating() &&
      errorPresentation() !== "fatal" &&
      errorPresentation() !== "partial" &&
      props.status.type !== "retry" &&
      !waitingForQuestion() &&
      !waitingForPermission() &&
      !isAborted(),
  )

  // 最后一次工具失败且其后没有有效正文时，才视为未解释/未恢复的失败。
  const hasUnresolvedToolError = createMemo(() => {
    if (showGenerating() || isAborted()) return false
    if (
      isCurrentMainTurn() &&
      (props.status.type === "retry" || props.hasQuestionRequest || props.hasPermissionRequest)
    ) {
      return false
    }
    if (errorPresentation() !== "hidden") return false
    return hasUnresolvedToolErrorInParts(assistantParts())
  })

  // 子任务产物去重键：identifier 
  // 纯 identifier 比较会把不同路径的无 id 卡全部碰撞成 "" 吞掉（只留第一条）
  function subtaskArtifactSeen(
    outputs: Array<{ identifier: string; content: string }>,
    identifier: string | undefined,
    content: string,
  ): boolean {
    return outputs.some((e) => (e.identifier || e.content) === (identifier || content))
  }

  // ── NEW: subtask sessions (from Task tool calls) ──
  // P1: 任务结构（key/callID/subSessionID/...）只依赖父轮 task 工具调用。
  // 子会话流式正文不再进入这里，父任务列表与每个任务的稳定对象引用保持不变。
  const subtaskSpecs = createMemo((): SubtaskSpec[] => {
    const candidates: Array<{
      index: number
      message: AssistantMessage
      key: string
      callID: string
      taskDescription: string
      subSessionID?: string
      childMessageID?: string
      state: Record<string, unknown>
      metadata?: Record<string, unknown>
      output: string
      timeStart?: number
      timeEnd?: number
    }> = []
    const seen = new Set<string>()
    for (const { part: raw, message, index } of toolEntries()) {
      const state = raw.state as Record<string, unknown> | undefined
      if (!state) continue
      const input = state.input as Record<string, unknown> | undefined
      const toolName = raw.tool ?? raw.name ?? state.name
      if (typeof toolName !== "string" || !/task/i.test(toolName) || !input) continue

      const metadata = state.metadata as Record<string, unknown> | undefined
      // 不再隐藏 metadata.reused 的历史任务卡：旧会话里被错误跳过的调用也应可见。
      const subSessionID = (metadata?.sessionId as string)
        ?? (typeof state.output === "string" ? (state.output as string).match(/task_id:\s*(\S+)/)?.[1] : undefined)
      const callID = typeof raw.callID === "string" ? raw.callID : ""
      const childMessageID = typeof metadata?.childMessageID === "string" ? metadata.childMessageID : undefined
      const time = state.time as { start?: number; end?: number } | undefined
      const output = typeof state.output === "string" ? (state.output as string) : ""
      const taskDescription =
        typeof input.description === "string" && input.description.trim() ? input.description : language.t("insightTurn.task.subtask")
      const key = callID || `${subSessionID || "task"}:${childMessageID ?? time?.start ?? taskDescription}`
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({
        index,
        message,
        key,
        callID,
        taskDescription,
        subSessionID,
        childMessageID,
        state,
        metadata,
        output,
        timeStart: time?.start,
        timeEnd: time?.end,
      })
    }

    const lastIndexByChild = new Map<string, number>()
    for (const candidate of candidates) {
      if (!candidate.subSessionID) continue
      lastIndexByChild.set(candidate.subSessionID, candidate.index)
    }

    return candidates.map((candidate): SubtaskSpec => {
      const childStatus = candidate.subSessionID
        ? data.store.session_status[candidate.subSessionID]?.type
        : undefined
      return {
        key: candidate.key,
        callID: candidate.callID,
        taskDescription: candidate.taskDescription,
        subSessionID: candidate.subSessionID ?? "",
        childMessageID: candidate.childMessageID,
        status: taskDisplayStatus({
          stateStatus: typeof candidate.state.status === "string" ? candidate.state.status : undefined,
          stateError: typeof candidate.state.error === "string" ? candidate.state.error : undefined,
          metadata: candidate.metadata,
          output: candidate.output,
          context: toolStatusContext(candidate.message, {
            childActive: childStatus === "busy" || childStatus === "retry",
            hasNewerTaskCall:
              !!candidate.subSessionID &&
              (lastIndexByChild.get(candidate.subSessionID) ?? candidate.index) > candidate.index,
          }),
        }),
        output: candidate.output,
        timeStart: candidate.timeStart,
        timeEnd: candidate.timeEnd,
        completedAt: getToolEndTime(candidate.state),
      }
    })
  })

  function subtaskInfoOf(spec: SubtaskSpec): SubtaskInfo {
    const textParts: string[] = []
    const artifactOutputs: SubtaskArtifactOutput[] = []
    const resultContent = taskResultOf(spec.output).content

    if (!spec.subSessionID) {
      // Degraded: subSessionID missing — still show as subtask card
      const parsed = parseAllArtifactsFromText(spec.output)
      for (const a of parsed) {
        if (!subtaskArtifactSeen(artifactOutputs, a.artifactIdentifier, a.content)) {
          artifactOutputs.push({ ...a, identifier: a.artifactIdentifier ?? "" })
        }
      }
      const hasTaskResultWrapper = /<task_result(?:\s+status="[^"]+")?>[\s\S]*?<\/task_result>/.test(spec.output)
      const contentForDisplay = resultContent || (hasTaskResultWrapper ? "" : spec.output)
      const bareKind = artifactOutputs.length === 0 ? bareArtifactKind(contentForDisplay) : undefined
      if (bareKind) {
        artifactOutputs.push({
          identifier: "degraded",
          title: bareKind === "svg" ? "SVG 片段" : language.t("insightTurn.artifact.htmlFragment"),
          content: contentForDisplay.trim(),
          type: bareKind,
        })
      }
      if (!bareKind) {
        const prose = artifactProseText(contentForDisplay)
        if (prose.length > 0) textParts.push(prose)
      }
      return {
        key: spec.key,
        callID: spec.callID,
        taskDescription: spec.taskDescription,
        subSessionID: "",
        childMessageID: spec.childMessageID,
        status: spec.status,
        textParts,
        artifactOutputs,
        childMessages: [],
        childUserMessages: [],
        completedAt: spec.completedAt,
        active: false,
        hasToolError: false,
        hasProcess: false,
        hasReasoning: false,
      }
    }

    if (resultContent.length > 0) {
      const parsedArtifacts = parseAllArtifactsFromText(resultContent)
      for (const a of parsedArtifacts) {
        if (!subtaskArtifactSeen(artifactOutputs, a.artifactIdentifier, a.content)) {
          artifactOutputs.push({ ...a, identifier: a.artifactIdentifier ?? "" })
        }
      }
      const bareKind = artifactOutputs.length === 0 ? bareArtifactKind(resultContent) : undefined
      if (bareKind) {
        artifactOutputs.push({
          identifier: "raw-fragment",
          title: bareKind === "svg" ? "SVG 片段" : language.t("insightTurn.artifact.htmlFragment"),
          content: resultContent.trim(),
          type: bareKind,
        })
      }
      if (!bareKind) {
        const prose = artifactProseText(resultContent)
        if (prose.length > 0) textParts.push(prose)
      }
    }

    const allChildMessages = msgStore?.[spec.subSessionID] ?? []
    const { groups } = groupChildMessagesByTask(
      allChildMessages,
      (messageID) => partStore?.[messageID] ?? [],
    )
    // 新任务按真实 task_call_id 精确切分；标记缺失时用本次 task 创建的 childMessageID 定位；
    // 旧历史两者都没有时再用 task 工具调用时间窗兜底。
    const anchoredMessages = (() => {
      if (!spec.childMessageID) return undefined
      const index = allChildMessages.findIndex((message) => message.id === spec.childMessageID)
      if (index < 0) return undefined
      const next = allChildMessages.findIndex(
        (message, i) =>
          i > index &&
          message.role === "user" &&
          taskCallIdOfParts(partStore?.[message.id] ?? []) !== undefined,
      )
      return allChildMessages.slice(index, next < 0 ? undefined : next)
    })()
    const childMessages =
      (spec.callID ? groups.get(spec.callID) : undefined) ??
      anchoredMessages ??
      messagesInTaskWindow(allChildMessages, spec.timeStart, spec.timeEnd)
    const childUserMessages = selectLogicalUserMessages(
      childMessages.filter((message) => message.role === "user"),
      (messageID) => partStore?.[messageID] ?? [],
    )

    // 子会话运行中且有可内联轮次时，正文/工具/产物由对应的 InsightTurn 自己订阅并渲染；
    // 父卡片只在没有内联轮次、或任务已结束需要汇总产物数量时扫描子会话历史，
    // 避免每次流式 delta 重复解析 30k 正文。
    if (childUserMessages.length === 0 || spec.status !== "running") {
      for (const msg of childMessages) {
        if (msg.role !== "assistant") continue
        const subParts = partStore?.[msg.id] ?? []
        for (const sp of subParts) {
          const spRaw = sp as Record<string, unknown>
          if (spRaw.type === "text" && typeof spRaw.text === "string" && spRaw.text.trim().length > 0) {
            const extra = parseAllArtifactsFromText(spRaw.text)
            for (const a of extra) {
              if (!subtaskArtifactSeen(artifactOutputs, a.artifactIdentifier, a.content)) {
                artifactOutputs.push({ ...a, identifier: a.artifactIdentifier ?? "" })
              }
            }
          }
          if (spRaw.type === "tool") {
            const spState = spRaw.state as Record<string, unknown> | undefined
            const spInputData = spState?.input as Record<string, unknown> | undefined
            if (spInputData) {
              const content = (spInputData.content ?? spInputData.newString) as string | undefined
              if (content && content.length > 20 && /<html|<!doctype|<artifact/i.test(content)) {
                const parsed = parseAllArtifactsFromText(content)
                if (parsed.length > 0) {
                  for (const a of parsed) {
                    if (!subtaskArtifactSeen(artifactOutputs, a.artifactIdentifier, a.content)) {
                      artifactOutputs.push({ ...a, identifier: a.artifactIdentifier ?? "" })
                    }
                  }
                } else if (/<html|<!doctype/i.test(content)) {
                  const filePath = (spInputData.filePath ?? spInputData.path ?? "") as string
                  const id = filePath.split(/[/\\]/).pop()?.replace(/\.html?$/i, "") ?? "component"
                  if (!subtaskArtifactSeen(artifactOutputs, id, content)) {
                    artifactOutputs.push({
                      identifier: id,
                      title: filePath.split(/[/\\]/).pop()?.replace(/\.html?$/i, "") ?? language.t("insightTurn.artifact.htmlFragment"),
                      content,
                      type: "html",
                      filePath: filePath || undefined,
                    })
                  }
                }
              }
            }
          }
        }
      }
    }

    return {
      key: spec.key,
      callID: spec.callID,
      taskDescription: spec.taskDescription,
      subSessionID: spec.subSessionID,
      childMessageID: spec.childMessageID,
      status: spec.status,
      textParts,
      artifactOutputs,
      childMessages,
      childUserMessages,
      completedAt: spec.completedAt,
      active: false,
      hasToolError: false,
      hasProcess: false,
      hasReasoning: false,
    }
  }

  const subtaskSpecByKey = createMemo(() => new Map(subtaskSpecs().map((spec) => [spec.key, spec])))

  // 稳定对象引用 + 独立响应式数据：同一 key 的 task 对象只创建一次，子会话正文 delta
  // 只更新该任务自己的 info memo，<For> 不会因引用变化重挂载任务卡片 / 子 InsightTurn / Markdown。
  const subtaskViews = new Map<string, { info: SubtaskInfo; dispose: () => void }>()
  const subtasks = createMemo((): SubtaskInfo[] => {
    const specs = subtaskSpecs()
    const activeKeys = new Set(specs.map((spec) => spec.key))
    for (const [key, view] of subtaskViews) {
      if (activeKeys.has(key)) continue
      view.dispose()
      subtaskViews.delete(key)
    }
    return specs.map((spec) => {
      const existing = subtaskViews.get(spec.key)
      if (existing) return existing.info
      const view = createRoot((dispose) => {
        const currentSpec = createMemo(() => subtaskSpecByKey().get(spec.key) ?? spec)
        const currentInfo = createMemo(() => subtaskInfoOf(currentSpec()))
        const runtime = createMemo(() =>
          deriveSubtaskRuntime(
            currentInfo(),
            data.store.session_status[currentInfo().subSessionID] ?? { type: "idle" },
            (messageID) => partStore?.[messageID],
            language.t,
          ),
        )
        const info: SubtaskInfo = {
          get key() { return spec.key },
          get callID() { return currentInfo().callID },
          get taskDescription() { return currentInfo().taskDescription },
          get subSessionID() { return currentInfo().subSessionID },
          get childMessageID() { return currentInfo().childMessageID },
          get status() { return currentInfo().status },
          get textParts() { return currentInfo().textParts },
          get artifactOutputs() { return currentInfo().artifactOutputs },
          get childMessages() { return currentInfo().childMessages },
          get childUserMessages() { return currentInfo().childUserMessages },
          get completedAt() { return currentInfo().completedAt },
          get active() { return runtime().active },
          get hasToolError() { return runtime().hasToolError },
          get hasProcess() { return runtime().hasProcess },
          get hasReasoning() { return runtime().hasReasoning },
          get stepLabel() { return runtime().stepLabel },
        }
        return { info, dispose }
      })
      subtaskViews.set(spec.key, view)
      return view.info
    })
  })
  onCleanup(() => {
    for (const view of subtaskViews.values()) view.dispose()
    subtaskViews.clear()
  })

  const subtaskKeys = createMemo(() => subtasks().map((task) => task.key))
  const subtaskMap = createMemo(() => new Map(subtasks().map((task) => [task.key, task])))

  // 单任务时子任务过程由主执行详情直接控制；任务数量增长到多个时，
  // 原任务继承当时已经生效的展开状态，新任务默认收起。
  createEffect(() => {
    const tasks = subtasks()
    if (tasks.length !== 1) return
    setSingleSubtask({
      key: tasks[0].key,
      open: !props.embedded && !!props.collapsibleDetails && detailsExpanded(),
    })
  })

  // 顶层主行需要的聚合状态。子任务流式 delta 只影响状态汇总，不重建任务对象。
  const subtaskProgress = createMemo(() => {
    const items = subtasks().map((task) => ({
      task,
      active: task.active,
      hasToolError: task.hasToolError,
      hasProcess: task.hasProcess,
    }))
    return {
      items,
      activeCount: items.filter((item) => item.task.status === "running" || item.active).length,
      hasRunning: items.some((item) => item.task.status === "running" || item.active),
      hasProcess: items.some((item) => item.hasProcess),
      hasReasoning: items.some((item) => item.task.hasReasoning),
      hasError: items.some((item) => item.task.status === "error" || item.hasToolError),
      hasPartial: items.some((item) => item.task.status === "partial"),
      hasUnknown: items.some((item) => item.task.status === "unknown"),
      hasInterrupted: items.some((item) => item.task.status === "interrupted"),
      hasCancelled: items.some((item) => item.task.status === "cancelled"),
    }
  })

  // 父子都有思考时给父轮次一个归属标题；只有一段思考时沿用通用标题。
  const reasoningTitle = createMemo(
    () =>
      props.reasoningLabel ??
      (subtaskProgress().hasReasoning
        ? language.t("insightTurn.thinkingProcess.main")
        : language.t("insightTurn.thinkingProcess")),
  )

  const hasActiveSubtask = createMemo(() => subtaskProgress().hasRunning)
  const showTurnProgressEntry = createMemo(
    () => !!props.collapsibleDetails && !props.embedded && (hasParentProcess() || subtasks().length > 0),
  )
  const canExpandTurnDetails = createMemo(
    () => hasParentProcess() || subtaskProgress().hasProcess,
  )

  const turnProgress = createMemo(() => {
    const progress = subtaskProgress()
    const waiting = waitingForQuestion() || waitingForPermission()
    const recovering =
      isCurrentMainTurn() && (isRecoveryContinuing(props.status) || props.status.type === "retry")
    // 当前轮次的致命/未解释错误优先；历史子任务的失败不压过当前运行状态。
    const currentError = errorPresentation() === "fatal" || hasUnresolvedToolError()
    const partial = errorPresentation() === "partial" || progress.hasPartial
    const unknown = progress.hasUnknown
    const interrupted = progress.hasInterrupted
    const cancelled = progress.hasCancelled || isAborted()
    const running = showGenerating() || progress.hasRunning
    const primary = waiting
      ? "waiting"
      : recovering
        ? "recovering"
        : currentError
          ? "error"
          : running
            ? "running"
            : progress.hasError
              ? "error"
              : partial
                ? "partial"
                : unknown
                  ? "unknown"
                  : interrupted
                    ? "interrupted"
                    : cancelled
                      ? "cancelled"
                      : "done"
    const single = subtasks().length === 1 ? subtasks()[0] : undefined
    const label =
      single && primary !== "done"
        ? progressTaskLabel(single.taskDescription, language.t)
        : progress.activeCount > 0 && subtasks().length > 1
          ? `正在处理 ${progress.activeCount} 项任务`
          : "执行详情"
    const statusLabel =
      primary === "waiting"
        ? waitingForQuestion()
          ? "等待确认"
          : "等待授权"
        : primary === "recovering"
          ? "正在继续生成"
          : primary === "error"
            ? "存在异常"
            : primary === "partial"
              ? "部分完成"
              : primary === "unknown"
                ? "状态未知"
                : primary === "interrupted"
                  ? "已中断"
                  : primary === "cancelled"
                    ? "已中止"
                    : primary === "running"
                      ? subtasks().length === 0
                        ? deriveStatusLabel(assistantParts(), language.t)
                        : "运行中"
                      : undefined
    const tone: ProgressTone | undefined =
      primary === "waiting" || primary === "partial"
        ? "warning"
        : primary === "error"
          ? "danger"
          : primary === "unknown" || primary === "interrupted" || primary === "cancelled"
            ? "muted"
            : primary === "running" || primary === "recovering"
              ? "running"
              : undefined
    // 单个运行中子任务才展示其具体阶段；多个并行任务使用聚合进度，避免
    // 把第一个子任务的状态误当成全部任务的状态。
    const activeTasks = subtasks().filter((task) => task.status === "running" || task.active)
    const activeStep =
      activeTasks.length === 1
        ? (() => {
            const step = activeTasks[0].stepLabel
            return step === language.t("insightTurn.status.tool") ||
              step === language.t("insightTurn.status.deepThinking") ||
              step === language.t("insightTurn.status.generating")
              ? step
              : undefined
          })()
        : undefined
    const stepCandidate =
      primary === "running"
        ? activeStep ?? (showGenerating() ? deriveStatusLabel(assistantParts(), language.t) : undefined)
        : undefined
    const stepLabel = stepCandidate && stepCandidate !== statusLabel ? stepCandidate : undefined
    const elapsedText =
      primary === "running" || primary === "recovering" ? props.elapsedText : undefined
    return { primary, label, statusLabel, tone, stepLabel, elapsedText, activeCount: progress.activeCount }
  })

  const showTurnProgressRow = createMemo(
    () => showTurnProgressEntry() && (canExpandTurnDetails() || turnProgress().primary !== "done"),
  )

  // ── NEW: prose text (stripped of artifacts, using parser for partial-tag safety) ──
  const proseText = createMemo(() => {
    // 按恢复段收集最终正文：手动继续生成前后两段都会保留，工具调用前的过程说明、
    // 自动压缩摘要、reasoning 与 synthetic/ignored 文本不进入最终回复。
    const raw = collectRecoveryReplyText(
      assistantSegments(),
      (messageID) => partStore?.[messageID] ?? [],
    )
    if (!raw) return ""
    // pattern 模式结构化标签 <pattern-match> / <module-list> 的 JSON 由
    // pattern-sub-scanner 解析用于 IntentConfirmCard，不应作为 prose 显示。
    // agent 仅输出标签时，输出一段引导文字，类似进入策略模式时的文字回复。
    const hasPatternMatch = /<pattern-match[^>]*>[\s\S]*?<\/pattern-match>/i.test(raw)
    const hasModuleList = /<module-list[^>]*>[\s\S]*?<\/module-list>/i.test(raw)
    const cleaned = raw
      .replace(/<pattern-match[^>]*>[\s\S]*?<\/pattern-match>/gi, "")
      .replace(/<module-list[^>]*>[\s\S]*?<\/module-list>/gi, "")
      .replace(/<pattern-match[^>]*>[\s\S]*$/gi, "")
      .replace(/<module-list[^>]*>[\s\S]*$/gi, "")
    const parser = createArtifactParser()
    let prose = ""
    for (const ev of parser.feed(cleaned)) {
      if (ev.type === "text") prose += ev.delta
    }
    // 流式过程中保留尾部缓冲，避免残缺的 <artifact 前缀闪现；消息/会话已结束
    // 时再显式收紧一次，释放完整的普通 Markdown 代码块或中断后的可见正文。
    const final =
      !isLatestTurn() || !props.active || typeof assistantMsgs().at(-1)?.time?.completed === "number"
    if (final) {
      for (const ev of parser.finish()) {
        if (ev.type === "text") prose += ev.delta
      }
    }
    prose = prose.trim()
    // ict_pattern agent：标签内容由 scanner 解析，prose 只输出引导提示语；
    // 标签外的额外文字（含弱模型未按格式输出的纯文字）归入 reasoningTexts
    if (isPatternAgentTurn()) {
      if (hasModuleList) return language.t("insightTurn.moduleList")
      if (hasPatternMatch) return language.t("insightTurn.patternMatch")
      return ""
    }
    if (prose) return prose
    if (hasModuleList) return language.t("insightTurn.moduleList")
    if (hasPatternMatch) return language.t("insightTurn.patternMatch")
    return ""
  })

  // 子任务展开状态只由用户手动切换，不再根据父总结或运行状态自动改写。

  // ── NEW: prose segments (split on <question-form> blocks) ──
  const proseSegments = createMemo(() => {
    const text = proseText()
    if (!text) return []
    return splitOnQuestionForms(text)
  })

  // ── NEW: detect if form already submitted (scan subsequent user messages for submit marker) ──
  const formSubmitted = createMemo(() => {
    const messages = orderedMessages()
    const currentIndex = messages.findIndex((m) => m.id === props.messageID)
    if (currentIndex === -1) return false

    // Check subsequent messages (after current user message)
    const subsequentMessages = messages.slice(currentIndex + 1)
    for (const msg of subsequentMessages) {
      if (msg.role !== "user") continue
      const parts = partStore?.[msg.id] ?? []
      const textPart = parts.find((p) => p.type === "text")
      const text = textPart?.text ?? ""
      if (text.includes("[快速简报]") || text.includes("[form answers —")) {
        return true
      }
    }
    return false
  })

  // Notify parent when subtasks with valid session IDs appear.
  // 去重：父轮工具状态更新时不再重复调用 ensureChildSession / setChildSessionIDs。
  let notifiedChildTurn = ""
  const notifiedChildSessions = new Set<string>()
  createEffect(() => {
    const turn = `${props.sessionID}:${props.messageID}`
    if (turn !== notifiedChildTurn) {
      notifiedChildTurn = turn
      notifiedChildSessions.clear()
    }
    for (const t of subtasks()) {
      if (!t.subSessionID || notifiedChildSessions.has(t.subSessionID)) continue
      notifiedChildSessions.add(t.subSessionID)
      props.onChildSession?.(t.subSessionID)
    }
  })
  onCleanup(() => notifiedChildSessions.clear())

  // ── NEW: streaming artifacts (live preview during generation, multiple) ──
  const streamingArtifacts = createMemo((): OutputCard[] => {
    if (!showGenerating()) return []
    const parts = assistantParts()
    const textPart = [...parts]
      .reverse()
      .find((p) => p.type === "text") as { type: "text"; text?: string } | undefined
    if (!textPart?.text) return []

    const text = textPart.text
    const ts = props.status.type !== "idle" ? new Date(0) : new Date()

    // Use regex scan to find ALL artifact headers (completed + in-progress)
    const headers = scanArtifactHeaders(text)
    if (headers.length === 0) return []

    // Also get completed artifacts with full content.
    // 流式占位只与已识别类型对齐，未识别类型的降级文本卡在完成态才出现，
    // 否则会打乱 matchStreamingArtifacts 的文档序双指针对齐。
    const completed = parseAllArtifactsFromText(text, { includeFallback: false })
    const matched = matchStreamingArtifacts(headers, completed)

    const cards: OutputCard[] = headers.map((h, i) => {
      const done = matched[i]
      if (done) {
        return {
          ...done,
          id: `streaming-${props.messageID}-${i}`,
          createdAt: ts,
        }
      }
      // In-progress: show placeholder
      return {
        id: `streaming-partial-${props.messageID}-${i}`,
        title: h.title,
        type: h.type,
        content: "",
        artifactIdentifier: h.identifier || undefined,
        createdAt: ts,
      }
    })
    // 模型对同一路径重复输出 link artifact（edit 后必须输出 + 最终回复集中输出）
    // 时即时收敛，流式→完成卡数不突变
    return dedupeArtifactCards(cards)
  })

  // Stable flag: once artifact detected during generation, don't flicker back
  const [hasSeenCount, setHasSeenCount] = createSignal(0)
  const [lastSeenCards, setLastSeenCards] = createSignal<OutputCard[]>([])

  // 切换 session/message 时清空 local state。
  // <Show> 包裹的 InsightTurn 在 userMessages().length > 0 保持 truthy 时会被复用,
  // 不重置 local state 会导致 B session 的 streaming cards 泄漏到 A session 的视图。
  createEffect(on(() => [props.sessionID, props.messageID] as const, () => {
    setHasSeenCount(0)
    setLastSeenCards([])
  }, { defer: true }))

  // Track whether we've seen artifacts during streaming (effect, not memo)
  // Fix 5: 不在 showGenerating() flip 时重置缓存。
  // session.status 翻 busy→idle→busy 时 showGenerating() 会瞬变 false,
  // 原逻辑会清空 hasSeenCount/lastSeenCards 导致 stableStreamingCards 返回 []
  // 出现内容闪烁。重置职责已由上方 session/message 切换 effect 覆盖。
  createEffect(() => {
    if (!showGenerating()) return
    const cards = streamingArtifacts()
    if (cards.length > 0) {
      setHasSeenCount(cards.length)
      setLastSeenCards(cards)
    }
  })

  const stableStreamingCards = createMemo((): OutputCard[] => {
    if (!showGenerating()) return []
    const live = streamingArtifacts()
    if (live.length > 0) return live
    return hasSeenCount() > 0 ? lastSeenCards() : []
  })

  // 子会话 turn 内联渲染时自带 WaitingPill/流式卡片，本 turn（路由/主会话）再显示
  // WaitingPill 会出现两块「生成中」指示。msgStore 尚无子会话消息（sync 未完成或
  // 失败）时保留本 turn 指示，保证任何时刻都有状态反馈。
  const childTurnActive = createMemo(() =>
    subtasks().some(
      (t) => t.status === "running" && t.subSessionID && t.childMessages.length > 0,
    ),
  )

  // 状态唯一化：embedded 子轮次不显示自己的 WaitingPill；启用折叠的主会话在
  // 有活跃子任务或主行存在时也不再显示 WaitingPill。
  const suppressTurnPill = createMemo(() => {
    if (props.embedded) return true
    if (props.collapsibleDetails) return hasActiveSubtask() || showTurnProgressRow()
    return childTurnActive()
  })

  // ── NEW: produced files ──
  // A file this turn created through a tool other than write/edit — bash, for one —
  // is a produced file too, and only the per-turn workspace summary knows about it.
  const runtimeComposition = optionalRuntimeComposition()
  const [turnChangedFiles, { refetch: refetchTurnChangedFiles }] = createResource(
    // The summaries arrive while the turn runs, so the read repeats when the
    // turn's assistant rows grow or the session status changes.
    () => [props.sessionID, props.status?.type, assistantSegments().flat().length] as const,
    async ([sessionID]) => {
      if (!runtimeComposition?.workspaceChanges) return [] as string[]
      const read = async () => {
        const result = await runtimeComposition.workspaceChanges(sessionID).catch(() => undefined)
        const origins = (await runtimeComposition.fileOrigins?.(sessionID).catch(() => undefined))?.origins
        return {
          paths: (result?.available ? result.changes : [])
            .flatMap((change) => change.summary?.files ?? [])
            .filter((file) => file.added > 0)
            .map((file) => file.path),
          origins,
        }
      }
      // DSH appends the summary at `turn/end` and the runtime may still be
      // attaching after a restart, so an early read can answer empty; a second
      // read after a pause, and one more once the turn has settled, cover both.
      let data = await read()
      if (data.paths.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1_500))
        data = await read()
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      const settled = await read()
      const paths = [...new Set([...data.paths, ...settled.paths])]
      const origins = settled.origins ?? data.origins
      // DSH summarizes a whole DSH turn and splices every queued prompt into
      // it, so neither the turn number nor the event sequence separates one
      // product turn from the next. The file's own modification time does:
      // it falls between the user message that opened this turn and the one
      // that opened the next.
      if (!origins || Object.keys(origins).length === 0) return paths
      const ordered = orderedMessages()
      const index = ordered.findIndex((message) => message.id === props.messageID)
      const before = index === -1 ? ordered : ordered.slice(0, index + 1)
      const owner = before.filter((message) => message.role === "user").at(-1)
      const next = ordered.slice(index + 1).find((message) => message.role === "user")
      const start = owner?.time?.created ?? 0
      const end = next?.time?.created ?? Number.POSITIVE_INFINITY
      return paths.filter((path) => {
        const written = origins[path]
        return written !== undefined && written >= start && written < end
      })
    },
  )

  // DSH appends `workspace/changes` at `turn/end`, after the assistant message
  // that ends the turn, so one delayed read once the turn goes idle catches it.
  createEffect(() => {
    if (props.status?.type !== "idle") return
    const timer = setTimeout(() => refetchTurnChangedFiles(), 1200)
    onCleanup(() => clearTimeout(timer))
  })

  const producedFiles = createMemo(() => {
    const calls = toolCalls()
    const fromTools = calls
      .filter((c) =>
        (c.name.toLowerCase().includes("write") || c.name.toLowerCase().includes("edit"))
        && c.filePath && c.status === "done")
      .map((c) => ({ path: c.filePath!, name: c.filePath!.split(/[/\\]/).pop()! }))
    const fromChanges = (turnChangedFiles() ?? []).map((path) => ({ path, name: path.split(/[/\\]/).pop()! }))
    const all = [...fromTools, ...fromChanges]
    // A tool path is absolute and a summary path is relative to the workspace,
    // so the same file must be recognised by suffix.
    const same = (a: string, b: string) => a === b || a.endsWith("/" + b) || b.endsWith("/" + a)
    return all.filter((f, i, arr) => arr.findIndex((x) => same(x.path, f.path)) === i)
  })

  // 回退面板只在用户点开时才需要产物清单。这里先算成一个稳定字符串，
  // 避免 session 列表/元数据的每次刷新都让下面的重解析 memo 重新执行。
  const revertMessageID = createMemo(() =>
    (data.store.session as Array<{ id: string; revert?: { messageID: string } }> | undefined)
      ?.find((s) => s.id === props.sessionID)?.revert?.messageID,
  )

  // 回退面板的产物列表：此消息之后（含后续轮次与子任务子会话）write/edit 工具写入的文件 + <artifact> 标签落盘的产物，
  const revertArtifacts = createMemo((): Array<{ path: string; created: boolean }> => {
    if (!props.onRevertToMessage || !props.revertPanelOpen) return []
    const messages = orderedMessages()
    const revertID = revertMessageID()
    const live = revertID ? messages.filter((m) => m.id < revertID) : messages
    const idx = live.findIndex((m) => m.id === props.messageID)
    if (idx === -1) return []
    const opts = { sessionId: props.sessionID, projectDir: props.projectDir, kind: workspaceKind() }
    const beforeParts: RevertDraftPart[] = []
    for (let i = 0; i < idx; i++) {
      beforeParts.push(...((partStore?.[live[i].id] ?? []) as RevertDraftPart[]))
    }
    const parts: RevertDraftPart[] = []
    for (let i = idx + 1; i < live.length; i++) {
      parts.push(...((partStore?.[live[i].id] ?? []) as RevertDraftPart[]))
    }
    // 主会话 turn：回退同样作用于子任务子会话（executeRevert 同口径），
    // 子会话消息 id 与主会话 ULID 时序可比，回退点前后的落盘文件分别计入证据与待回退清单
    if (props.mainSessionID && props.sessionID === props.mainSessionID && props.childSessionIDs?.length) {
      for (const childId of props.childSessionIDs) {
        const childMsgs = msgStore?.[childId] ?? []
        const liveChild = revertID ? childMsgs.filter((m) => m.id < revertID) : childMsgs
        for (const m of liveChild) {
          const childParts = (partStore?.[m.id] ?? []) as RevertDraftPart[]
          if (m.id > props.messageID) parts.push(...childParts)
          else beforeParts.push(...childParts)
        }
      }
    }
    const existedBefore = new Set(collectRevertedFiles(beforeParts, opts).map((p) => p.replace(/\\/g, "/")))
    return collectRevertedFiles(parts, opts)
      .filter((path) => /\.html?$/i.test(path.replace(/\\/g, "/")))
      .map((path) => ({
        path,
        created: !existedBefore.has(path.replace(/\\/g, "/")),
      }))
  })

  const [revertPending, setRevertPending] = createSignal(false)
  const handleRevertConfirm = async () => {
    if (revertPending()) return
    setRevertPending(true)
    try {
      await props.onRevertToMessage?.()
    } finally {
      setRevertPending(false)
    }
  }

  const [continuePending, setContinuePending] = createSignal(false)
  const handleContinueConfirm = async () => {
    if (continuePending()) return
    setContinuePending(true)
    try {
      await props.onContinueFromMessage?.()
    } finally {
      setContinuePending(false)
    }
  }


  const [copied, setCopied] = createSignal(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (copyTimer) clearTimeout(copyTimer)
  })
  const handleCopyMessage = async () => {
    const parts = (partStore?.[props.messageID] ?? []) as RevertDraftPart[]
    const { html, text } = revertDocToClipboard(
      buildRevertDraft(parts, revertSkillsFromConfig(props.skillConfig)).docJSON,
    )
    try {
      await writeRichClipboard(html, text)
      setCopied(true)
      if (copyTimer) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.warn("[octo:make] copy message failed", err)
    }
  }

  // 复制回复结论文本
  const replyCopyable = createMemo(() => !showGenerating() && proseText().length > 0)
  const [replyCopied, setReplyCopied] = createSignal(false)
  let replyCopyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (replyCopyTimer) clearTimeout(replyCopyTimer)
  })
  const handleCopyReply = async () => {
    const text = proseText()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setReplyCopied(true)
      if (replyCopyTimer) clearTimeout(replyCopyTimer)
      replyCopyTimer = setTimeout(() => setReplyCopied(false), 2000)
    } catch (err) {
      console.warn("[octo:make] copy reply failed", err)
    }
  }

  // 重新生成
  const regeneratable = createMemo(
    () => !showGenerating() && !!props.canRevert && !!props.onRegenerateMessage && !!props.showRegenerate,
  )
  const [regenPending, setRegenPending] = createSignal(false)
  const handleRegenerate = async () => {
    if (regenPending()) return
    setRegenPending(true)
    try {
      await props.onRegenerateMessage?.()
    } finally {
      setRegenPending(false)
    }
  }

  // 在新对话中继续(fork 分支):任何已完成回复可用,分支点 = 本回复所属 turn
  const branchable = createMemo(() => !showGenerating() && !!props.onBranchMessage)
  const [branchPending, setBranchPending] = createSignal(false)
  const handleBranch = async () => {
    if (branchPending()) return
    setBranchPending(true)
    try {
      await props.onBranchMessage?.()
    } finally {
      setBranchPending(false)
    }
  }

  // ── output cards (final, after generation, multiple) ──
  // 只有 <artifact> 标签才会生成卡片
  const outputCards = createMemo((): OutputCard[] => {
    if (isAborted()) return []
    
    const parts = assistantParts()
    if (parts.length === 0 && !showGenerating()) return []
    if (showGenerating()) return []

    function maybeRepair(card: OutputCard): OutputCard {
      if (card.type !== "html" || !isTruncatedHtml(card.content)) return card
      return { ...card, content: repairTruncatedHtml(card.content), truncated: true }
    }

    // 扫描所有 text part 找 artifact 标签
    const allTextParts = parts.filter((p) => p.type === "text") as Array<{ type: "text"; text?: string }>

    for (const textPart of [...allTextParts].reverse()) {
      if (typeof textPart.text !== "string") continue
      const text = textPart.text.trim()
      if (text.length === 0) continue
      const artifacts = parseAllArtifactsFromText(text)
      if (artifacts.length > 0) {
        const ts = getTextPartTime(textPart as Record<string, unknown>)
        // 同 identifier 迭代重发 / 同路径 link 重复输出 → 去重保留最后一次
        return dedupeArtifactCards(artifacts).map((a, i) => ({
          ...a,
          id: `card-${props.messageID}-artifact-${i}`,
          createdAt: new Date(ts),
        }))
      }
    }

    return []
  })

  // ── fastui 预览卡片补位(SPEC-DES-008 §3.8)──────────────────────────
  // 模型直接改了 fastui 工程里的 .vue,却没有输出 fastui:// 卡片(跳过了 verify,或者连文件卡片的标签
  // 都没写对 —— 内网实测 DeepSeek 把 <artifact> 写成了它自己的工具标记)。所以**不从模型的文本里找**,
  // 而是看这一轮实际执行成功的 write / edit(结构化的工具调用,即「涉及文件」那份清单),外加文件卡片。
  // 文件属于某个 fastui 工程,就在卡片列表后面另补一张按工程打开的预览卡片;文件卡片照旧。
  // 判定在主进程:往上找工程标记,并按卡片的查找顺序反查同一个工程,对不上就不补。
  // 补出来的卡片只用于展示,不进自动保存与产物打点。
  const [fastuiExtraCards, setFastuiExtraCards] = createSignal<OutputCard[]>([])
  let fastuiExtraGen = 0
  createEffect(
    on([outputCards, producedFiles, showGenerating], ([cards, files, generating]) => {
      const gen = ++fastuiExtraGen
      const dir = props.projectDir
      // 中断的一轮与产物卡片同样处理:不出卡片
      if (!dir || generating || isAborted()) {
        setFastuiExtraCards([])
        return
      }
      const present = new Set(cards.map((c) => (c.type === "link" ? parseFastuiPreview(c.content) : null)).filter(Boolean))
      // 文件卡片只看磁盘路径:fastui:// 与 http(s) 等带协议的链接不是文件
      const linkPaths = cards
        .filter((c) => c.type === "link" && !/^[a-z][a-z0-9+.-]*:\/\//i.test(c.content.trim()))
        .map((c) => c.content)
      const paths = [...new Set([...files.map((f) => f.path), ...linkPaths].map((p) => absoluteLinkPath(p, dir)))]
      if (paths.length === 0) {
        setFastuiExtraCards([])
        return
      }
      const last = assistantMsgs().at(-1)?.time as { created?: number; completed?: number } | undefined
      const createdAt = cards[0]?.createdAt ?? new Date(last?.completed ?? last?.created ?? Date.now())
      const target = { workspaceDir: dir, sessionId: props.sessionID }
      void Promise.all(paths.map((p) => fastuiProjectOfFile(target, p))).then((names) => {
        if (gen !== fastuiExtraGen) return
        const extra: OutputCard[] = []
        for (const name of names) {
          if (!name || present.has(name)) continue
          present.add(name)
          extra.push({ id: `card-${props.messageID}-fastui-${name}`, title: name, type: "link", content: fastuiPreviewUrl(name), createdAt })
        }
        setFastuiExtraCards(extra)
      })
    }),
  )
  const displayCards = createMemo(() => [...outputCards(), ...fastuiExtraCards()])

  const noticeStages = new Set<string>()
  type ChildMessages = ReturnType<NonNullable<typeof props.fastuiNotification>["messages"]>
  const childRequests = new Map<string, ChildMessages>()
  createEffect(() => {
    const notification = props.fastuiNotification
    const sessionID = props.sessionID
    const messageID = props.messageID
    const workspaceDir = props.projectDir
    const turn = `${sessionID}:${messageID}`
    const log = (stage: string) => {
      const key = messageID + stage
      if (noticeStages.has(key)) return
      noticeStages.add(key)
      octoInfo("[Design 交付通知]", turn, stage)
    }
    if (!notification) return log("01 跳过：未绑定通知回调")
    if (sessionID !== props.mainSessionID) return log("01 子会话由主轮汇总")
    const last = assistantMsgs().at(-1)
    if (props.active) {
      if (isLatestTurn()) log("01 等待对话结束")
      return
    }
    if (!last?.time.completed || last.time.completed < notification.since) {
      if (isLatestTurn()) log(last?.time.completed ? "01 跳过：完成时间早于页面打开时间" : "01 等待回复完成时间")
      return
    }
    log("01 主轮已结束，finish=" + last.finish)
    if (isCompactionTurn()) return log("02 跳过压缩")
    if (isReplayTurn()) return log("02 跳过回放")
    if (isAborted()) return log("02 用户中止")
    if (assistantError()) return log("02 助手回复异常")
    if (!notification.enabled()) return log("02 跳过：云同步&推送已关闭")
    if (!workspaceDir) return log("02 跳过：缺少工作区")
    if (last.finish !== "stop" && last.finish !== "end_turn") return log("02 跳过：结束状态：" + last.finish)
    if (outputCards().some((card) => card.type === "html")) return log("02 跳过：走 HTML 归档")
    const findProject = getDesktopApi()?.fastuiProjectOf
    if (!findProject) return log("02 跳过：桌面工程识别接口不可用")

    const startedAt = msgStore?.[sessionID]?.find((message) => message.id === messageID)?.time.created
    if (startedAt === undefined) return log("02 跳过：缺少用户消息时间")
    // 前置去重:已报告过的轮次直接跳过(切入 session 重挂时不再跑 collect/parse 重活)
    if (notification.reported?.(turn)) return log("07 跳过：本轮已提交(前置去重)")
    const childIDs = new Set(subtasks().filter((task) => task.status === "done" && task.subSessionID).map((task) => task.subSessionID))
    const completed = last.time.completed
    const baseline = isLatestTurn() ? notification.baseline(messageID) : undefined
    log("02 前置检查通过，已完成子任务数=" + childIDs.size)
    let current = true
    onCleanup(() => { current = false })

    const deferNotice = (fn: () => void) => {
      if (typeof requestIdleCallback === "function") {
        const idleId = requestIdleCallback(() => { if (current) fn() })
        onCleanup(() => cancelIdleCallback(idleId))
      } else {
        const timerId = setTimeout(() => { if (current) fn() }, 0)
        onCleanup(() => clearTimeout(timerId))
      }
    }

    deferNotice(() => {
      const rootParts: TurnPart[] = [...(partStore?.[messageID] ?? []), ...assistantParts()]
      const children = [...childIDs].map(id => ({
        id,
        cached: (msgStore?.[id] ?? []).map(info => ({ info, parts: [...(partStore?.[info.id] ?? [])] })),
      }))
      log("02 开始 collect(空闲)")

    const collect = (id: string, records: TurnPart[]) => {
      const previews = new Set<string>()
      const parts = records.map(part => {
        const output = part.type === "text" ? part.text : part.state?.status === "completed" ? part.state.output : ""
        if (output?.includes("fastui://")) {
          for (const card of parseAllArtifactsFromText(output)) {
            const name = parseFastuiPreview(card.content)
            if (name) previews.add(name)
          }
        }
        const inner = unwrapMetaTool(part.tool ?? "", part.state?.input)
        if (!inner || !part.state) return part
        log("03 展开 execute_tool：" + inner.tool)
        return { ...part, tool: inner.tool, state: { ...part.state, input: inner.input } }
      })
      return { sessionID: id, parts, previews: [...previews] }
    }
    const root = collect(sessionID, rootParts)
    void (async () => {
      const tasks = await Promise.all(children.map(async ({ id, cached }) => {
        const requestKey = turn + ":" + completed + ":" + id
        const request = childRequests.get(requestKey) ?? notification.messages(id)
        childRequests.set(requestKey, request)
        const remote = await request.catch(() => {
          childRequests.delete(requestKey)
          log("02 子任务补拉失败，使用缓存：" + id)
          return []
        })
        const messages = [...cached, ...remote]
        const users = new Set(messages.filter(({ info }) => info.role === "user" &&
          info.time.created >= startedAt && info.time.created <= completed).map(({ info }) => info.id))
        const merged = new Map<string, TurnPart>()
        for (const { info, parts } of messages) {
          const parent = "parentID" in info ? info.parentID : undefined
          const inTurn = parent && users.size > 0
            ? users.has(parent)
            : info.time.created >= startedAt && info.time.created <= completed
          if (!inTurn) continue
          parts.forEach((part: TurnPart, index) => merged.set(part.id ?? info.id + ":" + index, part))
        }
        log(`02 子任务 ${id} 缓存消息=${cached.length} 补拉消息=${remote.length} 本轮记录=${merged.size}`)
        return collect(id, [...merged.values()])
      }))
      if (!current) return
      if (tasks.some(child => child.parts.some(part => part.type === "text" && part.text &&
        parseAllArtifactsFromText(part.text).some(card => card.type === "html")))) {
        log("02 跳过：子任务走 HTML 归档")
        return
      }
      const sessions = [root, ...tasks]
      log(sessions.some(usedDeliverySkill) ? "03 目标技能调用成功" : "03 未找到成功调用，检查已有工程归属")
      const snapshot = getDesktopApi()?.fastuiSourceSnapshot
      return fastuiDeliveryNotice({
        log, sessionID, messageID, workspaceDir, sessions,
        baseline,
        snapshot: snapshot && ((sessionId, name) => snapshot({ workspaceDir, sessionId, name })),
        resolveProject: async (ownerSessionID, filePath) => {
          const result = await findProject({ workspaceDir, sessionId: ownerSessionID, filePath })
          if (result.ok) return result
          if (ownerSessionID === sessionID) return
          log("05 子任务未定位到工程，改查主会话")
          const root = await findProject({ workspaceDir, sessionId: sessionID, filePath })
          if (root.ok) return root
        },
      })
    })().then((notice) => {
      if (!current) return log("06 本次检查已失效：轮次数据更新或组件卸载")
      if (!notice) {
        // 终态:无工程变更。轮次已完成、内容不可变,结论恒定——标记后重挂不再重跑管道
        notification.mark?.(turn)
        return log("06 跳过：未识别到目标工程源码变更")
      }
      log("06 工程判定通过，工程数=" + notice.projects.length)
      notification.send(sessionID, notice.key)
      // 终态:已发起推送(send 内部有 in-flight/已提交去重)。标记防重挂重跑
      notification.mark?.(turn)
    }).catch(() => octoWarn("[Design 交付通知]", turn, "05 工程查询或通知回调异常"))
    }) // deferNotice end
  })

  // 自动保存 artifact 到磁盘（生成时立即触发，不等待用户点击）
  createEffect(() => {
    const cards = outputCards()
    if (!props.projectDir) return
    
    for (const card of cards) {
      if (card.filePath && card.filePath.includes(".octo/artifacts")) continue
      const key = card.id
      if (autoSavedArtifacts.has(key)) continue

      if (!SAVEABLE_ARTIFACT_TYPES.includes(card.type)) continue

      autoSavedArtifacts.add(key)

      autoSaveArtifact(props.mainSessionID ?? props.sessionID, card, props.projectDir!, workspaceKind()).then((filePath) => {
        // 创建与 skip-existing 都返回路径：经伪 tab 补 init 基线（已有历史则内部跳过），
        // 使产物版本体系不依赖 tab 打开（回退恢复/删除需要）
        if (filePath === undefined) autoSavedArtifacts.delete(key)
        if (filePath) {
          props.onArtifactSaved?.(filePath)
          // html 产物触发自动归档
          if (card.type === "html") props.onHtmlArtifactSaved?.(card, filePath, props.sessionID)
        }
        props.onFilesRefresh?.()
      }).catch(err => {
        autoSavedArtifacts.delete(key)
        console.error("[InsightTurn] autoSave failed:", err, "card:", card.id)
      })
    }
  })

  // link 卡片 gts/gts-ep 监听：卡片名（extractLinkTitle 从 content 派生，"a.gts.html"
  // → "a.gts"）以 .gts/.gts-ep 结尾时，把指向的本地 html 文件归档——legacy subtype
  // 排除规则的专门例外（仅此入口，write/edit 路径的 gts 仍排除）。卡片物化（轮次完成、
  // 非 aborted）时触发；重挂载重物化同 normal 历史追归档自愈（内容哈希去重防重传）。
  // URL 链接（http/fastui:// 等）跳过；内存级 autoSavedArtifacts（gtslink: 前缀）防同
  // 运行期重触发。
  createEffect(() => {
    if (!props.projectDir) return
    for (const card of outputCards()) {
      if (card.type !== "link") continue
      if (!/\.(gts-ep|gts)$/i.test(card.title)) continue
      const raw = card.content.trim()
      if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) continue
      const key = `gtslink:${card.id}`
      if (autoSavedArtifacts.has(key)) continue
      autoSavedArtifacts.add(key)
      props.onGtsLinkArtifact?.(raw, props.sessionID)
    }
  })

  // link 卡片 .page 监听：卡片名（extractLinkTitle 从 content 派生，"index.page.html"
  // → "index.page"）以 .page 结尾时归档 page 产物 ZIP——legacy subtype 排除规则的\
  // 非磁盘 html 打包，不依赖 projectDir）。卡片物化（轮次完成、非 aborted）时触发；
  // 重挂载/刷新后重物化自愈（内容哈希去重防重传）。URL 链接（http/fastui:// 等）
  // 跳过；内存级 autoSavedArtifacts（pagelink: 前缀）防同运行期重触发。
  createEffect(() => {
    for (const card of outputCards()) {
      if (card.type !== "link") continue
      if (!/\.page$/i.test(card.title)) continue
      const raw = card.content.trim()
      if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) continue
      const key = `pagelink:${card.id}`
      if (autoSavedArtifacts.has(key)) continue
      autoSavedArtifacts.add(key)
      props.onPageLinkArtifact?.(raw, props.mainSessionID ?? props.sessionID)
    }
  })

  // 对话生成产物打点：每轮产物最终物化时上报一次（localStorage 去重，跨重启不重报）
  // 不沿用自动保存的 projectDir 门控 / saveable-type 白名单，覆盖全部卡片类型
  createEffect(() => {
    for (const card of outputCards()) {
      if (artifactTrackReported.has(card.id)) continue
      artifactTrackReported.add(card.id)
      tracker.interaction({
        module: "design",
        name: "artifact-generated",
        extend: JSON.stringify({
          type: card.type,
          subtype: card.subtype,
          artifactKind: card.artifactKind,
          truncated: card.truncated ?? false,
        }),
      })
    }
  })

  // 父轮次最终正文：始终排在执行过程和产物卡片之前，避免正文落在产物卡片下方。
  const renderParentProse = () => (
    <Show when={proseSegments().length > 0}>
      <div
        class="px-4"
        style={{
          color: "#191919",
          "font-size": "14px",
          "line-height": "22px",
          "user-select": "text",
        }}
      >
        <Index each={proseSegments()}>
          {(seg, segIndex) => {
            const text = createMemo(() => {
              const s = seg()
              return s.kind === "text" ? s.text : ""
            })
            const form = createMemo(() => {
              const s = seg()
              return s.kind === "form" ? s.form : undefined
            })
            return (
              <>
                <Show when={text().trim().length > 0}>
                  <Markdown
                    text={text()}
                    streaming={showGenerating()}
                    cacheKey={`${props.sessionID}:${props.messageID}:${segIndex}`}
                    onOpenLocalFile={props.onOpenLocalFile}
                    projectDir={props.projectDir}
                  />
                </Show>
                <Show when={form()}>
                  <QuickBriefFormView
                    form={form()!}
                    interactive={!props.active && props.status.type !== "busy"}
                    submitted={formSubmitted()}
                    onSubmit={props.onFormSubmit}
                  />
                </Show>
              </>
            )
          }}
        </Index>
      </div>
    </Show>
  )

  return (
    <div
      class="octo-make-turn flex flex-col gap-4"
      data-turn-id={props.messageID}
      style={{
        "user-select": "text",
      }}
    >
      {/* 自动压缩回填轮:不显示用户气泡,以分割线提示续跑 */}
      <Show when={isReplayTurn()}>
        <div data-slot="session-turn-compaction">
          <MessageDivider label={replayTurnLabel()} />
        </div>
      </Show>
      {/* 用户消息气泡（右侧对齐）+ hover 回退图标 / 确认面板 — task 子会话的 task prompt 不是用户输入,不显示气泡 */}
      <Show when={!isReplayTurn() && !props.hideUserBubble && (userText() || userAttachments().length > 0 || command())}>
        <div class="octo-revert-zone px-3">
        <div
          class="flex flex-col items-end gap-4"
          role={command()?.name !== undefined ? "group" : undefined}
          aria-label={command()?.name !== undefined ? language.t("native.command.input") : undefined}
        >
          <Show when={userAttachments().length > 0}>
            <div class="flex flex-col items-end gap-4">
              <For each={userAttachments()}>
                {(att) => (
                  <Show
                    when={att.url && att.mime?.startsWith("image/")}
                    fallback={
                    <div
                      title={language.t("insightTurn.preview")}
                      onClick={() => props.onOpenAttachment?.(att)}
                      class="break-words flex items-center"
                      style={{
                        background: "rgba(0,0,0,0.05)",
                        padding: "8px 12px",
                        "border-radius": "8px",
                        color: "rgba(0,0,0,0.9)",
                        "font-size": "14px",
                        "line-height": "22px",
                        gap: "6px",
                        display: "inline-flex",
                        "max-width": "200px",
                        cursor: "pointer",
                      }}
                    >
                      {getFileIcon(kindFromMime(att.mime ?? "application/octet-stream"), att.filename)({ size: 24 })}
                      <span class="truncate">{att.filename}</span>
                    </div>
                    }
                  >
                  <div
                    title={language.t("insightTurn.preview")}
                    onClick={() => props.onOpenAttachment?.(att)}
                    style={{ width: "80px", height: "80px", "border-radius": "8px", overflow: "hidden", "flex-shrink": "0", "background-color": "rgba(0,0,0,0.05)", cursor: "pointer" }}
                  >
                    <img
                      src={att.url}
                      alt={att.filename}
                      style={{ width: "100%", height: "100%", "object-fit": "cover" }}
                    />
                  </div>
                  </Show>
                )}
              </For>
            </div>
          </Show>
          <Show when={userText()}>
            <ExpandableBubble
              class="break-words"
              style={{
                background: "var(--octo-brand-a8)",
                padding: "12px 16px",
                "border-radius": "16px 16px 2px 16px",
                color: "#191919",
                "font-size": "14px",
                "line-height": "22px",
                "white-space": "pre-wrap",
                display: "inline-block",
                "max-width": "85%",
              }}
            >
              {renderMentionText(userText())}
            </ExpandableBubble>
          </Show>
          <Show when={command()}>
            {(current) => <CommandStatusRow command={current()} />}
          </Show>
        </div>
        <Show when={!props.revertPanelOpen}>
          <div class="octo-revert-icon-row">
            <Tooltip
              value={copied() ? language.t("insightTurn.copied") : language.t("insightTurn.copyMessage")}
              placement="bottom"
              gutter={4}
              arrow
              flip={false}
            >
              <button
                type="button"
                class="octo-revert-icon-btn"
                aria-label={language.t("insightTurn.copyMessage")}
                onClick={() => void handleCopyMessage()}
              >
                {copied() ? <IconCheckmark size={16} /> : <IconCopy size={16} />}
              </button>
            </Tooltip>
            <Show when={props.onContinueFromMessage && props.showContinue}>
              <Tooltip
                value={language.t("insightTurn.continueFromHere")}
                placement="bottom"
                gutter={4}
                arrow
                flip={false}
              >
                <button
                  type="button"
                  class="octo-revert-icon-btn"
                  disabled={!props.canRevert || continuePending()}
                  aria-label={language.t("insightTurn.continueFromHere")}
                  onClick={() => void handleContinueConfirm()}
                >
                  <Icon name="fork" size="small" />
                </button>
              </Tooltip>
            </Show>
            <Show when={props.onRevertToMessage && props.showRevert}>
              <Tooltip
                value={language.t("insightTurn.revertToBeforeTurn")}
                placement="bottom"
                gutter={4}
                arrow
                flip={false}
              >
                <button
                  type="button"
                  class="octo-revert-icon-btn"
                  disabled={!props.canRevert}
                  aria-label={language.t("insightTurn.revertToBeforeTurn")}
                  onClick={() => props.onRevertPanelOpenChange?.(true)}
                >
                  <IconUndo size={16} />
                </button>
              </Tooltip>
            </Show>
          </div>
        </Show>
        <Show when={props.revertPanelOpen}>
          <div
            style={{
              width: "100%",
              "border-radius": "12px",
              background: "rgba(0,0,0,0.03)",
              padding: "16px",
              "margin-top": "8px",
              "box-sizing": "border-box",
            }}
          >
            <div class="flex items-start" style={{ gap: "8px" }}>
              <IconWarn size={14} style={{ "flex-shrink": "0", "margin-top": "3px" }} />
              <div>
                <div style={{ color: "rgba(0,0,0,0.9)", "font-size": "14px", "line-height": "22px" }}>
                  {language.t("insightTurn.revertConfirmTitle")}
                </div>
                <div style={{ color: "rgba(0,0,0,0.6)", "font-size": "12px", "line-height": "20px" }}>
                  {language.t("insightTurn.revertConfirmDescription")}
                </div>
                <Show when={displayOnlyNotice()}>
                  {(key) => (
                    <div style={{ color: "rgba(0,0,0,0.6)", "font-size": "12px", "line-height": "20px" }}>{language.t(key())}</div>
                  )}
                </Show>
              </div>
            </div>
            <Show when={revertArtifacts().length > 0}>
              <div style={{ width: "100%", height: "1px", background: "rgba(0,0,0,0.1)", margin: "16px 0" }} />
              <div class="flex flex-col" style={{ gap: "8px" }}>
                <For each={revertArtifacts()}>
                  {(artifact) => (
                    <div class="flex items-center justify-between" style={{ gap: "8px" }}>
                      <div class="flex items-center" style={{ gap: "6px", "min-width": "0" }}>
                        {artifact.created ? <IconTrash size={14} /> : <IconEdit size={14} />}
                        <span class="truncate" title={artifact.path} style={{ "text-decoration": "line-through", color: "rgba(0,0,0,0.6)", "font-size": "14px", "line-height": "22px" }}>
                          {artifact.path.split(/[/\\]/).pop()}
                        </span>
                      </div>
                      <span style={{ color: "rgba(0,0,0,0.6)", "font-size": "14px", "line-height": "22px", "flex-shrink": "0" }}>
                        {artifact.created
                          ? language.t("insightTurn.revertWillDelete")
                          : language.t("insightTurn.revertWillModify")}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <div class="flex items-center justify-end" style={{ gap: "8px", "margin-top": "16px" }}>
              <Button variant="secondary" size="small" disabled={revertPending()} onClick={() => props.onRevertPanelOpenChange?.(false)}>
                {language.t("common.cancel")}
              </Button>
              <Button variant="primary" size="small" disabled={revertPending()} onClick={() => void handleRevertConfirm()}>
                {revertPending() ? language.t("insightTurn.revertPending") : language.t("insightTurn.confirm")}
              </Button>
            </div>
          </div>
        </Show>
        </div>
      </Show>

      {/* 手动 /compact 压缩 turn:只显示压缩状态,不渲染正常 assistant 内容 */}
      <Show when={isCompactionTurn()}>
        <Show when={!compacted() && !compactionFailed() && !compactionStalled()}>
          <div
            class="mx-3 px-4 py-2 flex items-center gap-2"
            style={{
              "border-radius": "var(--octo-radius-md)",
              border: "1px solid rgba(200, 200, 200, 0.2)",
              background: "rgba(200, 200, 200, 0.05)",
            }}
          >
            <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "#3b82f6" }} />
            <span class="text-sm" style={{ color: "#6e737a" }}>{language.t("insightTurn.compacting")}</span>
          </div>
        </Show>
        <Show when={compacted()}>
          <div data-slot="session-turn-compaction">
            <MessageDivider label={i18n.t("ui.messagePart.compaction")} />
          </div>
        </Show>
        <Show when={compactionFailed()}>
          <MakeErrorNotice class="mx-3" title={language.t("insightTurn.compactFailed")}>
            <Show when={compactionError()?.message}>
              <div style={{ "user-select": "text" }}>{compactionError()!.message}</div>
            </Show>
          </MakeErrorNotice>
        </Show>
        <Show when={compactionStalled()}>
          <div
            class="mx-3 px-4 py-2 text-sm"
            style={{
              "border-radius": "var(--octo-radius-md)",
              border: "1px solid rgba(234, 179, 8, 0.3)",
              background: "rgba(255, 247, 224, 1)",
              color: "#7a4f00",
            }}
          >
            {language.t("insightTurn.compactIncomplete")}
          </div>
        </Show>
      </Show>

      <Show when={!isCompactionTurn()}>
      {/* 顶层轮次主行：父过程、子任务状态和加载提示共用一个入口 */}
      <Show when={showTurnProgressRow()}>
        <div class="mx-3">
          <Show
            when={canExpandTurnDetails()}
            fallback={
              <div
                data-turn-progress="static"
                class="w-full px-2.5 py-1.5 flex items-center gap-2 text-xs text-left"
                style={{
                  "border-radius": "var(--octo-radius-md)",
                  background: "var(--octo-surface-page)",
                  border: "1px solid var(--octo-border-default)",
                }}
              >
                <span class="flex-1 min-w-[4.5rem] truncate" style={{ color: "var(--octo-text-primary)", "font-weight": 500 }}>
                  {turnProgress().label}
                </span>
                <TurnProgressMeta
                  stepLabel={turnProgress().stepLabel}
                  elapsedText={turnProgress().elapsedText}
                  statusLabel={turnProgress().statusLabel}
                  tone={turnProgress().tone}
                />
              </div>
            }
          >
            <button
              type="button"
              data-turn-progress="toggle"
              onClick={() => setDetailsExpanded((open) => !open)}
              aria-expanded={detailsExpanded()}
              class="w-full px-2.5 py-1.5 flex items-center gap-2 text-xs text-left"
              style={{
                "border-radius": "var(--octo-radius-md)",
                background: "var(--octo-surface-page)",
                border: "1px solid var(--octo-border-default)",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none"
                style={{ transform: detailsExpanded() ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", color: "var(--octo-text-disabled)" }}>
                <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
              </svg>
              <span class="flex-1 min-w-[4.5rem] truncate" style={{ color: "var(--octo-text-primary)", "font-weight": 500 }}>
                {turnProgress().label}
              </span>
              <TurnProgressMeta
                stepLabel={turnProgress().stepLabel}
                elapsedText={turnProgress().elapsedText}
                statusLabel={turnProgress().statusLabel}
                tone={turnProgress().tone}
              />
            </button>
          </Show>
        </div>
      </Show>

      {/* 思考过程 */}
      <Show when={processOpen() && reasoningTexts().length > 0}>
        <Show when={showGenerating()} fallback={
          <div class="mx-3">
            <ReasoningCollapsed
              texts={reasoningTexts()}
              duration={reasoningDuration()}
              label={reasoningTitle()}
            />
          </div>
        }>
          <div class="mx-3" style={{ "padding-left": "12px", "border-left": "1px solid rgba(0,0,0,0.08)" }}>
            <div style={{ color: "#191919", "font-size": "12px", "line-height": "18px", "margin-bottom": "4px" }}>
              {reasoningTitle()}
            </div>
            <div
              class="overflow-auto"
              style={{
                color: "#777",
                "font-size": "12px",
                "line-height": "18px",
                "max-height": "300px",
              }}
            >
              <For each={reasoningTexts()}>
                {(text, i) => (
                  <>
                    <Show when={i() > 0}>
                      <div class="my-1.5" style={{ "border-top": "1px dashed rgba(0,0,0,0.08)" }} />
                    </Show>
                    <div class="whitespace-pre-wrap" style={{ "user-select": "text" }}>{text}</div>
                  </>
                )}
              </For>
            </div>
          </div>
        </Show>
      </Show>

      {/* AI 文字回复：排在子任务报告和产物卡片之前 */}
      {renderParentProse()}

      {/* 工具调用区域 */}
      <Show when={skillToolCalls().length > 0 || planReviewCalls().length > 0 || otherToolCalls().length > 0 || subtasks().length > 0}>
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "8px",
          }}
        >
        {/* 历史计划复审：只读，批准入口只在实时答题 Dock */}
        <Show when={planReviewCalls().length > 0}>
          <For each={planReviewCalls()}>{(call) => <PlanReviewHistoryCard call={call} />}</For>
        </Show>

        {/* 技能调用（单独显示在最前面） */}
        <Show when={processOpen()}>
          <Show when={skillToolCalls().length > 0}>
            <ToolCallGroupCard
              calls={skillToolCalls()}
              expandedGroups={toolGroupExpanded}
              onGroupToggle={(key, open) => setToolGroupExpanded(key, open)}
            />
          </Show>

          {/* 其他工具调用 */}
          <Show when={otherToolCalls().length > 0}>
            <ToolCallGroupCard
              calls={otherToolCalls()}
              expandedGroups={toolGroupExpanded}
              onGroupToggle={(key, open) => setToolGroupExpanded(key, open)}
            />
          </Show>
        </Show>

        <Show when={pluginMarketInstallCandidates().length > 0}>
          <div
            data-plugin-market-install
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
              padding: "8px",
              "border-radius": "8px",
              background: "rgba(0,0,0,0.03)",
            }}
          >
            <div style={{ "font-size": "12px", "font-weight": 600 }}>
              {language.t("plugin.market.install.title")}
            </div>
            <div style={{ "font-size": "11px", color: "var(--octo-text-secondary, #666)" }}>
              {language.t("plugin.market.install.hint")}
            </div>
            <For each={pluginMarketInstallCandidates()}>
              {(candidate) => (
                <button
                  type="button"
                  data-plugin-market-install-target={candidate.target}
                  style={{ "font-size": "12px", "text-align": "left" }}
                  onClick={() =>
                    props.onPluginInstall?.({
                      spec: candidate.target,
                      ...(candidate.registry === undefined ? {} : { registry: candidate.registry }),
                    })
                  }
                >
                  {language.t("plugin.market.install.action", {
                    name: candidate.name,
                    version: candidate.version ?? "",
                  })}
                </button>
              )}
            </For>
          </div>
        </Show>

        {/* 子任务进度（Task tool 调用的子 agent 会话） */}
        <For each={subtaskKeys()}>
          {(key) => {
            const task = createMemo(() => subtaskMap().get(key))
            return (
              <Show when={task()} fallback={null}>
                {(currentTask) => {
                  const t = currentTask
                  const expanded = () => {
                    // 用户手动切换优先；未切换时，多任务里的原任务继承单任务时的展开状态。
                    const stored = subtaskExpandState[key]
                    if (stored !== undefined) return stored
                    const inherited = singleSubtask()
                    if (inherited?.key === key) return inherited.open
                    return false
                  }
                  const hasChildTurns = () => t().childUserMessages.length > 0
                  const hasContent = () => hasChildTurns() || t().textParts.length > 0 || t().artifactOutputs.length > 0
                  const showHeader = () => {
                    if (props.embedded) return processOpen()
                    if (!props.collapsibleDetails) return true
                    return subtasks().length > 1 && detailsExpanded()
                  }
                  const childDetailsOpen = () => {
                    if (props.embedded) return processOpen() && expanded()
                    if (!props.collapsibleDetails) return expanded()
                    if (subtasks().length === 1) return detailsExpanded()
                    return detailsExpanded() && expanded()
                  }
                  const showResultLabel = () => !showHeader() && subtasks().length > 1 && hasContent()
                  const childStatus = () => {
                    // 终态任务即使复用了仍处于 busy/retry 的子会话，也不能被当成当前运行轮次。
                    if (!t().active) return { type: "idle" as const }
                    return data.store.session_status[t().subSessionID] ?? { type: "idle" as const }
                  }
                  const childActive = () => t().active
                  const hasProcess = () => t().hasProcess
                  const childHasUnresolvedToolError = () => t().hasToolError
                  return (
                    <div
                      data-subtask-key={key}
                      class="mx-3"
                      style={
                        showHeader()
                          ? { "border-radius": "8px", border: "1px solid rgba(0,0,0,0.1)", background: "var(--octo-surface-page)" }
                          : { "border-radius": "0", border: "none", background: "transparent" }
                      }
                    >
                      {/* Header */}
                      <Show when={showHeader()}>
                      <button
                        type="button"
                        onClick={() => {
                          if (hasProcess()) setSubtaskExpandState(key, !expanded())
                        }}
                        aria-expanded={hasProcess() ? expanded() : undefined}
                        class="w-full px-2.5 py-1.5 flex items-center gap-2 text-xs text-left"
                        style={{ background: "transparent" }}
                      >
                        <Show when={hasProcess()}>
                          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"
                            style={{ transform: expanded() ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", color: "var(--octo-text-disabled)" }}>
                            <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
                          </svg>
                        </Show>
                        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ color: "var(--octo-brand, #3b82f6)" }}>
                          <path d="M2 3h10M2 7h10M2 11h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                        </svg>
                        <span class="truncate flex-1 min-w-0" title={t().taskDescription} style={{ color: "var(--octo-text-primary)", "font-weight": 500 }}>{t().taskDescription}</span>
                        <Show when={t().status === "running"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(59,130,246,0.1)", color: "#3b82f6" }}>
                            <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "#3b82f6" }} />
                            运行中
                          </span>
                        </Show>
                        <Show when={t().status === "done" && !childHasUnresolvedToolError()}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(34,197,94,0.1)", color: "#22c55e" }}>
                            完成
                          </span>
                        </Show>
                        <Show when={t().status === "partial"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(234,179,8,0.12)", color: "#a16207" }}>
                            部分完成
                          </span>
                        </Show>
                        <Show when={t().status === "unknown"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(156,163,175,0.1)", color: "#6b7280" }}>
                            状态未知
                          </span>
                        </Show>
                        <Show when={t().status === "interrupted"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(234,179,8,0.12)", color: "#a16207" }}>
                            已中断
                          </span>
                        </Show>
                        <Show when={t().status === "cancelled"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(156,163,175,0.1)", color: "#6b7280" }}>
                            已中止
                          </span>
                        </Show>
                        <Show when={t().status === "error"}>
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium" style={{ background: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)" }}>
                            错误
                          </span>
                        </Show>
                        <Show when={childHasUnresolvedToolError()}>
                          <span
                            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium"
                            title="最后一次工具执行失败，展开查看执行详情"
                            style={{ background: "rgba(239,68,68,0.08)", color: "#dc2626" }}
                          >
                            存在异常
                          </span>
                        </Show>
                        <Show when={t().artifactOutputs.length > 0}>
                          <span class="text-[11px]" style={{ color: "var(--octo-text-disabled)" }}>
                            {t().artifactOutputs.length} 输出
                          </span>
                        </Show>
                      </button>
                      </Show>
                      {/* 折叠时保持子轮次挂载；成果始终渲染，只有过程受 expanded 控制 */}
                      <Show when={showResultLabel()}>
                        <div data-subtask-label class="px-2.5 pt-1 text-[11px]" style={{ color: "var(--octo-text-disabled)" }}>
                          {progressTaskLabel(t().taskDescription, language.t)}
                        </div>
                      </Show>
                      <Show when={hasContent()}>
                        <div
                          style={{
                            "border-top": showHeader() ? "1px solid var(--octo-border-default)" : "none",
                          }}
                        >
                          {/* 子会话按真实 task 调用切分后内联展示：完整正文、思考、工具、产物与交互都留在卡片内 */}
                          <Show when={hasChildTurns()}>
                            <For each={t().childUserMessages}>
                              {(childMsg) => (
                                <InsightTurn
                                  sessionID={t().subSessionID}
                                  messageID={childMsg.id}
                                  status={childStatus()}
                                  active={childActive()}
                                  sessionStatusReady={props.sessionStatusReady}
                                  mainSessionID={props.mainSessionID}
                                  hideUserBubble
                                  embedded
                                  reasoningLabel={subtaskReasoningLabel(t().taskDescription, language.t)}
                                  detailsOpen={childDetailsOpen()}
                                  onOpenResult={props.onOpenResult}
                                  onOpenLocalFile={props.onOpenLocalFile}
                                  onOpenAttachment={props.onOpenAttachment}
                                  projectDir={props.projectDir}
                                  onChildSession={props.onChildSession}
                                  deltaLog={props.deltaLog}
                                  onFormSubmit={props.onFormSubmit}
                                  hasQuestionRequest={props.hasQuestionRequest}
                                  hasPermissionRequest={props.hasPermissionRequest}
                                  hasRunningTool={props.hasRunningTool}
                                  onFilesRefresh={props.onFilesRefresh}
                                  compactDisabled={props.compactDisabled}
                                  onCompact={() => props.onCompactSession?.(t().subSessionID)}
                                  onCompactSession={props.onCompactSession}
                                  skillConfig={props.skillConfig}
                                  childSessionIDs={props.childSessionIDs}
                                  onArtifactSaved={props.onArtifactSaved}
                                  onHtmlArtifactSaved={props.onHtmlArtifactSaved}
                                  fastuiNotification={props.fastuiNotification}
                                  onGtsLinkArtifact={props.onGtsLinkArtifact}
                                  onPageLinkArtifact={props.onPageLinkArtifact}
                                />
                              )}
                            </For>
                          </Show>
                          {/* 子会话尚未同步或旧历史缺少子消息时，回退到任务输出中的完整结果 */}
                          <Show when={!hasChildTurns()}>
                            <Show when={t().textParts.length > 0}>
                              <div class="px-2.5 py-1.5 text-xs leading-relaxed" style={{ color: "var(--octo-text-secondary)", "user-select": "text" }}>
                                <For each={t().textParts}>
                                  {(text) => <div class="mb-1 whitespace-pre-wrap">{text}</div>}
                                </For>
                              </div>
                            </Show>
                            <Show when={t().artifactOutputs.length > 0}>
                              <div class="px-2.5 py-1.5 flex flex-col gap-1.5" style={{ "border-top": t().textParts.length > 0 ? "1px solid var(--octo-border-default)" : "none" }}>
                                <div class="text-[10px] mb-1" style={{ color: "var(--octo-text-disabled)" }}>输出结果</div>
                                <For each={t().artifactOutputs}>
                                  {(artifact, index) => {
                                    const { identifier, ...rest } = artifact
                                    const outputCard: OutputCard = {
                                      ...rest,
                                      id: `subtask-${t().key}-${identifier || "artifact"}-${index()}`,
                                      artifactIdentifier: identifier || rest.artifactIdentifier,
                                      createdAt: new Date(t().completedAt ?? Date.now()),
                                    }
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => props.onOpenResult(outputCard)}
                                        class="px-2 py-1.5 rounded text-xs text-left w-full transition-all"
                                        style={{ background: "var(--octo-brand-a3)", "border-radius": "8px", border: "1px solid var(--octo-brand-a8)", color: "var(--octo-text-primary)" }}
                                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--octo-brand)" }}
                                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--octo-brand-a8)" }}
                                      >
                                        <div class="flex" style={{ gap: "12px" }}>
                                          <span class="flex-shrink-0 flex items-center">
                                            <img src={cardTypeIconSrc(artifact.type)} width={28} height={28} alt="" />
                                          </span>
                                          <div class="flex flex-col min-w-0 flex-1">
                                            <span class="font-medium truncate" style={{ "font-size": "12px", "line-height": "22px", color: "rgb(25,25,25)" }}>{artifact.title}</span>
                                            <div class="text-xs truncate" style={{ color: "rgb(25,25,25)", "line-height": "22px" }}>
                                              {artifact.content.replace(/<[^>]+>/g, "").slice(0, 80)}{artifact.content.length > 80 ? "…" : ""}
                                            </div>
                                          </div>
                                        </div>
                                      </button>
                                    )
                                  }}
                                </For>
                              </div>
                            </Show>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </Show>
            )
          }}
        </For>

      {/* 文件操作摘要（生成完成后） */}
      <Show when={processOpen() && !showGenerating() && otherToolCalls().length > 0}>
        <div>
          <FileOpsSummary calls={otherToolCalls()} />
        </div>
      </Show>

      {/* 产出文件列表 */}
      <Show when={!showGenerating() && producedFiles().length > 0}>
        <ProducedFilesList files={producedFiles()} onOpenFile={props.onOpenLocalFile} />
      </Show>
        </div>
      </Show>

      {/* 错误提示：仅真正需要介入的异常显示强提示 */}
      <Show when={errorPresentation() === "fatal"}>
        <MakeErrorNotice
          class="mx-3"
          title={
            assistantError()!.name === "ProviderAuthError"
              ? language.t("insightTurn.error.auth")
              : assistantError()!.name === "ContextOverflowError"
                ? language.t("insightTurn.error.contextLimit")
                : language.t("insightTurn.error.generate")
          }
        >
          <Show
            when={assistantError()!.name === "ContextOverflowError"}
            fallback={
              <Show when={errorResolution().message}>
                <div style={{ "user-select": "text" }}>{errorResolution().message}</div>
              </Show>
            }
          >
            <div style={{ "user-select": "text" }}>{language.t("insightTurn.error.capacity")}</div>
            <div>
              {language.t("insightTurn.error.capacityBefore")}
              <button
                type="button"
                class="border-0 bg-transparent p-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                style={{ color: "#0a59f7", font: "inherit" }}
                disabled={props.compactDisabled}
                onClick={props.onCompact}
              >
                {language.t("insightTurn.error.compact")}
              </button>
              {language.t("insightTurn.error.capacityAfter")}
            </div>
          </Show>
        </MakeErrorNotice>
      </Show>

      <Show when={errorPresentation() === "partial"}>
        <SessionRecoveryNotice
          class="mx-3 mt-2"
          message={errorResolution().message}
          retryAt={errorResolution().retryAt}
          actionLabel={noticeAction()?.label}
          onAction={noticeAction()?.onAction}
        />
      </Show>

      {/* 输出卡片（生成完成后，支持多个） */}
      <For each={displayCards()}>
        {(capturedCard) => (
          <div
            title={capturedCard.type === "link" ? capturedCard.content : undefined}
            style={{
              "border-radius": "12px",
              padding: "16px 20px",
              "margin-left": "12px",
              "margin-right": "12px",
              background: "linear-gradient(90deg, rgba(245,248,255,1) 0%, rgba(255,255,255,1) 50%)",
              border: capturedCard.truncated ? "1px solid rgba(234,179,8,0.3)" : "1px solid rgba(0,0,0,0.1)",
            }}
          >
            <button
              type="button"
              onClick={() => props.onOpenResult(capturedCard)}
              class="w-full text-left transition-all"
              style={{ background: "transparent" }}
            >
              <div class="flex items-center" style={{ gap: "12px" }}>
                <span class="flex-shrink-0 flex items-center">
                  <img src={cardTypeIconSrc(capturedCard.type)} width={28} height={28} alt="" />
                </span>
                <div class="flex flex-col min-w-0 flex-1" style={{ gap: "0" }}>
                  <span class="truncate" style={{ color: "rgb(25,25,25)", "font-size": "14px", "line-height": "22px", "font-weight": 500 }}>{capturedCard.title}</span>
                  <span style={{ color: "#777", "font-size": "12px", "line-height": "22px" }}>{formatTime(capturedCard.createdAt)}</span>
                </div>
              </div>
            </button>
          </div>
        )}
      </For>

      {/* 中断提示 — 始终在最底部 */}
      <Show when={isAborted()}>
        <div data-slot="session-turn-compaction">
          <MessageDivider label="已停止" />
        </div>
      </Show>

      {/* 回复完成后常驻的复制行（左下角，与最后内容间距 = turn gap-4 16px）。
          meta 悬浮行（agent · model · 耗时 · 中断）锚定在复制行上方 = 最后内容与复制按钮之间 */}
      <Show when={!props.embedded && (turnMeta() || replyCopyable() || regeneratable() || branchable())}>
        <div class="octo-reply-copy-row">
          <Show when={turnMeta()}>
            <div class="octo-make-turn-meta-wrapper">
              <span class="octo-make-turn-meta">{turnMeta()}</span>
            </div>
          </Show>
          <Show when={replyCopyable()}>
            <Tooltip
              value={replyCopied() ? language.t("insightTurn.copied") : language.t("insightTurn.copyReply")}
              placement="bottom"
              gutter={4}
              arrow
              flip={false}
            >
              <button
                type="button"
                class="octo-revert-icon-btn"
                aria-label={language.t("insightTurn.copyReply")}
                onClick={() => void handleCopyReply()}
              >
                {replyCopied() ? <IconCheckmark size={16} /> : <IconCopy size={16} />}
              </button>
            </Tooltip>
          </Show>
          <Show when={regeneratable()}>
            <Tooltip
              value={`${language.t("insightTurn.regenerateNotice")}${
                displayOnlyNotice() ? language.t(displayOnlyNotice()!) : ""
              }`}
              placement="bottom"
              gutter={4}
              arrow
              flip={false}
            >
              <button
                type="button"
                class="octo-revert-icon-btn"
                disabled={regenPending()}
                aria-label={language.t("insightTurn.regenerate")}
                onClick={() => void handleRegenerate()}
              >
                <IconRedo size={16} />
              </button>
            </Tooltip>
          </Show>
          <Show when={branchable()}>
            <Tooltip value="在新对话中继续" placement="bottom" gutter={4} arrow flip={false}>
              <button
                type="button"
                class="octo-revert-icon-btn"
                disabled={branchPending()}
                aria-label="在新对话中继续"
                onClick={() => void handleBranch()}
              >
                <img src={branchIcon} width={16} height={16} alt="" />
              </button>
            </Tooltip>
          </Show>
        </div>
      </Show>

      {/* 生成中状态指示（embedded 子轮次、运行中子任务或已有父轮次入口时隐藏，避免重复） */}
      <Show when={canShowTurnStatus() && !suppressTurnPill()}>
        <WaitingPill
          parts={assistantParts()}
          partStore={partStore}
          messageID={latestAssistantMessageID()}
          sessionID={props.sessionID}
          deltaLog={props.deltaLog ?? []}
          msgStore={msgStore}
          subtasks={subtasks()}
          showDetail={!props.collapsibleDetails}
        />
      </Show>

      {/* 生成中的 artifact 卡片（带进度指示，支持多个）— 始终在底部 */}
      <For each={stableStreamingCards()}>
        {(genCard) => {
          const isPartial = genCard.content.length === 0
          return (
            <div
              title={genCard.type === "link" ? genCard.content : undefined}
              style={{
                "border-radius": "12px",
                padding: "16px 20px",
                "margin-left": "12px",
                "margin-right": "12px",
                background: "linear-gradient(90deg, rgba(245,248,255,1) 0%, rgba(255,255,255,1) 50%)",
                border: "1px dashed var(--octo-brand-a25)",
              }}
            >
              <div class="flex items-center" style={{ gap: "12px" }}>
                <span class="flex-shrink-0 flex items-center">
                  <img src={cardTypeIconSrc(genCard.type)} width={28} height={28} alt="" />
                </span>
                <div class="flex flex-col min-w-0 flex-1" style={{ gap: "0" }}>
                  <span class="truncate" style={{ color: "rgb(25,25,25)", "font-size": "14px", "line-height": "22px", "font-weight": 500 }}>{genCard.title}</span>
                  <span style={{ color: "#777", "font-size": "12px", "line-height": "22px" }}>
                    {isPartial ? language.t("insightTurn.waitingContent") : language.t("insightTurn.generatingEllipsis")}
                  </span>
                </div>
                <span
                  class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium"
                  style={{ background: "rgba(59,130,246,0.1)", color: "#3b82f6" }}
                >
                  <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "#3b82f6" }} />
                  {isPartial ? language.t("insightTurn.queued") : language.t("insightTurn.status.generating")}
                </span>
              </div>
            </div>
          )
        }}
      </For>

      {/* 已执行时间 — 主行不显示时兜底，避免与主行重复 */}
      <Show when={showGenerating() && !showTurnProgressRow() && props.elapsedText}>
        <div class="mx-3">
          <span class="text-xs tabular-nums" style={{ color: "#6e737a" }}>
            {language.t("insightTurn.executed", { duration: props.elapsedText ?? "" })}
          </span>
        </div>
      </Show>

      <SessionRetry
        status={props.status}
        show={
          showGenerating() &&
          !waitingForQuestion() &&
          !waitingForPermission() &&
          !props.hasRunningTool
        }
      />

      <Show when={isRecoveryContinuing(props.status) && showGenerating() && !showTurnProgressRow()}>
        <div
          data-slot="session-turn-continuing"
          class="mx-3 mt-2 flex items-center gap-2 text-13-regular text-text-weak"
        >
          <Spinner class="size-4" />
          <span>正在继续生成…</span>
        </div>
      </Show>

      {/* 长时间无响应提示（自动恢复状态由 SessionRetry 负责） */}
      <Show
        when={
          showGenerating() &&
          !waitingForQuestion() &&
          !waitingForPermission() &&
          !props.hasRunningTool &&
          props.status.type !== "retry" &&
          !!props.blockTime &&
          props.blockTime >= 60
        }
      >
        {(() => {
          const bt = props.blockTime ?? 0
          const accent = bt >= 180
          return (
            <div
              class="mx-3 px-4 py-2 flex items-center justify-between"
              style={{
                "border-radius": "var(--octo-radius-md)",
                border: accent ? "1px solid rgba(255, 177, 46, 0.3)" : "1px solid rgba(200, 200, 200, 0.2)",
                background: accent ? "rgba(255, 177, 46, 0.08)" : "rgba(200, 200, 200, 0.05)",
              }}
            >
              <span class="text-sm" style={{ color: accent ? "#b34700" : "#6e737a" }}>
                {props.status.type === "retry"
                  ? language.t("insightTurn.retrying", { attempt: props.status.attempt })
                  : bt >= 180
                    ? language.t("insightTurn.slow", { duration: formatBlockTime(bt, language.t) })
                    : language.t("insightTurn.slowHint")
                }
              </span>
              <Show when={bt >= 180 && props.onAbort}>
                <Button
                  variant="secondary"
                  size="small"
                  onClick={props.onAbort}
                  class="text-sm"
                >
                  {language.t("insightTurn.abort")}
                </Button>
              </Show>
            </div>
          )
        })()}
      </Show>
      </Show>
    </div>
  )
}
