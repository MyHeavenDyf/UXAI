// 设置-记忆管理「自动记忆」开关的翻转状态机:
// 乐观翻转 + pending 并发锁 + 保存后同步校验,updateConfig/refreshConfig 由调用方注入。
import { createSignal } from "solid-js"
import type { Config } from "@opencode-ai/sdk/v2/client"

// SDK 的 Config 类型尚未同步 memory 字段(服务端 Config.Info 已支持),本地扩展补齐
export type MemoryInfo = {
  enabled?: boolean
  model?: string
  budget_tokens?: number
  extraction_interval_seconds?: number
}

export const memoryInfoOf = (config: Config) => (config as Config & { memory?: MemoryInfo }).memory

// 后端 memory.enabled 默认开启(Schema.optional,disabled() 仅在显式 false 时生效)
export const memoryEnabledOf = (info: MemoryInfo | undefined) => info?.enabled !== false

export type MemoryToggleInput = {
  configReady: () => boolean
  updateConfig: (config: Config) => Promise<unknown>
  refreshConfig: () => Promise<Config>
  syncFailed: () => string
  onError: (message: string) => void
}

export function createMemoryToggle(input: MemoryToggleInput) {
  const [optimistic, setOptimistic] = createSignal<boolean | undefined>()
  const [pending, setPending] = createSignal(false)

  const toggle = async (checked: boolean) => {
    if (pending() || !input.configReady()) return
    setPending(true)
    setOptimistic(checked)
    try {
      // 全局配置 PATCH 为深度合并(remeda mergeDeep),只提交变更字段,
      // model / budget_tokens / extraction_interval_seconds 等不会被覆盖
      await input.updateConfig({ memory: { enabled: checked } } as Config)
      const saved = memoryInfoOf(await input.refreshConfig())
      if (memoryEnabledOf(saved) !== checked) throw new Error(input.syncFailed())
    } catch (err) {
      // 写入失败不代表服务端没保存:再拉一次真实配置,失败也让开关让位给服务端状态
      try {
        await input.refreshConfig()
      } catch {}
      input.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setOptimistic(undefined)
      setPending(false)
    }
  }

  return { optimistic, pending, toggle }
}
