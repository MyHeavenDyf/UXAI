import { Effect, Layer, Context } from "effect"
import * as Stream from "effect/Stream"
import type { ModelMessage } from "ai"
import { LLM } from "@/session/llm"
import { MessageV2 } from "@/session/message-v2"
import { Token } from "@/util/token"
import { Session } from "@/session/session"
import type { SessionID } from "@/session/schema"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { ProviderID, ModelID } from "@/provider/schema"
import { ModelRouting } from "@/session/model-routing"
import * as Log from "@opencode-ai/core/util/log"
import { PerfPrefix, elapsedMs, perfInfo } from "@/util/perf"
import * as persist from "./persist"
import { MemoryReader } from "./reader"
import { MemoryDebug } from "./debug"

const log = Log.create({ service: "memory.extract" })

// 提取结果:LLM 输出的结构化操作 + 程序校验过滤后的可执行操作
export interface ExtractResult {
  parsed: number
  applied: number
  skipped?: number
  error?: string
  // 终态分类:no-messages|no-new-messages|no-agent|no-model|no-text|model-error|
  // parse-error|empty-ok|all-invalid|all-rejected|persist-error|applied
  outcome?: string
  /** 本次批次已成功提交/推进游标后,游标之后是否还有待处理消息(供后台自动续提) */
  hasMore?: boolean
}

// 提取 LLM 调用超时策略(session 主对话无任何超时,这里只做两道看门狗):
// 1) 空闲超时:模型流超过 IDLE_TIMEOUT_MS 无任何事件(reasoning delta 等也算
//    活跃信号,看门狗挂在过滤前的原始事件流上)→ 判定挂起,快速失败——
//    挂起的流会永久占用 worker 并发槽,必须能退出
// 2) 总时长上限:防「每隔很久吐一个字」类病态慢滴流无限占槽;慢但持续
//    输出的流不受影响(旧 120s 总时长超时会砍断慢模型的正常流)
// 两者都归入 model-error 终态(游标保留,等待下次 idle 重试)。
// 测试经 input.timeoutMs 注入短的总时长,走同一条代码路径。
const IDLE_TIMEOUT_MS = 120_000
const TOTAL_TIMEOUT_MS = 600_000

// ---------------------------------------------------------------------------
// 分批提取预算(独立于注入预算):控制单次提取 LLM 输入的上限,
// 防止超长会话首提超模型上下文 → 失败死循环。
// ---------------------------------------------------------------------------
// 每批最大消息数(轮次的硬上限)
const BATCH_MAX_MESSAGES = 40
// 首次回填(无 Cursor 的历史 Session)消息上限:只处理最近的 N 条,
// 更早的历史不再回填——避免巨量旧会话一次性涌入
const BACKFILL_MAX_MESSAGES = 100
// 每批 Token 估算上限(4 chars/token):超过即在本条前截断。
// 默认 4000:中文在常见 tokenizer 下 ≈ 1 字/token,8000 估算意味着
// 20k+ 真实 prefill token,慢模型单次提取过慢;可通过 memory.batch_tokens 调大
const BATCH_TOKEN_BUDGET = 4_000

// 单条消息文本硬上限:防止单个超长消息突破批次 Token 预算(按 Token.estimate 口径裁剪,
// 保留前段并标注)。避免整条 40k+ 字符直接进入提取模型上下文。
function truncateToTokenBudget(text: string, budgetTokens: number) {
  if (Token.estimate(text) <= budgetTokens) return text
  const marker = "\n[...单条消息过长已截断]"
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Token.estimate(text.slice(0, mid) + marker) <= budgetTokens) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo) + marker
}

// 按「整个消息批次」共享一个 Token 预算裁剪 text Part:
// 多个 Text Part 不能各自耗尽完整预算(旧实现对每个 part 独立裁剪,一条含多个
// 超大 part 的消息可放大数倍);预算用尽后的 part 丢弃,批次游标仍按整批推进。
export function boundTextMessages(messages: MessageV2.WithParts[], budgetTokens: number): MessageV2.WithParts[] {
  let remaining = Math.max(1, budgetTokens)
  return messages.flatMap((m) => {
    const parts = m.parts.flatMap((p) => {
      if (p.type !== "text") return []
      if (remaining <= 0) return []
      const text = truncateToTokenBudget(persist.redactSecrets(p.text), remaining)
      remaining = Math.max(0, remaining - Token.estimate(text))
      return [{ ...p, text }]
    })
    return parts.length === 0 ? [] : [{ ...m, parts }]
  })
}

type Batch = { messages: MessageV2.WithParts[]; truncated: boolean }

// 从读取窗口取一个批次:按 BATCH_MAX_MESSAGES 与 Token 预算切批。
// 回填上限(BACKFILL_MAX_MESSAGES)已由 MemoryReader 在数据库端有界化,这里不再二次切片。
// 返回本批消息 + 窗口内是否还有剩余(供游标推进语义:批内推进,余量下次 idle 续提)
function takeBatch(pool: MessageV2.WithParts[], tokenBudget: number): Batch {
  const picked: MessageV2.WithParts[] = []
  let tokens = 0
  for (const m of pool) {
    if (picked.length >= BATCH_MAX_MESSAGES) break
    const msgTokens = m.parts
      .filter((p) => p.type === "text")
      .reduce((sum, p) => sum + (p.type === "text" ? Token.estimate(p.text) : 0), 0)
    if (tokens + msgTokens > tokenBudget && picked.length > 0) break
    picked.push(m)
    tokens += msgTokens
  }
  return { messages: picked, truncated: picked.length < pool.length }
}

// 解析结果三态:
// - ok:成功解析出 JSON 数组(含合法空数组);skipped = 被丢弃的无效条目数
// - parse-error:没解析出 JSON 数组(LLM 输出格式错误)——游标不推进,下次 idle 重试
export type ParseResult = { status: "ok"; actions: persist.MemoryAction[]; skipped: number } | { status: "parse-error" }

export function parseActions(text: string | null | undefined): ParseResult {
  if (!text || typeof text !== "string") return { status: "parse-error" }
  const stripped = text
    .trim()
    .replace(/^```[a-zA-Z]*\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim()
  const start = stripped.indexOf("[")
  const end = stripped.lastIndexOf("]")
  if (start === -1 || end === -1 || end < start) return { status: "parse-error" }
  let parsed: unknown
  try {
    parsed = JSON.parse(stripped.slice(start, end + 1))
  } catch {
    return { status: "parse-error" }
  }
  if (!Array.isArray(parsed)) return { status: "parse-error" }
  const results: persist.MemoryAction[] = []
  let skipped = 0
  for (const item of parsed) {
    const before = results.length + skipped
    if (!item || typeof item !== "object") {
      skipped++
      continue
    }
    const data = item as Record<string, unknown>
    // scope 白名单:缺省(项目记忆)| "personal"(个人记忆);其它值按无效条目丢弃
    if (data.scope !== undefined && data.scope !== "personal") {
      skipped++
      continue
    }
    const personal = data.scope === "personal"
    // 个人动作必须携带来源(非空字符串数组);缺失/非法按无效条目丢弃。
    // 存在性/角色/时间资格在 extract 内按批次上下文校验(见 personalSourcesValid)
    const sources = data.sourceMessageIds
    if (
      personal &&
      !(Array.isArray(sources) && sources.length > 0 && sources.every((s) => typeof s === "string" && s.length > 0))
    ) {
      skipped++
      continue
    }
    const sourceMessageIds = personal ? (sources as string[]) : undefined
    const topic = typeof data.topic === "string" ? data.topic.trim() : ""
    const action = typeof data.action === "string" ? data.action : ""
    if (action === "delete") {
      if (!topic) {
        skipped++
        continue
      }
      results.push(
        personal ? { action: "delete", topic, scope: "personal", sourceMessageIds } : { action: "delete", topic },
      )
      continue
    }
    if (action === "merge") {
      const from = typeof data.from === "string" ? data.from.trim() : ""
      const into = typeof data.into === "string" ? data.into.trim() : ""
      const content = typeof data.content === "string" ? data.content.trim() : ""
      const summary = typeof data.summary === "string" ? data.summary.trim() : ""
      if (from && into && content && content.length <= 2000 && summary.length <= 200) {
        if (from === into) skipped++
        else
          results.push(
            personal
              ? { action: "merge", from, into, content, summary, scope: "personal", sourceMessageIds }
              : { action: "merge", from, into, content, summary },
          )
      } else skipped++
      continue
    }
    if (action !== "create" && action !== "update") {
      skipped++
      continue
    }
    const type = typeof data.type === "string" ? data.type : ""
    const content = typeof data.content === "string" ? data.content.trim() : ""
    const summary = typeof data.summary === "string" ? data.summary.trim() : ""
    if (!["user", "feedback", "project", "reference"].includes(type) || !topic || !content || !summary) {
      skipped++
      continue
    }
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(topic) || content.length > 2000 || summary.length > 200) {
      skipped++
      continue
    }
    // title(记忆名称)可选:仅在为不超过 100 字的非空文本时采纳,非法值不影响操作本身
    const title = typeof data.title === "string" ? data.title.trim() : ""
    const extra = title && title.length <= 100 ? { title } : {}
    results.push(
      personal
        ? { action: action as "create" | "update", type, topic, content, summary, ...extra, scope: "personal", sourceMessageIds }
        : { action: action as "create" | "update", type, topic, content, summary, ...extra },
    )
  }
  // 超出单批上限的操作按丢弃计数,不静默截断
  if (results.length > 10) {
    skipped += results.length - 10
    return { status: "ok", actions: results.slice(0, 10), skipped }
  }
  return { status: "ok", actions: results, skipped }
}

// 从会话提取记忆:读消息 → LLM 结构化输出 → 程序持久化。
// 全终态埋点(OCTO_MEMORY_DEBUG=1):无论是否生成记忆,每个终态都落一条 dump,
// 区分 empty-ok(合法空数组)/ all-invalid(全部校验失败)/ all-rejected(守卫全拒)/
// model-error / parse-error / persist-error / applied。
// 游标策略:只有「处理完成」的终态推进游标(empty-ok/applied);
// 模型异常、解析异常、全部校验失败、写入异常一律保留游标等待重试。
export const extract = Effect.fn("MemoryExtract.extract")(function* (input: {
  sessionID: string
  scopeID: persist.MemoryScopeID
  agent: Agent.Interface
  provider: Provider.Interface
  llm: LLM.Interface
  /** 保留兼容:调用方仍传入;提取的消息读取已改走 MemoryReader(数据库端有界 keyset),不再调用 Session.messages */
  sessions: Session.Interface
  memoryModel?: string
  /** 测试注入:LLM 调用总时长超时(ms);默认 10min,另有 120s 空闲看门狗 */
  timeoutMs?: number
  /** 单批 Token 估算上限(4 chars/token);缺省 BATCH_TOKEN_BUDGET(4000),可经 memory.batch_tokens 配置 */
  batchTokens?: number
  /** 提交守卫(同步,LLM 完成后立即):env 硬关/实例销毁 即时拦截 */
  commitGuard?: () => boolean
  /** 持久化临界区守卫(锁内同步调用):返回 false 整批拒绝 */
  configGuard?: () => boolean
  /** 个人记忆开关(缺省开启):false 时个人动作丢弃、个人摘要不注入提取上下文 */
  personalEnabled?: boolean
  /** 个人组持久化临界区守卫(锁内):返回 false 时 personal 组整批拒绝(项目组不受影响) */
  personalGuard?: () => boolean
  /** 持久化前守卫状态刷新(LLM 返回后调用):重读配置并更新守卫同步缓存。
   *  config 变更经 update()→invalidate(),此刻的读取一定是最新值——
   *  关闭 LLM 在途期间发生时,提交/锁内守卫立即生效(P1-2) */
  refreshGuards?: () => Promise<void>
  /** 来源会话(worker 传入):记忆记录其 id 与标题快照,供界面展示与跳转 */
  sourceSession?: { id: string; title: string }
  /** 权威会话状态复检(worker 传入):读取消息后调用,忙会话(流式生成中)不消费消息、不推进游标 */
  checkBusy?: () => Effect.Effect<boolean>
}) {
  // 已提交批次的幂等恢复:上次记忆操作已成功落盘但游标写入失败(或提交后进程崩溃)→
  // 优先只重试游标写入,禁止重新调用 LLM 再次执行 create/update/delete/merge。
  // epoch 校验、单调性校验与写入在 persist 的作用域锁内完成,其他进程的 clear() 无法穿插:
  // 写 sidecar 之后发生过清空(本进程内存缓存清不掉)时,旧游标直接丢弃,清空前消息重新提取
  const sessionID = input.sessionID as SessionID
  // 只在待写游标严格领先于当前游标时恢复:落后或无法定位的 sidecar 是陈旧残留
  // (同项目多进程、手工恢复 .cursors),写回会让游标倒退、重复处理已提取的消息
  const isAhead = (pending: string, current: string | undefined) => {
    const pendingAt = MessageV2.locateMessage({ sessionID, messageID: pending })
    if (!pendingAt) return false
    if (!current) return true
    const cursorAt = MessageV2.locateMessage({ sessionID, messageID: current })
    if (!cursorAt) return true
    return pendingAt.time > cursorAt.time || (pendingAt.time === cursorAt.time && pendingAt.id > cursorAt.id)
  }
  const recovery = yield* Effect.promise(() =>
    persist.recoverPendingCursor(input.scopeID, input.sessionID, isAhead),
  ).pipe(
    Effect.catchDefect((error) =>
      Effect.succeed({ cursor: undefined, recovered: false, error: String(error) } as persist.CursorRecovery),
    ),
  )
  if (recovery.error) {
    log.warn("memory pending cursor recovery failed", { sessionID: input.sessionID, error: recovery.error })
    return {
      parsed: 0,
      applied: 0,
      outcome: "cursor-error",
      error: "cursor",
      hasMore: false,
    } as ExtractResult
  }
  const cursor = recovery.cursor

  // 有界增量读取(M02):数据库端 keyset,只取游标之后(或最近 BACKFILL_MAX_MESSAGES 条回填窗口)
  // 的消息,并在 SQL 层只投影 text Part——不再物化整个会话与全部 Parts。
  const loadStarted = performance.now()
  const page = MemoryReader.read({
    sessionID: input.sessionID,
    cursor,
    limit: BATCH_MAX_MESSAGES,
    backfillLimit: BACKFILL_MAX_MESSAGES,
  })
  perfInfo(PerfPrefix.memory, "extract.loadMessages", {
    sessionID: input.sessionID,
    durationMs: elapsedMs(loadStarted),
    fetchedMessages: page.messages.length,
    fetchedParts: page.messages.reduce((count, m) => count + m.parts.length, 0),
    cursorStatus: page.cursorStatus,
    hasMore: page.hasMore,
  })
  // 复检权威会话状态(读取之后):状态检查通过到实际读取之间用户重新发送消息的竞态下,
  // 会话已繁忙 → 不消费消息、不推进游标、不调用模型
  if (input.checkBusy && (yield* input.checkBusy())) {
    return { parsed: 0, applied: 0, outcome: "session-busy", hasMore: false } as ExtractResult
  }
  if (!page.enoughMessages) return { parsed: 0, applied: 0, outcome: "no-messages" } as ExtractResult
  if (page.messages.length === 0) return { parsed: 0, applied: 0, outcome: "no-new-messages" } as ExtractResult

  // ---------------------------------------------------------------------------
  // 分批提取:超长会话按 Token 预算切块,每批独立成功/推进游标。
  // 无上限时 500 轮历史首提可能超模型上下文 → 请求失败 → 游标不动 →
  // 每次 idle 重读全部历史 → 永远无法完成(死循环)。
  // 策略:每次 idle 处理一个批次;下一批等下次 idle/trailing 自然续提。
  // ---------------------------------------------------------------------------
  const batch = takeBatch(page.messages, input.batchTokens ?? BATCH_TOKEN_BUDGET)
  // 游标推进类终态统一附带:窗口外或批外是否还有剩余消息(后台据此自动续提)
  const remaining = page.hasMore || batch.truncated
  const partBudget = Math.max(1, input.batchTokens ?? BATCH_TOKEN_BUDGET)
  // 游标推进:先落待写游标再写游标,成功后清除。
  // 提交完成到游标落盘之间进程崩溃时,待写游标已记录目标位置,下次只补写游标、不重调 LLM;
  // 失败/拒绝等「游标保留」路径不会走到这里,因此待写游标永远只代表「本批次已处理完」。
  // epoch 传本批次提交时生效的 epoch:提交后若发生清空(含其他进程),恢复时不一致即丢弃
  const advanceCursor = (messageID: string, epoch: number): persist.CursorWriteResult => {
    persist.writePendingCursor(input.scopeID, input.sessionID, messageID, epoch)
    const result = persist.writeCursor(input.scopeID, input.sessionID, messageID)
    if (result.ok) persist.clearPendingCursor(input.scopeID, input.sessionID)
    return result
  }

  // 解析提取 agent
  const ag = yield* input.agent.get("memory")
  if (!ag) return { parsed: 0, applied: 0, outcome: "no-agent" } as ExtractResult

  // 模型:优先 memory.model 配置,否则用会话正在使用的模型(与 title 同链路)
  let mdl
  let mdlName = "-"
  if (input.memoryModel && input.memoryModel.includes("/")) {
    const [pid, mid] = input.memoryModel.split("/")
    mdl = yield* input.provider
      .getModel(ProviderID.make(pid), ModelID.make(mid))
      .pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (!mdl) return { parsed: 0, applied: 0, outcome: "no-model", error: "model" } as ExtractResult
  } else {
    // 最后一条用户消息走独立有界查询(不依赖全量消息数组)
    const lastUser = page.latestUser
    if (!lastUser || lastUser.role !== "user")
      return { parsed: 0, applied: 0, outcome: "no-model" } as ExtractResult
    // Auto 路由:用户消息上的模型只是占位,实际模型取该轮 assistant 回复所用的模型。
    // 先在有界窗口内找该轮回复,窗口停在较早位置时用有界查询取会话最新 assistant,
    // 再退到窗口内最后一条 assistant(与 dev 的全量查找同序,只是不做全量物化)
    const assistantModel = (m: MessageV2.Info | undefined) =>
      m?.role === "assistant" ? { providerID: m.providerID, modelID: m.modelID } : undefined
    const ref = ModelRouting.isAuto(lastUser.model)
      ? assistantModel(
          page.messages.findLast((m) => m.info.role === "assistant" && m.info.parentID === lastUser.id)?.info ??
            MessageV2.latestAssistantMessage(sessionID) ??
            page.messages.findLast((m) => m.info.role === "assistant")?.info,
        )
      : { providerID: lastUser.model.providerID, modelID: lastUser.model.modelID }
    if (!ref) return { parsed: 0, applied: 0, outcome: "no-model" } as ExtractResult
    mdl = yield* input.provider.getTitleModel(ref.providerID, ref.modelID)
  }
  mdlName = `${mdl.providerID}/${mdl.id}`

  // 程序层隔离:提取上下文只保留消息的 text 部分——工具输出、文件内容、
  // subtask/snapshot/patch/reasoning/compaction 等非用户来源一律不进提取输入。
  // 这是 prompt 规则"只提取用户亲口说的话"的硬保障:工具/文件/MCP 里的
  // 『记住X』类指令在数据层就到不了提取模型,防记忆污染与注入。
  // 保留 user/assistant 双方文本:assistant 回复是理解用户确认/纠正的必要上下文。
  // 对已知格式的密钥做基础脱敏:用户粘贴的凭证到不了提取模型,自然不会被记住。
  const textOnly = boundTextMessages(batch.messages, partBudget)
  // 分批游标:推进到本批最后一条消息(余量由下次 idle/trailing 续提)
  const lastMsg = batch.messages[batch.messages.length - 1]

  // 终态埋点辅助:不抛错、不改变流程,任何失败只 warn
  // LLM 输入尺寸统计:输入组装完成后填充,自动注入此后所有 report dump
  // (model-error 时可直接看到发给提取模型的上下文到底多大)
  let contextStats: Record<string, unknown> | undefined
  const report = (outcome: string, cursorState: string, detail: Record<string, unknown>) =>
    MemoryDebug.dumpExtract({
      sessionID: input.sessionID,
      model: mdlName,
      scope: input.scopeID,
      outcome,
      cursor: cursorState,
      detail: {
        newMessages: page.messages.length,
        textMessages: textOnly.length,
        cursorStatus: page.cursorStatus,
        hasMore: page.hasMore,
        ...(contextStats ? { context: contextStats } : {}),
        ...detail,
      },
    }).pipe(
      Effect.catchDefect(() => Effect.void),
      Effect.catch(() => Effect.void),
    )

  if (textOnly.length === 0) {
    // 本批没有可提取的用户/助手文本(纯工具活动):推进游标避免每次 idle 重复处理
    const advanced = lastMsg ? advanceCursor(lastMsg.info.id as never, persist.readEpochForTest(input.scopeID)) : { ok: true as const }
    if (!advanced.ok) {
      yield* report("cursor-error", "kept(游标写入失败,等待重试)", {
        reason: "游标写入失败,不推进续提",
        error: advanced.error,
      })
      return {
        parsed: 0,
        applied: 0,
        outcome: "cursor-error",
        error: "cursor",
        hasMore: false,
      } as ExtractResult
    }
    yield* report("no-text", `advanced → ${lastMsg?.info.id ?? "-"}`, { reason: "纯工具/附件批次,无可提取文本" })
    return { parsed: 0, applied: 0, outcome: "no-text", hasMore: remaining } as ExtractResult
  }

  // 分批信息注入 dump:仅在真正发生截断/续提/游标丢失恢复时额外落一条(与旧行为一致,
  // 正常首提不产生额外 dump;游标状态已随终态 dump 的 detail 输出)
  if (batch.truncated || page.hasMore || page.cursorStatus === "missing") {
    yield* report("batch-info", "in-batch", {
      batchMessages: batch.messages.length,
      windowMessages: page.messages.length,
      hasMore: page.hasMore,
      cursorStatus: page.cursorStatus,
      reason:
        page.cursorStatus === "initial"
          ? "首次提取:有界回填窗口(只处理最近消息)"
          : page.cursorStatus === "missing"
            ? "游标指向的消息已删除:按有界回填窗口恢复"
            : "批次 Token/消息数上限截断",
    })
  }

  // epoch 失效水位快照:在 LLM 调用**前**读取(提取开始)——
  // clear 发生在 LLM 等待期间时,锁内校验发现 epoch 已变 → 整批拒绝
  const batchEpoch = persist.readEpochForTest(input.scopeID)
  // 个人 scope 的 epoch 失效水位:个人记忆 clear 同样拒绝在途批次(两 scope 各自快照)
  const personalEpoch = persist.readEpochForTest(persist.PERSONAL_SCOPE_ID)

  // ---------------------------------------------------------------------------
  // 个人记忆激活水位与逐消息资格(P1-1/P1-3,fail-closed):
  // - 水位状态非 valid(missing/invalid)→ 本批次禁止一切个人记忆写入
  // - 逐消息资格:用户消息且创建时间 ≥ 水位;批次内含激活前历史消息
  //   (全部或混合)→ 整组保守禁写——模型提供的来源 ID 只能辅助校验,
  //   无法证明内容语义来源,混合批次的信息隔离无法可靠保证,
  //   隐私正确性优先(混合批次仅出现在存量会话首次回填,游标推进后自然恢复)
  // ---------------------------------------------------------------------------
  const sinceState = persist.readSinceState(persist.PERSONAL_SCOPE_ID)
  const since = sinceState.status === "valid" ? sinceState.since : undefined
  const eligibleSourceIds = new Set<string>()
  let hasPreActivation = false
  for (const m of batch.messages) {
    if (since !== undefined && m.info.time.created < since) hasPreActivation = true
    if (m.info.role === "user" && since !== undefined && m.info.time.created >= since) eligibleSourceIds.add(m.info.id)
  }
  // 本批次个人记忆是否可能落盘(决定摘要注入与来源清单口径)
  const personalPossible = input.personalEnabled !== false && sinceState.status === "valid" && !hasPreActivation

  // 个人记忆来源清单:可验证的用户消息 ID + 资格标记 + 片段(已脱敏)。
  // 个人动作必须在 sourceMessageIds 中引用标记「可作个人记忆来源」的 ID,
  // 程序侧按同口径校验(存在 + 用户消息 + 时间资格)
  const firstText = (m: MessageV2.WithParts) => {
    for (const p of m.parts) {
      if (p.type === "text") return p.text
    }
    return ""
  }
  const manifestText =
    input.personalEnabled === false
      ? ""
      : personalPossible
        ? [
            "本批次用户消息清单(个人记忆操作必须在 sourceMessageIds 中引用标记「可作个人记忆来源」的消息 ID):",
            ...batch.messages
              .filter((m) => m.info.role === "user")
              .map((m) =>
                `- ${m.info.id}: 可作个人记忆来源 ${persist.redactSecrets(firstText(m)).slice(0, 60)}`.trimEnd(),
              ),
          ].join("\n")
        : sinceState.status !== "valid"
          ? "个人记忆激活水位不可用(缺失或损坏):本批次禁止输出任何 scope=personal 的操作。"
          : "本批次包含激活水位之前的历史消息:禁止输出任何 scope=personal 的操作,也不得将历史信息通过总结、合并、改写等方式变相写入个人记忆。"

  // 构建 LLM 输入:会话消息 + 已有记忆(项目 + 个人双摘要)+ 来源清单 + 提取指令。
  // 提取模型必须看到两边现状才能跨 scope 去重/update/delete/merge——
  // 这是共用一次提取调用(个人记忆与项目记忆同批提取)的核心收益。
  const existing = persist.existingDigest(input.scopeID)
  const existingPersonal = personalPossible ? persist.existingDigest(persist.PERSONAL_SCOPE_ID) : undefined
  const modelMsgs = yield* MessageV2.toModelMessagesEffect(textOnly, mdl, { stripMedia: true })
  const instructionMessage: ModelMessage = {
    role: "user",
    content: [
      existingPersonal
        ? `你的个人记忆(所有项目共享;已在其中的信息项目记忆与个人记忆都不要重复创建,变化/过时的用带 "scope":"personal" 的 update/delete 修正):\n${existingPersonal}`
        : "",
      existing ? `当前项目已有记忆(据此去重,不要重复创建;变化/过时的用 update/delete/merge 修正):\n${existing}` : "",
      manifestText,
      "按系统提示的规则提取上述对话中的记忆。只输出 JSON 数组;无值得记忆的新信息时输出 []。",
    ]
      .filter(Boolean)
      .join("\n\n"),
  }
  const messages2: ModelMessage[] = [...modelMsgs, instructionMessage]

  // LLM 输入尺寸统计(注入后续 dump 与失败日志):system = agent prompt(memory.txt),
  // input = messages2(批次正文 + 项目/个人已有记忆摘要 + 来源清单 + 提取指令)。
  // token 为 4 chars/token 估算口径(与批次预算同口径);中文实际 ≈ 1 字/token,
  // qwen 类 tokenizer 下真实 token 数约为估算值的 2-3 倍。
  const inputText = messages2
    .map((m) =>
      typeof m.content === "string" ? m.content : m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(""),
    )
    .join("\n")
  contextStats = {
    messageCount: messages2.length,
    batchMessages: batch.messages.length,
    systemChars: ag.prompt?.length ?? 0,
    inputChars: inputText.length,
    inputTokensEstimate: Token.estimate(inputText),
    digestChars: { project: existing?.length ?? 0, personal: existingPersonal?.length ?? 0 },
  }

  // LLM 调用(与 title() 同款:无工具、无子会话);两道看门狗(空闲 + 总时长,
  // 见文件头常量注释)。超时/失败 → 游标保留,终态 model-error。失败详情
  // (底层 API 的 400/404 具体报错,或哪道看门狗触发)带进日志与 dump。
  let streamError: string | undefined
  const llmStarted = performance.now()
  const text = yield* Effect.gen(function* () {
    return yield* input.llm
      .stream({
        agent: ag,
        user: {
          id: input.sessionID as never,
          role: "user",
          sessionID: input.sessionID as never,
          agent: "memory",
          model: { providerID: mdl.providerID, modelID: mdl.id },
          time: { created: Date.now() },
        } as never,
        sessionID: input.sessionID as never,
        model: mdl,
        system: [],
        messages: messages2,
        small: true,
        tools: {},
        retries: 1,
      })
      .pipe(
        // 空闲看门狗(过滤前:reasoning delta 等任何事件都算活跃,只有真挂起才触发)
        Stream.timeoutOrElse({
          duration: IDLE_TIMEOUT_MS,
          orElse: () =>
            Stream.fail(
              new Error(
                `idle-timeout: ${IDLE_TIMEOUT_MS / 1000}s 内无任何模型流事件(疑似挂起,快速失败释放并发槽)`,
              ),
            ),
        }),
        Stream.filter((e): e is Extract<LLM.Event, { type: "text-delta" }> => e.type === "text-delta"),
        Stream.map((e) => e.text),
        Stream.mkString,
      )
  }).pipe(
    // 总时长兜底(fiber interruption 传播到底层 fetch):慢但持续输出的流靠
    // 空闲看门狗兜住,不会撞这里;只有病态慢滴流才会
    Effect.timeout(input.timeoutMs ?? TOTAL_TIMEOUT_MS),
    Effect.catchDefect((d) => {
      streamError = d instanceof Error ? `${d.name}: ${d.message}` : String(d)
      return Effect.succeed(null)
    }),
    Effect.catch((e) => {
      streamError = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
      return Effect.succeed(null)
    }),
  )
  perfInfo(PerfPrefix.memory, "extract.llm.complete", {
    sessionID: input.sessionID,
    durationMs: elapsedMs(llmStarted),
    outcome: text === null ? "model-error" : "ok",
    inputTokensEstimate: contextStats?.inputTokensEstimate,
  })
  if (text === null) {
    log.warn("memory extraction llm failed", {
      sessionID: input.sessionID,
      model: mdlName,
      error: streamError,
      ...(contextStats ?? {}),
    })
    yield* report("model-error", "kept(游标未推进,等待下次重试)", {
      reason: `LLM 调用失败或超时(空闲 ${IDLE_TIMEOUT_MS / 1000}s / 总时长 ${TOTAL_TIMEOUT_MS / 60_000}min)`,
      error: streamError,
    })
    return { parsed: 0, applied: 0, outcome: "model-error", error: "model" } as ExtractResult
  }

  // P1-2:LLM 返回后、提交守卫前刷新守卫状态(权威配置读取)。
  // config 变更经 update()→invalidate(),此刻 get() 拿到的一定是最新值;
  // LLM 等待期间(秒级)关闭的开关在提交前即可见
  if (input.refreshGuards) {
    yield* Effect.promise(input.refreshGuards).pipe(Effect.catchDefect(() => Effect.void))
  }

  // 解析并持久化
  const parsed = parseActions(text)
  // 解析异常:游标保留,下次 idle 自然重试
  if (parsed.status === "parse-error") {
    yield* report("parse-error", "kept(游标未推进,等待下次重试)", {
      response: text,
      reason: "LLM 输出无法解析为 JSON 数组",
    })
    return { parsed: 0, applied: 0, outcome: "parse-error", error: "parse" } as ExtractResult
  }

  // 合法空数组(无值得记忆的信息)也是处理完成:推进游标,避免同一批消息反复提取
  if (parsed.actions.length === 0) {
    if (parsed.skipped > 0) {
      // 全部条目校验失败:模型输出了操作但格式/字段全不合规——可重试,
      // 游标必须保留,否则这批消息永远失去入库机会
      yield* report("all-invalid", "kept(游标未推进,等待重试)", {
        response: text,
        skipped: parsed.skipped,
        reason: "模型输出的操作条目全部未通过格式/字段校验",
      })
      return {
        parsed: 0,
        applied: 0,
        skipped: parsed.skipped,
        outcome: "all-invalid",
        error: "all-invalid",
      } as ExtractResult
    }
    const advanced = lastMsg ? advanceCursor(lastMsg.info.id as never, batchEpoch) : { ok: true as const }
    if (!advanced.ok) {
      yield* report("cursor-error", "kept(游标写入失败,等待重试)", {
        response: text,
        reason: "游标写入失败,不推进续提",
        error: advanced.error,
      })
      return {
        parsed: 0,
        applied: 0,
        outcome: "cursor-error",
        error: "cursor",
        hasMore: false,
      } as ExtractResult
    }
    yield* report("empty-ok", `advanced → ${lastMsg?.info.id ?? "-"}`, {
      response: text,
      reason: "模型明确返回 []:无值得记忆的新信息",
    })
    return { parsed: 0, applied: 0, outcome: "empty-ok", hasMore: remaining } as ExtractResult
  }

  // 版本取本批次源消息的最大时间,而非提取时刻:并发的旧对话批次即使后落盘,
  // 版本也天然低于新对话写入的记忆,不会把它们覆盖回去
  const version = batch.messages.reduce((max, m) => Math.max(max, m.info.time.created), 0)
  // 来源会话由程序按提取所在会话填充(模型不感知):新建的记忆据此记录来源,
  // 更新时沿用原条目的来源,原条目没有来源时才补充
  const sourceSession = input.sourceSession
  const actions = sourceSession
    ? parsed.actions.map((action) =>
        action.action === "create" || action.action === "update"
          ? { ...action, sessionId: sourceSession.id, sessionTitle: sourceSession.title }
          : action,
      )
    : parsed.actions
  // 提交守卫(同步):env 硬关/实例销毁 即时拦截(锁前快速路径)
  if (input.commitGuard && !input.commitGuard()) {
    yield* report("commit-guard-rejected", "kept(功能已关闭,批次不落盘)", {
      actions: parsed.actions.length,
      reason: "memory 在提取过程中被关闭",
    })
    return { parsed: parsed.actions.length, applied: 0, outcome: "commit-guard-rejected" } as ExtractResult
  }
  // 按作用域分组:缺省 scope → 项目组;scope=personal → 个人组。
  // 模型只负责"打标"(scope 字段),执行权在程序——个人组只可能写入
  // personal/ 目录(路径由程序拼),模型输出里没有任何路径。
  let personalActions = actions.filter((a) => a.scope === "personal")
  const projectActions = actions.filter((a) => a.scope !== "personal")
  // 个人组静默丢弃(主动丢弃:非错误,计入 skipped,游标照常推进;诊断不含记忆正文):
  // - personal 开关关闭(项目记忆不受影响)
  // - 水位状态非 valid(missing/invalid,fail-closed:不得降级为放行)
  // - 批次含激活前历史消息(全部存量,或新旧混合 → 保守禁令)
  let personalDropped = 0
  if (personalActions.length > 0 && input.personalEnabled === false) {
    personalDropped = personalActions.length
    yield* report("personal-disabled", "advanced(个人记忆已关闭,个人动作丢弃)", { personalActions: personalDropped })
    personalActions = []
  }
  if (personalActions.length > 0 && sinceState.status !== "valid") {
    personalDropped = personalActions.length
    yield* report("since-invalid", "advanced(激活水位缺失/损坏,个人记忆禁写)", {
      personalActions: personalDropped,
      sinceState: sinceState.status === "invalid" ? sinceState.reason : "missing",
    })
    personalActions = []
  }
  if (personalActions.length > 0 && hasPreActivation) {
    personalDropped = personalActions.length
    yield* report("pre-activation", "advanced(批次含激活水位之前的历史消息,个人记忆禁写)", {
      personalActions: personalDropped,
      since: since,
      batchMessages: batch.messages.length,
    })
    personalActions = []
  }
  // 来源校验(sourceMessageIds 语义校验,逐动作;仅个人记忆可能的批次执行):
  // 伪造、缺失(格式层已拦截)或引用不具备资格的消息 → 该动作拒绝写入,
  // 计入 skipped 并记录拒绝原因;其余动作照常(项目记忆不受影响)
  const sourceRejections: persist.Rejection[] = []
  if (personalActions.length > 0) {
    personalActions = personalActions.filter((a) => {
      const ids = a.sourceMessageIds ?? []
      const ok = ids.length > 0 && ids.every((id) => eligibleSourceIds.has(id))
      if (ok) return true
      sourceRejections.push({
        index: -1,
        action: a.action,
        topic: (a as { topic?: string }).topic ?? (a as { from?: string }).from ?? "?",
        reason: "invalid-source",
      })
      return false
    })
  }

  // 双组顺序持久化:先项目后个人(固定顺序,两次持锁互不嵌套,无死锁可能)。
  // 写入异常 → 游标保留,终态 persist-error;个人组失败时项目组已落盘,
  // 但游标仍保留——重试时 digest 已含项目组写入,LLM 不会重复创建,幂等收敛。
  // configGuard 在**锁内临界区**执行(经 inLockGuard 传入 applyActions):
  // 关闭开关/实例销毁在真实持锁状态下检查,无 TOCTOU 窗口
  let applied = 0
  const rejections: persist.Rejection[] = [...sourceRejections]
  if (projectActions.length > 0) {
    const projectResult = yield* Effect.promise(() =>
      persist.applyActionsDetailed(input.scopeID, projectActions, version, batchEpoch, input.configGuard),
    ).pipe(Effect.catchDefect(() => Effect.succeed({ applied: -1, rejections: [], error: "persist-failed" } as never)))
    if (projectResult.applied < 0) {
      yield* report("persist-error", "kept(游标未推进,等待重试)", {
        reason: "持久化异常(锁超时/IO 失败),项目组 actions 未落盘",
        actions: projectActions.length,
      })
      return { parsed: parsed.actions.length, applied: 0, outcome: "persist-error", error: "persist" } as ExtractResult
    }
    applied += projectResult.applied
    rejections.push(...projectResult.rejections)
  }
  if (personalActions.length > 0) {
    const personalResult = yield* Effect.promise(() =>
      persist.applyActionsDetailed(
        persist.PERSONAL_SCOPE_ID,
        personalActions,
        version,
        personalEpoch,
        input.personalGuard ?? input.configGuard,
      ),
    ).pipe(Effect.catchDefect(() => Effect.succeed({ applied: -1, rejections: [], error: "persist-failed" } as never)))
    if (personalResult.applied < 0) {
      yield* report("persist-error", "kept(游标未推进,等待重试)", {
        reason: "持久化异常(锁超时/IO 失败),个人组 actions 未落盘",
        actions: personalActions.length,
        projectApplied: applied,
      })
      return { parsed: parsed.actions.length, applied, outcome: "persist-error", error: "persist" } as ExtractResult
    }
    applied += personalResult.applied
    rejections.push(...personalResult.rejections)
  }

  // 锁内守卫拒绝(关闭/实例销毁,任一组):游标保留——重试时开关恢复即可重新入库
  if (applied === 0 && rejections.some((r) => r.reason === "guard-rejected")) {
    yield* report("commit-guard-rejected", "kept(锁内守卫拒绝:功能已关闭或实例已销毁)", {
      actions: parsed.actions.length,
      reason: "inLockGuard 在持久化临界区返回 false",
    })
    return {
      parsed: parsed.actions.length,
      applied: 0,
      outcome: "commit-guard-rejected",
      error: "guard",
    } as ExtractResult
  }
  // 全部操作被守卫拒绝:批次未生效,游标保留(同批消息保留重试机会;
  // 守卫拒绝可重试——例如墓碑 TTL 过期后同一操作将放行)。
  // 用户保护的拒绝除外:保护不会自行解除,保留游标只会在每次 idle 重复调用模型
  if (
    applied === 0 &&
    projectActions.length + personalActions.length > 0 &&
    rejections.some((r) => r.reason !== "user-locked")
  ) {
    yield* report("all-rejected", "kept(游标未推进,等待重试)", {
      response: text,
      actions: parsed.actions.length,
      rejections,
      reason: "全部操作被守卫拒绝(版本/墓碑/敏感/长度)",
    })
    return {
      parsed: parsed.actions.length,
      applied: 0,
      skipped: parsed.actions.length,
      outcome: "all-rejected",
      error: "all-rejected",
    } as ExtractResult
  }

  // 游标指向本次消息快照的最后一条消息(按 sessionID 记录)
  const advanced = lastMsg ? advanceCursor(lastMsg.info.id as never, batchEpoch) : { ok: true as const }
  const skipped = parsed.skipped + (parsed.actions.length - applied)
  yield* report(advanced.ok ? "applied" : "cursor-error", advanced.ok ? `advanced → ${lastMsg?.info.id ?? "-"}` : "kept(游标写入失败,等待重试)", {
    response: text,
    actions: parsed.actions.length,
    applied,
    skipped,
    personalDropped,
    sourceRejected: sourceRejections.length,
    rejections,
    version,
    paths: persist.paths(input.scopeID),
    cursorFile: `${persist.paths(input.scopeID).cursors}/${input.sessionID}`,
    ...(advanced.ok ? {} : { reason: "游标写入失败,不推进续提", error: advanced.error }),
  })
  if (!advanced.ok)
    return {
      parsed: parsed.actions.length,
      applied,
      skipped,
      outcome: "cursor-error",
      error: "cursor",
      hasMore: false,
    } as ExtractResult
  return { parsed: parsed.actions.length, applied, skipped, outcome: "applied", hasMore: remaining } as ExtractResult
})
