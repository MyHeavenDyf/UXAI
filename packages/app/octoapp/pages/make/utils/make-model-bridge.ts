/**
 * Make 页模型选择器 → Runner 下行分发的内存桥。
 *
 * Runner(PersonalAssistantRunner,RouterRoot 层)拿不到 LocalProvider(只在 Make 页树内),
 * 而模型选择的完整解析链(会话选择 → agent 配置 → configured/recent/default 回退 + 有效
 * 性校验)只在 local context 内可用——由 MakeContent 把解析结果喂进本桥:
 *
 *  - 挂载水合:遍历 sync 会话,local.model.forSession(id) 写入(覆盖重启后未重新查看的会话)
 *  - 响应式:当前查看会话(或无会话时的草稿态)的 activeModelKey 实时写入——切换模型即时生效
 *
 * Runner 入站分发按 ctx.sessionId 读取("" = 新建对话草稿);未命中回落服务端默认模型。
 * 内存级:Make 页未挂载期间的选择变化不会进入桥(选择器只在 Make 页存在,实际无此场景)。
 */

import type { ModelKey } from "@/context/local"

const sessionModels = new Map<string, ModelKey>()

/** 写入/清除一个会话的选择器解析结果(model 为 undefined 时清除) */
export function rememberSessionModel(sessionId: string, model: ModelKey | undefined): void {
  if (model) sessionModels.set(sessionId, model)
  else sessionModels.delete(sessionId)
}

/** 读取会话的选择器模型;"" = 新建对话草稿态;未命中 → undefined(服务端默认) */
export function getSessionModel(sessionId: string): ModelKey | undefined {
  return sessionModels.get(sessionId)
}
