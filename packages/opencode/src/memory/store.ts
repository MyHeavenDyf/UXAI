import { Flag } from "@opencode-ai/core/flag/flag"
import type { MemoryListItem, MemoryScopeID } from "./persist"
import type { ConfigMemory } from "@/config/memory"
import * as persist from "./persist"

export const DEFAULT_BUDGET_TOKENS = 2000
export const MIN_BUDGET_TOKENS = 300
// 未配置预算时,默认预算随模型上下文窗口自动放大的上限
export const MAX_AUTO_BUDGET_TOKENS = 16_000
const TITLE_MAX = 100
const SOURCE_MAX = 100
const CONTENT_MAX = 2000

// 作用范围:project(当前实例目录)| personal(全局,跨项目)| all(两者合并,仅列表使用)
export type Scope = "project" | "personal" | "all"

export type ScopedItem = MemoryListItem & { scope: "project" | "personal" }

// 手动新增/编辑记忆的输入(界面/SDK):source 为自由文本来源说明,
// sessionId 为关联对话(其标题快照由接口层解析后传入)
export type SaveInput = {
  title: string
  content: string
  type: string
  source?: string
  sessionId?: string
  sessionTitle?: string
}

// 保存结果:失败时 reason 为稳定的原因码(接口层转成提示消息)
export type SaveResult = { ok: true; item: ScopedItem } | { ok: false; reason: string }

const REASONS: Record<string, string> = {
  "invalid-topic": "invalid-topic",
  "invalid-type": "invalid-type",
  "empty-content": "invalid-content",
  "length-cap": "invalid-content",
  sensitive: "sensitive-content",
  "missing-topic": "not-found",
  duplicate: "duplicate",
}

// 原因码对应的接口提示消息
export const REASON_MESSAGES: Record<string, string> = {
  "invalid-title": "Invalid memory title: required and at most 100 characters",
  "invalid-content": "Invalid memory content: required and at most 2000 characters",
  "invalid-type": "Invalid memory type",
  "invalid-source": "Invalid memory source",
  "sensitive-content": "Memory content looks like a credential or secret and cannot be saved",
  "not-found": "Memory topic not found",
  "move-failed": "Failed to move the memory to the requested scope",
  "topic-conflict": "A memory with the same topic already exists in the target scope",
  duplicate: "A memory with the same title and content already exists",
  "persist-failed": "Failed to save the memory",
}

// 统一开关:env 硬关优先;默认开启,配置 enabled:false 关闭。
// 注入与 Worker 全部经此判断,默认语义单点维护。
export function disabled(cfg?: ConfigMemory.Info) {
  return Flag.OCTO_DISABLE_MEMORY || cfg?.enabled === false
}

// 个人记忆开关:仅个人部分(提取 + 注入)受影响,项目记忆照常。
// 默认开启;personal:false 时个人动作丢弃、注入只含项目段。
export function personalDisabled(cfg?: ConfigMemory.Info) {
  return Flag.OCTO_DISABLE_MEMORY || cfg?.personal === false
}

// 动态预算:索引不得超过模型上下文窗口的 1/8(下限 300)。
// configured 为配置的 budget_tokens;未配置时默认预算随上下文窗口自动放大(约为窗口的 1%,
// 范围 2000 ~ 16000),200K 及以下的窗口仍为 2000,1M 窗口为 10000——无需逐个模型配置。
// 上下文窗口未知时不做任何换算
export function effectiveBudget(configured: number | undefined, contextLimit?: number) {
  if (!contextLimit || contextLimit <= 0) return configured ?? DEFAULT_BUDGET_TOKENS
  const base =
    configured ?? Math.min(MAX_AUTO_BUDGET_TOKENS, Math.max(DEFAULT_BUDGET_TOKENS, Math.floor(contextLimit / 100)))
  return Math.max(MIN_BUDGET_TOKENS, Math.min(base, Math.floor(contextLimit / 8)))
}

// 注入:合并个人记忆(所有项目)+ 项目记忆(当前目录)两段(只读,主 Agent 不维护)。
// personal 显式 false(memory.personal=false / env 硬关)时只注入项目段。
export function system(scopeID: MemoryScopeID, budget?: number, personal?: boolean) {
  return persist.buildMergedInjection(scopeID, budget ?? DEFAULT_BUDGET_TOKENS, personal !== false) ?? ""
}

// 列表:当前 scope 全部有效记忆(设置界面展示;敏感内容已脱敏)
export function list(scopeID: MemoryScopeID) {
  return persist.list(scopeID)
}

// 按作用范围的列表:all 为个人记忆(全局)+ 当前项目记忆的合并视图,每条带 scope 标识
export function listScoped(scope: Scope, project: MemoryScopeID): ScopedItem[] {
  const tag = (items: MemoryListItem[], scope: "project" | "personal") => items.map((item) => ({ ...item, scope }))
  if (scope === "project") return tag(persist.list(project), "project")
  if (scope === "personal") return tag(persist.list(PERSONAL_SCOPE_ID), "personal")
  return [...tag(persist.list(PERSONAL_SCOPE_ID), "personal"), ...tag(persist.list(project), "project")].sort(
    (a, b) => b.time_updated - a.time_updated,
  )
}

// 表格分页的默认页大小
export const DEFAULT_PAGE_SIZE = 10

// 表格分页:按更新时间倒序取一页。搜索词(q)在服务端按名称、正文与来源对话标题做不区分大小写的
// 子串匹配(与界面原有的搜索规则一致)。只返回这一页的条目与过滤后的总数,
// 表格不再一次性加载全部记忆的正文
export function pageScoped(
  scope: Scope,
  project: MemoryScopeID,
  input: { q?: string; limit?: number; offset?: number } = {},
) {
  const q = input.q?.trim().toLowerCase() ?? ""
  const rows = listScoped(scope, project).filter(
    (item) =>
      !q ||
      [item.title || item.summary || item.topic, item.content, item.source_session_title ?? ""].some((text) =>
        text.toLowerCase().includes(q),
      ),
  )
  const offset = input.offset ?? 0
  return { items: rows.slice(offset, offset + (input.limit ?? DEFAULT_PAGE_SIZE)), total: rows.length }
}

// 删除单条:走 applyActions delete 写墓碑,防止迟到的提取批次复活该记忆
// 用户操作(actor="user"):不受用户保护限制
// 返回 { applied, rejections }:applied 为 0 表示 topic 不存在或非法
export function remove(scopeID: MemoryScopeID, topic: string) {
  return persist.applyActionsDetailed(scopeID, [{ action: "delete", topic }], Date.now(), undefined, undefined, "user")
}

// 手动新增:记录途径为用户上传,并加用户保护(提取批次不得再更新/删除);topic 由程序生成
export async function create(scopeID: MemoryScopeID, input: SaveInput): Promise<SaveResult> {
  return save(scopeID, persist.manualTopic(), input)
}

// 手动编辑:可改名称/内容/类型/来源/关联对话,保存后同样受用户保护;
// 目标作用范围与当前不同时,在两个作用域之间搬迁
export async function update(
  current: { scopeID: MemoryScopeID; topic: string },
  scopeID: MemoryScopeID,
  input: SaveInput,
): Promise<SaveResult> {
  if (!persist.list(current.scopeID).some((item) => item.topic === current.topic))
    return { ok: false, reason: "not-found" }
  if (current.scopeID === scopeID) return save(scopeID, current.topic, input)
  // 跨作用域迁移:走持久层专用迁移(双作用域锁 + 目标 topic 冲突保护),
  // 目标已存在同 topic 时返回 topic-conflict,源与目标均保持原样
  const invalid = validate(input)
  if (invalid) return { ok: false, reason: invalid }
  const result = await persist
    .move(
      current.scopeID,
      scopeID,
      current.topic,
      () => ({
        type: input.type,
        content: input.content.trim(),
        // 手动保存的记忆没有单独的摘要:以名称作摘要,索引行只放名称,不截取正文
        summary: input.title.trim(),
        title: input.title.trim(),
        origin: "user",
        locked: true,
        source: input.source,
        sessionId: input.sessionId,
        sessionTitle: input.sessionTitle,
      }),
      // 目标作用域的查重在迁移的锁内执行:此时已持有源与目标两个作用域的锁,且尚未写入任何内容
      () => (duplicateIn(scopeID, input, current.topic) ? "duplicate" : undefined),
    )
    .catch(() => ({ status: "move-failed" as const }))
  if (result.status === "topic-conflict") return { ok: false, reason: "topic-conflict" }
  if (result.status === "rejected") return { ok: false, reason: REASONS[result.reason] ?? "persist-failed" }
  if (result.status !== "moved") return { ok: false, reason: result.status }
  const item = persist.list(scopeID).find((candidate) => candidate.topic === current.topic)
  if (!item) return { ok: false, reason: "not-found" }
  return { ok: true, item: { ...item, scope: scopeID === PERSONAL_SCOPE_ID ? "personal" : "project" } }
}

// 手动输入校验:返回原因码,合法时返回 undefined
function validate(input: SaveInput) {
  if (!input.title.trim() || input.title.trim().length > TITLE_MAX) return "invalid-title"
  if (!input.content.trim() || input.content.trim().length > CONTENT_MAX) return "invalid-content"
  if (!persist.TYPES.includes(input.type)) return "invalid-type"
  if ((input.source?.length ?? 0) > SOURCE_MAX || (input.sessionTitle?.length ?? 0) > TITLE_MAX) return "invalid-source"
  return undefined
}

// 去重校验(保存时在服务端执行):同一作用域内已有名称与内容都相同的其他记忆时拒绝保存,
// 编辑时忽略正在保存的那一条。名称按列表展示的名称比较(没有名称时依次回退到摘要、主题名)。
// 本函数只在作用域写锁内调用(作为锁内守卫):查重与写入互斥,不存在"检查后、写入前"被其他写入插入的窗口
function duplicateIn(scopeID: MemoryScopeID, input: SaveInput, exceptTopic?: string) {
  const title = input.title.trim()
  const content = input.content.trim()
  return persist
    .list(scopeID)
    .some(
      (row) =>
        row.topic !== exceptTopic &&
        (row.title || row.summary || row.topic) === title &&
        row.content.trim() === content,
    )
}

// 新增与编辑共用
async function save(scopeID: MemoryScopeID, topic: string, input: SaveInput): Promise<SaveResult> {
  const invalid = validate(input)
  if (invalid) return { ok: false, reason: invalid }
  // 查重作为锁内守卫执行:与写入同处作用域写锁内,并发的两次保存不会同时通过查重而写出重复记忆
  const version = Date.now()
  const result = await persist
    .applyActionsDetailed(
      scopeID,
      [
        {
          action: "update",
          type: input.type,
          topic,
          title: input.title,
          content: input.content,
          // 手动保存(新增或编辑)没有单独的摘要:以名称作摘要,索引行只放名称,不截取正文
          summary: input.title.trim(),
          source: input.source,
          sessionId: input.sessionId,
          sessionTitle: input.sessionTitle,
        },
      ],
      version,
      undefined,
      () => (duplicateIn(scopeID, input, topic) ? "duplicate" : true),
      "user",
    )
    .catch(() => ({ applied: 0, rejections: [{ index: 0, action: "update", topic, reason: "persist-failed" }] }))
  if (result.applied === 0) return { ok: false, reason: REASONS[result.rejections[0]?.reason] ?? "persist-failed" }
  const item = persist.list(scopeID).find((candidate) => candidate.topic === topic)
  if (!item) return { ok: false, reason: "not-found" }
  return { ok: true, item: { ...item, scope: scopeID === PERSONAL_SCOPE_ID ? "personal" : "project" } }
}

// 清空作用域记忆(异步:锁竞争期间等待不阻塞事件循环;返回是否成功,调用方决定重试/报错)
export function clear(scopeID: MemoryScopeID): Promise<boolean> {
  return persist.clear(scopeID)
}

// 记忆作用域 ID(独立于全局 projectID):供注入点按会话目录派生
export const scopeID = persist.scopeID

// 个人记忆作用域(全局唯一保留 ID):路由/管理面按此管理个人记忆
export const PERSONAL_SCOPE_ID = persist.PERSONAL_SCOPE_ID

export * as MemoryStore from "./store"
