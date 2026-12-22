import { createSimpleContext } from "@opencode-ai/ui/context"
import { createEffect, createMemo, on, onCleanup, onMount } from "solid-js"
import { useLocation, useParams } from "@solidjs/router"
import { useProjectDir } from "@/hooks/use-project-dir"
import { decode64 } from "@/utils/base64"
import { modelKey } from "@/utils/model-key"
import { useGlobalSDK } from "@/context/global-sdk"
import { createModelStatusStore, type ModelAvailability, type ModelStatusValue } from "./model-status-store"

export type { ModelStatusValue, ModelAvailability } from "./model-status-store"

/** Event payloads come from the wire: never trust their shape. */
function isStatus(value: unknown): value is ModelStatusValue {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as Partial<ModelStatusValue>
  return typeof candidate.modelKey === "string" && typeof candidate.availability === "string"
}

function isStatusList(value: unknown): value is ModelStatusValue[] {
  return Array.isArray(value) && value.every(isStatus)
}

export const { use: useModelStatus, provider: ModelStatusProvider } = createSimpleContext({
  name: "ModelStatus",
  // 状态圆点绝不能阻塞首屏：sidecar 未就绪 / 旧版本无该路由时，整个窗口必须照常渲染。
  gate: false,
  init: () => {
    const globalSDK = useGlobalSDK()
    const params = useParams()
    const location = useLocation()
    const projectDir = useProjectDir()
    const directory = createMemo(() =>
      /^\/(insight|make)(\/|$)/.test(location.pathname) ? projectDir() : (decode64(params.dir) ?? ""),
    )
    const { store, applySnapshot, applyUpdate, setChecking, isChecking, setConnected, setRefreshing, availabilityOf } =
      createModelStatusStore()

    const client = () => globalSDK.createClient({ directory: directory() || undefined, throwOnError: true })

    // 主动重拉(首屏 / 重连 / 服务重启)使用 force 重新建立基线:
    // 服务端重启后 sequence 会归零,不加 force 会把所有新事件当成过期事件丢弃。
    // 同时记录发起请求时的 store.version：响应回来前如果已经应用过更新的 SSE
    // 事件或连接状态变过，则丢弃这个旧快照，避免强制快照把新状态覆盖回去。
    // 快照接口失败与 SSE 断连是两件事：SSE 断连由下面的 connected effect 处理，
    // 这里只负责“接口暂时不可用”时按有上限的指数退避自动重试。
    const RETRY_BASE_MS = 500
    const RETRY_MAX_MS = 15_000
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retryAttempt = 0
    const clearRetry = () => {
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = undefined
    }
    onCleanup(clearRetry)
    const scheduleRetry = (delayMs?: number) => {
      // 断连时暂停重试：重连会立即重新拉取。
      if (!globalSDK.connected) return
      if (retryTimer) return
      const delay = delayMs ?? Math.min(RETRY_BASE_MS * 2 ** retryAttempt, RETRY_MAX_MS)
      retryAttempt += 1
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void fetchSnapshot({ force: true, resetChecking: true })
      }, delay)
    }
    const fetchSnapshot = async (options?: { force?: boolean; resetChecking?: boolean; retry?: boolean }) => {
      const version = store.version
      try {
        const result = await client().modelStatus.list(directory() ? { directory: directory() } : undefined)
        const data = result.data
        if (!data) return
        // 接口可用：清掉退避状态。
        clearRetry()
        retryAttempt = 0
        const applied = applySnapshot((data.models ?? []) as ModelStatusValue[], data.sequence, {
          force: options?.force === true,
          ifVersion: version,
          resetChecking: options?.resetChecking,
          // 旧版 sidecar 没有该字段：按开启处理，保持兼容。
          enabled: data.enabled !== false,
        })
        // 请求期间收到了更新的事件：延迟再拉一次，拿到稳定后的完整快照。
        if (!applied && options?.retry !== false) scheduleRetry(100)
      } catch {
        // 拿不到状态就不能继续展示旧的绿色状态；SSE 仍连接时自动重试。
        setConnected(false)
        scheduleRetry()
      }
    }

    const unsubscribe = globalSDK.event.listen((event) => {
      const name = event.name
      if (directory() && name !== directory() && name !== "global") return
      const details = event.details as { type?: string; properties?: Record<string, unknown> }
      const properties = details.properties ?? {}
      // 任何异常都不能冒泡到全局事件分发（会中断整帧 flush）。
      try {
        if (details.type === "model.status.updated") {
          if (!isStatus(properties.status)) return
          applyUpdate(properties.status, Number(properties.sequence ?? 0))
          return
        }
        if (details.type === "model.status.snapshot") {
          if (!isStatusList(properties.models)) return
          applySnapshot(properties.models, Number(properties.sequence ?? 0))
          return
        }
        if (details.type === "model.status.check.started") {
          const taskId = String(properties.taskId ?? "")
          if (taskId) setChecking(taskId, String(properties.providerInstanceId ?? ""))
          return
        }
        if (details.type === "model.status.check.completed") {
          const taskId = String(properties.taskId ?? "")
          if (taskId) setChecking(taskId, undefined)
          return
        }
      } catch {
        // 状态功能不得影响其它事件
      }
    })
    onCleanup(unsubscribe)

    // 连接生命周期来自 GlobalSDK：断连立即置灰，重连强制重建基线。
    createEffect(
      on(
        () => globalSDK.connected,
        (connected) => {
          if (!connected) {
            setConnected(false)
            clearRetry()
            return
          }
          // 重连：重置退避并立即重建基线。
          clearRetry()
          retryAttempt = 0
          void fetchSnapshot({ force: true, resetChecking: true })
        },
        { defer: true },
      ),
    )

    // 切换 directory 时清掉旧目录的模型状态并重新建立基线；ModelStatusProvider
    // 挂在 Router 根部，路由变化不一定会重新挂载。
    let lastDirectory = directory()
    createEffect(() => {
      const next = directory()
      if (next === lastDirectory) return
      lastDirectory = next
      clearRetry()
      retryAttempt = 0
      applySnapshot([], 0, { force: true, resetChecking: true })
      void fetchSnapshot({ force: true, resetChecking: true })
    })

    onMount(() => {
      void fetchSnapshot({ force: true })
    })

    const refresh = async (input?: { providerID?: string }) => {
      setRefreshing(true)
      try {
        await client().modelStatus.refresh({
          ...(directory() ? { directory: directory() } : {}),
          modelStatusRefresh: input?.providerID ? { providerInstanceIds: [input.providerID] } : { all: true },
        })
      } catch {
        // 手动刷新失败不影响模型选择，也不代表连接断开：不要把圆点全部置灰。
      } finally {
        setRefreshing(false)
      }
    }

    return {
      get ready() {
        return store.ready
      },
      get enabled() {
        return store.enabled
      },
      get connected() {
        return store.connected
      },
      get refreshing() {
        return store.refreshing
      },
      get(providerID: string, modelID: string): ModelStatusValue | undefined {
        return store.models[modelKey(providerID, modelID)]
      },
      availability(providerID: string, modelID: string): ModelAvailability {
        return availabilityOf(store.models[modelKey(providerID, modelID)])
      },
      list(): ModelStatusValue[] {
        return Object.values(store.models)
      },
      checking(providerID: string): boolean {
        return isChecking(providerID)
      },
      refresh,
      refetch: fetchSnapshot,
    }
  },
})
