import { useLanguage } from "@/context/language"

/**
 * M10-D-1: every operator-visible string of the task center (dock, plan card,
 * agent topology, disposition and sign-off forms) goes through i18n.
 *
 * The components are mounted in three different places: under the app's
 * `LanguageProvider` (the product), inside an isolated mount, and inside tests
 * that render them without any provider. `useTaskText` therefore resolves the
 * live translator when a provider exists and falls back to the Chinese source
 * text otherwise — a component without a provider is not an English UI, so it
 * must not silently switch language.
 *
 * The fallback table doubles as the key registry: `en.ts` / `zh.ts` must carry
 * exactly these keys (see `task-center-a11y-i18n.m10.test.tsx`).
 */
export const taskTextFallback = {
  // ── dock ────────────────────────────────────────────────────────────────
  "task.dock.title": "长程任务",
  "task.dock.refresh": "刷新",
  "task.dock.expand": "详情",
  "task.dock.collapse": "收起",
  "task.dock.switcher.expand": "切换计划（{{count}}）",
  "task.dock.switcher.collapse": "收起计划列表",
  "task.dock.plan.running": "进行中",
  "task.dock.plan.settled": "已结束",
  "task.dock.executed": "执行完成 {{done}}/{{total}}",
  "task.dock.current.pausing": "暂停中 · {{title}}",
  "task.dock.current.resuming": "恢复中 · {{title}}",
  "task.dock.current.cancelling": "取消中 · {{title}}",
  "task.dock.current.paused": "已暂停 · {{title}}",
  "task.dock.current.pausing.empty": "暂停中",
  "task.dock.current.resuming.empty": "恢复中",
  "task.dock.current.cancelling.empty": "取消中",
  "task.dock.current.paused.empty": "已暂停",
  "task.dock.current.failedSteps": "有失败步骤",
  "task.dock.current.pending": "待处理",
  "task.dock.current.awaitingConfirmation": "等待确认 · {{title}}",
  "task.dock.current.orphaned": "执行进程已失联 · {{title}}",
  "task.dock.current.step": "{{state}} · {{title}}",
  "task.dock.unconfirmed": "服务端尚未确认会话已停止：计划保持「{{phase}}」，确认前不会重新排队。",
  "task.dock.truncated": "计划列表达到单次加载上限，已截断：更早的计划尚未显示。",
  // R-151：客户端列表上界丢弃的条目必须显式回报（与三种边界处置方案都兼容）。
  "task.dock.listCapped": "列表上限：仅显示最新 {{max}} 个计划，另有 {{dropped}} 个更早的计划未显示。",
  "task.dock.loadMore": "继续加载",
  "task.dock.retry": "重试",
  "task.dock.pending": "操作进行中",
  // M10-D-3: the dock is on screen while the first list is still in flight.
  "task.dock.loading": "正在加载长程任务…",
  "task.dock.switching": "切换中…",
  // M10-D-7: what only the operator can move, counted in one place (R-102).
  "task.dock.needsOperator": "需要人工处理（{{count}}）",
  // M10-D-7: the server refused an action and said why (R-105).
  "task.dock.actionRefused.routeUnknown": "操作未生效：会话没有记录运行路由，先发送一条消息后再试。",
  "task.dock.actionRefused.stopUnconfirmed": "操作未生效：服务端尚未确认会话已停止，可再次点击重试。",
  "task.dock.actionRefused.unknown": "操作未生效：服务端拒绝了该操作（{{reason}}）。",

  // ── in-flight action labels (also the card's state machine input) ────────
  "task.pending.refresh": "刷新中…",
  "task.pending.continue": "继续中…",
  "task.pending.cancel": "取消中…",
  "task.pending.pause": "暂停中…",
  "task.pending.confirm": "确认中…",
  "task.pending.dispose": "处置中…",
  "task.pending.approve": "提交中…",

  // ── card header / counts ────────────────────────────────────────────────
  "task.card.title": "长程任务",
  "task.card.refresh": "刷新",
  "task.card.blocked.routeUnknown": "需要重新发起：会话没有记录运行路由，先发送一条消息后再继续。",
  "task.card.blocked.manual": "需要人工处理：{{reason}}",
  "task.card.counts.succeeded": "成功",
  "task.card.counts.executed": "执行完成",
  "task.card.counts.verified": "验证通过",
  "task.card.counts.running": "运行",
  "task.card.counts.queued": "等待",
  "task.card.counts.blocked": "阻塞",
  "task.card.counts.failed": "失败",
  "task.card.counts.cancelled": "取消",
  "task.card.milestones": "里程碑：{{names}}",

  // ── chips ───────────────────────────────────────────────────────────────
  "task.chip.pausing": "暂停中",
  "task.chip.resuming": "恢复中",
  "task.chip.cancelling": "取消中",
  "task.chip.paused": "已暂停",
  "task.chip.blocked": "需要重新发起",
  "task.chip.autoContinue.submitted": "已自动继续",
  "task.chip.autoContinue.pending": "待自动继续",
  "task.chip.waiting": "等待中（{{reason}}，{{time}}）",

  // ── plan acceptance / step status / step state ───────────────────────────
  "task.acceptance.pending": "进行中",
  "task.acceptance.accepted": "已验收",
  "task.acceptance.rejected": "未通过",
  "task.acceptance.partial": "部分完成",
  "task.acceptance.cancelled": "已取消",
  "task.status.queued": "等待",
  "task.status.running": "运行中",
  "task.status.succeeded": "成功",
  "task.status.failed": "失败",
  "task.status.cancelled": "取消",
  "task.state.confirmationExpired": "确认已过期",
  "task.state.awaitingConfirmation": "等待确认",
  "task.state.recovering": "恢复中重试",
  "task.state.queuedAfterInterruption": "中断后等待",

  // ── step row ────────────────────────────────────────────────────────────
  "task.step.attempt": "第 {{count}} 次",
  "task.step.elapsed": "已运行 {{elapsed}}",
  "task.elapsed.second": "{{value}} 秒",
  "task.elapsed.minute": "{{value}} 分钟",
  "task.elapsed.hour": "{{value}} 小时",
  "task.step.orphaned": "执行进程已失联",
  "task.step.executorExited": "执行器已退出",
  "task.step.leaseExpired": "租约已过期",
  "task.step.awaitingDisposition": "等待处置",
  "task.step.sideEffect": "副作用",
  "task.step.dependencyUnmet": "依赖未满足",
  "task.step.confirmationExpired": "确认已过期",
  "task.step.awaitingConfirmation": "等待确认",
  "task.step.force": "确认恢复",
  "task.step.signOff": "签收",
  "task.step.workerAgent": "执行 Agent {{agent}}",
  "task.step.verification.passed": "验证通过",
  "task.step.verification.failed": "验证未通过",
  "task.step.verification.approver": "签收 {{approver}}",
  "task.step.verification.evidence": "证据 {{evidenceId}}",
  "task.step.sideEffectNote.expired": "上一次的确认已过期且未被使用：重新确认后才会再次执行。",
  "task.step.sideEffectNote.notStarted": "上次执行在产生外部副作用前就失败了。",
  "task.step.sideEffectNote.unknown": "上次执行结果不确定：外部操作可能已经发生，重新确认后才会再次执行。",

  // ── disposition form ────────────────────────────────────────────────────
  "task.disposition.title": "{{title}}：外部操作结果不确定，可能已经生效，也可能没有。请决定如何处置。",
  "task.disposition.detail.label": "处置说明",
  "task.disposition.detail.placeholder": "处置说明（认定已完成必填）",
  "task.disposition.action.completed": "认定已完成",
  "task.disposition.action.terminated": "终止",
  "task.disposition.action.retry": "授权重试",
  "task.disposition.retryWarning": "警告：授权重试会再次执行该外部操作，副作用可能发生两次。请确认上一次确实没有生效。",
  "task.disposition.confirmRetry": "确认重试",
  "task.disposition.sent": "已提交处置（{{action}}），等待服务端确认；重复提交已被阻止。",

  // ── sign-off form ───────────────────────────────────────────────────────
  "task.approve.detail.label": "验证说明",
  "task.approve.detail.placeholder": "验证说明（通过签收必填）",
  "task.approve.confirm": "确认签收",
  "task.approve.reject": "驳回",

  // ── operator actions ────────────────────────────────────────────────────
  "task.action.pause": "暂停",
  "task.action.resume": "继续执行",
  "task.action.pausing": "暂停中…",
  "task.action.resuming": "恢复中…",
  "task.action.continuing": "继续中…",
  "task.action.cancelling": "取消中…",
  "task.action.cancel": "取消任务",
  "task.action.confirming": "确认中…",
  "task.action.force": "确认恢复",

  // ── agent topology ──────────────────────────────────────────────────────
  "task.topology.title": "Agent 拓扑",
  "task.topology.mainAgent": "主 Agent",
  "task.topology.running": "运行中",
  "task.topology.idle": "空闲",
  "task.topology.waiting": "等待中",
  "task.topology.blocked": "已阻塞",
  "task.topology.lost": "已失联",
  "task.topology.failed": "已失败",
  "task.topology.cancelled": "已取消",
  "task.topology.succeeded": "已完成",
  "task.topology.unknown": "未知",
  "task.topology.teamFailure": "Team 状态读取失败：{{reason}}",
  "task.topology.unassigned": "未分配",
  "task.topology.summary": "{{state}} · {{count}} 步",
  "task.topology.inspect": "查看",
  "task.topology.empty": "当前会话没有 Agent",
  "task.workbench.title": "工作台",

  // ── agent inspector ─────────────────────────────────────────────────────
  "task.inspector.title": "Agent 详情",
  "task.inspector.close": "关闭",
  "task.inspector.identity": "实例",
  "task.inspector.status": "状态",
  "task.inspector.model": "模型",
  "task.inspector.goal": "目标",
  "task.inspector.currentTask": "当前任务",
  "task.inspector.currentStep": "当前步骤",
  "task.inspector.modelRequests": "模型请求",
  "task.inspector.modelSwitch": "切换",
  "task.inspector.phase": "阶段",
  "task.inspector.recoveryEpoch": "恢复轮次",
  "task.inspector.autoContinue": "自动继续",
  "task.inspector.planWaiting": "等待",
  "task.inspector.planBlocked": "阻塞",
  "task.inspector.stepState": "状态",
  "task.inspector.resumeBlocked": "恢复受阻",
  "task.inspector.effectOutcome": "副作用",
  "task.inspector.waitingReason": "等待原因",
  "task.inspector.waitingTool": "等待工具",
  "task.inspector.waitingAgent": "等待子 Agent",
  "task.inspector.waitingApproval": "等待审批",
  "task.inspector.plan": "计划",
  "task.inspector.planAcceptance": "验收",
  "task.inspector.planStep": "计划步骤",
  "task.inspector.attempts": "尝试",
  "task.inspector.attemptHistory": "计划尝试记录",
  "task.inspector.attemptEvidence": "尝试证据",
  "task.inspector.attempt": "尝试 {{seq}}",
  "task.inspector.usage": "用量",
  "task.inspector.checkpoints": "检查点",
  "task.inspector.verification": "验证",
  "task.inspector.evidence": "证据",
  "task.inspector.lastError": "最近错误",
  "task.inspector.noPlanStep": "无匹配的计划步骤",
  "task.inspector.passed": "通过",
  "task.inspector.failed": "未通过",
  "task.tabs.inspector": "详情",
  "task.tabs.timeline": "时间线",
  "task.tabs.dag": "DAG",
  "task.tabs.deliverables": "交付",
  "task.tabs.usage": "用量",
  "task.timeline.title": "事件时间线",
  "task.timeline.all": "全部",
  "task.timeline.filter": "类型",
  "task.timeline.agent": "Agent",
  "task.timeline.mergeAgents": "全部 Agent",
  "task.timeline.stepFilter": "步骤",
  "task.timeline.productEvents": "产品事件",
  "task.timeline.planMilestone": "里程碑",
  "task.timeline.planCreated": "计划创建",
  "task.timeline.planPaused": "计划暂停",
  "task.timeline.planResumed": "计划恢复",
  "task.timeline.planCancelled": "计划取消",
  "task.timeline.stepAttempt": "步骤尝试",
  "task.timeline.stepEvidence": "步骤证据",
  "task.timeline.stepVerification": "步骤验收",
  "task.timeline.stepCheckpoint": "检查点",
  "task.timeline.stepClaim": "领取",
  "task.timeline.allSteps": "全部步骤",
  "task.timeline.loadMore": "加载更多",
  "task.timeline.loadingMore": "加载中…",
  "task.timeline.loading": "正在读取时间线…",
  "task.timeline.error": "时间线不可用：{{reason}}",
  "task.timeline.empty": "暂无事件",
  "task.dag.title": "计划依赖图",
  "task.dag.empty": "暂无计划步骤",
  "task.dag.dependsOn": "依赖",
  "task.dag.blocks": "影响",
  "task.dag.worker": "执行者",
  "task.dag.blocked": "阻塞",
  "task.dag.lost": "失联",
  "task.dag.lastError": "最近错误",
  "task.dag.criticalPath": "关键路径 {{count}} 步",
  "task.dag.critical": "关键",
  "task.dag.impact": "失败影响",
  "task.dag.listView": "列表",
  "task.dag.layersView": "分层",
  "task.dag.layer": "层 {{count}}",
  "task.dag.graphView": "图",
  "task.dag.lanesView": "泳道",
  "task.dag.unassigned": "未分配",
  "task.dag.showMore": "显示更多",
  "task.deliverables.title": "交付与验收",
  "task.deliverables.empty": "暂无交付物",
  "task.deliverables.result": "结果",
  "task.deliverables.acceptance": "验收",
  "task.deliverables.approver": "签收人",
  "task.deliverables.signOff": "签收",
  "task.deliverables.resign": "重新签收",
  "task.deliverables.confirmSignOff": "确认签收",
  "task.deliverables.reject": "驳回",
  "task.deliverables.signOffDetail": "签收说明",
  "task.deliverables.signingOff": "签收中…",
  "task.deliverables.signOffError": "签收失败：{{reason}}",
  "task.deliverables.download": "下载",
  "task.deliverables.downloading": "下载中…",
  "task.deliverables.downloadError": "下载失败：{{reason}}",
  "task.deliverables.preview": "预览",
  "task.deliverables.previewing": "预览中…",
  "task.deliverables.previewError": "预览失败：{{reason}}",
  "task.deliverables.closePreview": "关闭预览",
  "task.deliverables.kind.prototype": "原型",
  "task.deliverables.kind.image": "图片",
  "task.deliverables.kind.zip": "ZIP/源码包",
  "task.deliverables.kind.source": "源码",
  "task.deliverables.kind.file": "文件",
  "task.deliverables.signedFiles": "签收文件版本",
  "task.deliverables.agent": "Agent",
  "task.deliverables.attempt": "尝试",
  "task.deliverables.verificationHistory": "历史验收记录",
  "task.deliverables.checkVersions": "检查版本",
  "task.deliverables.checkingVersions": "检查版本中…",
  "task.deliverables.versionError": "版本检查失败：{{reason}}",
  "task.deliverables.currentVersion": "当前版本",
  "task.deliverables.versionChanged": "版本已变化",
  "task.deliverables.downloadAll": "下载全部（ZIP）",
  "task.deliverables.downloadSource": "下载源码包",
  "task.deliverables.checkUi": "检查 UI",
  "task.deliverables.checkingUi": "检查中…",
  "task.deliverables.uiCheckError": "UI 检查失败：{{reason}}",
  "task.deliverables.uiChecks": "UI 一致性检查",
  "task.deliverables.uiCheckPassed": "通过",
  "task.deliverables.uiCheckFailed": "未通过",
  "task.uiCheck.category.design": "设计规范",
  "task.uiCheck.category.functional": "功能完整性",
  "task.uiCheck.category.interaction": "交互状态",
  "task.uiCheck.viewport": "viewport meta",
  "task.uiCheck.styling": "样式表",
  "task.uiCheck.alt": "图片 alt",
  "task.uiCheck.doctype": "HTML doctype",
  "task.uiCheck.heading": "主标题",
  "task.uiCheck.hover": "hover 状态",
  "task.uiCheck.focus": "focus 状态",
  "task.uiCheck.lang": "页面语言",
  "task.uiCheck.reducedMotion": "减少动效",
  "task.uiCheck.title": "页面标题",
  "task.uiCheck.duplicateIds": "重复 id",
  "task.uiCheck.buttonType": "按钮类型",
  "task.uiCheck.renderBody": "渲染正文",
  "task.uiCheck.renderHeading": "渲染主标题",
  "task.uiCheck.renderControls": "渲染控件名称",
  "task.uiCheck.renderOverflow": "横向溢出",
  "task.uiCheck.labels": "表单标签",
  "task.usage.title": "用量与耗时",
  "task.usage.input": "输入",
  "task.usage.output": "输出",
  "task.usage.cacheRead": "缓存读",
  "task.usage.cacheWrite": "缓存写",
  "task.usage.reasoning": "推理",
  "task.usage.cost": "费用",
  "task.usage.turns": "轮次",
  "task.usage.steps": "步骤",
  "task.usage.llm": "LLM 耗时",
  "task.usage.tools": "工具耗时",
  "task.usage.ttft": "首 token",
  "task.usage.decode": "解码 token",
  "task.usage.empty": "暂无用量数据",
  "task.usage.loading": "正在读取用量…",
  "task.usage.error": "用量不可用：{{reason}}",
  "task.usage.family": "家族用量",
  "task.usage.goal": "目标",
  "task.usage.agent": "Agent",
  "task.usage.agents": "Agent 数",
  "task.usage.tokens": "Tokens",
  "task.usage.timing": "耗时",
  "task.usage.startup": "启动",
  "task.usage.run": "运行",
  "task.usage.wait": "等待",
  "task.usage.wall": "总耗时",
  "task.usage.tasks": "任务",
  "task.usage.plans": "计划",
  "task.usage.success": "成功",
  "task.usage.failed": "失败",
  "task.usage.retries": "重试",
  "task.usage.acceptance": "验收",
  "task.usage.passRate": "验收通过率",
  "task.usage.verified": "验证",
  "task.center.title": "项目任务",
  "task.center.empty": "暂无任务",
  "task.center.loading": "正在读取任务…",
  "task.center.error": "任务不可用：{{reason}}",
  "task.center.search": "搜索任务",
  "task.center.allAcceptance": "全部",
  "task.center.scope": "范围",
  "task.center.all": "全部",
  "task.center.active": "进行中",
  "task.center.history": "历史",
  "task.center.sort": "排序",
  "task.center.newest": "最新",
  "task.center.failedFirst": "失败最多",
  "task.center.pendingFirst": "待处理优先",
  "task.center.refresh": "刷新",
  "task.center.total": "任务",
  "task.center.pendingAcceptance": "待验收",
  "task.center.failedSteps": "失败步骤",
  "task.center.blockedSteps": "阻塞步骤",
  "task.center.dispositionSteps": "待处置步骤",
  "task.center.dispositionTitle": "步骤处置",
  "task.center.needsOperator": "需人工处理回执",
  "task.center.receiptRetry": "重试",
  "task.center.receiptDiscard": "放弃",
  "task.center.pause": "暂停",
  "task.center.cancel": "取消",
  "task.center.selected": "已选 {{count}}",
  "task.center.actionError": "操作失败：{{reason}}",
  "task.center.working": "处理中…",
  "task.center.goals": "全局 Goal",
  "task.center.goalOverview": "全局 Goal 总览",
  "task.center.goalsLoading": "正在读取 Goal…",
  "task.center.goalsError": "Goal 不可用：{{reason}}",
  "task.center.goalUnknown": "未知",
  "task.center.goalInstances": "{{count}} 个实例",
  "task.center.goalsEmpty": "暂无 Goal 数据",
  "task.inspector.loading": "正在读取 trace…",
  "task.inspector.error": "Trace 不可用：{{reason}}",
  "task.inspector.empty": "暂无 trace 数据",
  "task.inspector.turns": "轮次",
  "task.inspector.toolCalls": "工具调用",
  "task.inspector.messages": "消息",
  "task.inspector.turn": "轮次 {{turn}}",
  "task.inspector.step": "步骤 {{step}}",
  "task.inspector.assistants": "assistant 消息 {{count}}",
  "task.inspector.tools": "工具 {{count}}",
  "task.inspector.toolCall": "工具调用 {{name}}",
  "task.inspector.toolError": "工具错误",
  "task.inspector.unknown": "未知",
} as const

export type TaskTextKey = keyof typeof taskTextFallback

export type TaskTextParams = Record<string, string | number>

export type TaskTranslate = (key: TaskTextKey, params?: TaskTextParams) => string

/** Same `{{ name }}` template contract as `@solid-primitives/i18n`. */
const resolve = (template: string, params?: TaskTextParams) => {
  if (!params) return template
  return Object.entries(params).reduce(
    (text, [key, value]) => text.replace(new RegExp(`{{\\s*${key}\\s*}}`, "g"), String(value)),
    template,
  )
}

/**
 * The translator of the surrounding `LanguageProvider`, or `undefined` when the
 * component is mounted without one (`useLanguage` throws in that case).
 */
function optionalLanguage(): { t: (key: never, params?: never) => string } | undefined {
  try {
    return useLanguage() as unknown as { t: (key: never, params?: never) => string }
  } catch {
    return undefined
  }
}

/**
 * Translator for one component. `injected` wins (a caller that already holds
 * the app translator, and the English-locale tests); otherwise the provider's
 * dictionary is used; without either, the Chinese source text is rendered.
 */
export function useTaskText(injected?: (key: string, params?: TaskTextParams) => string): TaskTranslate {
  const language = injected ? undefined : optionalLanguage()
  return (key, params) => {
    const translated = injected?.(key, params) ?? language?.t(key as never, params as never)
    if (typeof translated === "string" && translated !== "") return translated
    return resolve(taskTextFallback[key], params)
  }
}

/** Keys of the in-flight operator action; the card's state machine reads these, never the rendered text. */
export type TaskPendingKey =
  | "task.pending.refresh"
  | "task.pending.continue"
  | "task.pending.cancel"
  | "task.pending.pause"
  | "task.pending.confirm"
  | "task.pending.dispose"
  | "task.pending.approve"
