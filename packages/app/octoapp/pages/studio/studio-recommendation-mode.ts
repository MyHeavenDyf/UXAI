import { createEffect, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import type { StudioCapability } from "./types"

// Owned by the Studio page: session switches retain preferences, module exits do not.
export function createRecommendationSwitch() {
  const [enabled, setEnabled] = createStore<Record<string, boolean>>({})
  return {
    ready: () => true,
    enabled: (key: string) => enabled[key] ?? false,
    save: (key: string, value: boolean) => {
      if ((enabled[key] ?? false) === value) return
      setEnabled(key, value)
    },
  }
}

// 新建对话/进入空白页复位时的 capability：编辑类恢复默认生图，保留图层分离
export function resetStudioConversationCapability(current: StudioCapability): StudioCapability {
  return current === "image.layer-separation" ? current : "image.generate"
}

export function studioCapabilityKey(scope: string, sessionID?: string) {
  return JSON.stringify([scope, sessionID ?? "blank"])
}

// 图层分离是一次性发送动作：发送后输入框能力回到默认图片生成
export function studioCapabilityAfterSend(capability: StudioCapability): StudioCapability {
  return capability === "image.layer-separation" ? "image.generate" : capability
}

// 发送消息时显式记住能力，不能依赖 params.id 切换后的异步 effect：
// 否则新建会话跳转期间可能拿不到条目，回退到 global 的图片生成。
export function rememberStudioCapability(input: {
  scope: string
  sessionID?: string
  capability: StudioCapability
  save: (key: string, capability: StudioCapability) => void
  setGlobal: (capability: StudioCapability) => void
}) {
  if (input.sessionID) input.save(studioCapabilityKey(input.scope, input.sessionID), input.capability)
  input.setGlobal(input.capability)
}

// Remember the image recommendation preference without overriding the selected capability.
export function createRecommendationMode(input: {
  key: () => string
  enabled?: () => boolean
  busy: () => boolean
  ready: () => boolean
  entries: () => Record<string, StudioCapability>
  save: (key: string, value: StudioCapability) => void
  global: () => StudioCapability
  setGlobal: (value: StudioCapability) => void
  // 空白页（无 sessionID）没有可归属的会话条目，始终跟随全局选择；
  // 避免残留的 blank 条目覆盖本次选择。
  session?: () => boolean
}) {
  const visit = createMemo(() => ({ key: input.key() }))
  const stored = () => input.session?.() === false ? undefined : input.entries()[input.key()]
  const capability = () => stored() ?? input.global()
  const active = () => capability() === "image.generate" && Boolean(input.enabled?.())
  createEffect(() => {
    if (input.enabled?.() && !stored()) input.save(input.key(), input.global())
  })
  return {
    active,
    taskBlocked: () => input.busy() || !input.ready(),
    capture: () => {
      const target = visit()
      return () => visit() === target && !input.busy()
    },
    capability,
    select: (value: StudioCapability) => {
      if (input.busy()) return
      if (input.session?.() !== false) input.save(input.key(), value)
      input.setGlobal(value)
    },
    hideTemplate: (owner: string | undefined) =>
      active() || Boolean(stored() && owner !== input.key()),
  }
}
