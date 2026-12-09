import { Flag } from "@opencode-ai/core/flag/flag"
import type { MemoryScopeID } from "./persist"
import type { ConfigMemory } from "@/config/memory"
import * as persist from "./persist"

export const DEFAULT_BUDGET_TOKENS = 2000
export const MIN_BUDGET_TOKENS = 300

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

// 动态预算:索引不得超过模型上下文窗口的 1/8
export function effectiveBudget(base: number, contextLimit?: number) {
  if (!contextLimit || contextLimit <= 0) return base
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

// 删除单条:走 applyActions delete 写墓碑,防止迟到的提取批次复活该记忆
// 返回 { applied, rejections }:applied 为 0 表示 topic 不存在或非法
export function remove(scopeID: MemoryScopeID, topic: string) {
  return persist.applyActionsDetailed(scopeID, [{ action: "delete", topic }], Date.now())
}

// 清空项目记忆(返回是否成功,调用方决定重试/报错)
export function clear(scopeID: MemoryScopeID) {
  return persist.clear(scopeID)
}

// 记忆作用域 ID(独立于全局 projectID):供注入点按会话目录派生
export const scopeID = persist.scopeID

// 个人记忆作用域(全局唯一保留 ID):路由/管理面按此管理个人记忆
export const PERSONAL_SCOPE_ID = persist.PERSONAL_SCOPE_ID

export * as MemoryStore from "./store"
