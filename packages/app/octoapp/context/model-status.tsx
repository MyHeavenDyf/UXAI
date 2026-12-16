import { createSimpleContext } from "@opencode-ai/ui/context"
import { createMemo, createEffect, onCleanup, onMount } from "solid-js"
import { useParams } from "@solidjs/router"
import { decode64 } from "@/utils/base64"
import { modelKey } from "@/utils/model-key"
import { useGlobalSDK } from "@/context/global-sdk"
import { createModelStatusStore, type ModelAvailability, type ModelStatusValue } from "./model-status-store"

export type { ModelStatusValue, ModelAvailability } from "./model-status-store"

export const { use: useModelStatus, provider: ModelStatusProvider } = createSimpleContext({
  name: "ModelStatus",
  init: () => {
    const globalSDK = useGlobalSDK()
    const params = useParams()
    const directory = createMemo(() => decode64(params.dir) ?? "")
    const { store, applySnapshot, applyUpdate, setChecking, setConnected, setRefreshing, availabilityOf } =
      createModelStatusStore()

    const client = () => globalSDK.createClient({ directory: directory() || undefined, throwOnError: true })

    // 主动重拉(首屏 / 重连 / 服务重启)使用 force 重新建立基线:
    // 服务端重启后 sequence 会归零,不加 force 会把所有新事件当成过期事件丢弃。
    // 同时记录发起请求时的 store.version：响应回来前如果已经应用过更新的 SSE
    // 事件，则丢弃这个旧快照，避免强制快照把新状态覆盖回去。
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      if (retryTimer) clearTimeout(retryTimer)
    })
    const fetchSnapshot = async (options?: { force?: boolean; resetChecking?: boolean; retry?: boolean }) => {
      const version = store.version
      try {
        const result = await client().modelStatus.list(directory() ? { directory: directory() } : undefined)
        const data = result.data
        if (!data) return
        const applied = applySnapshot(data.models as ModelStatusValue[], data.sequence, {
          force: options?.force === true,
          ifVersion: version,
          resetChecking: options?.resetChecking,
        })
        // 重连期间可能先收到新的 SSE 事件；延迟再拉一次，拿到稳定后的完整快照。
        if (!applied && options?.force && options?.retry !== false) {
          retryTimer = setTimeout(() => {
            void fetchSnapshot({ force: true, resetChecking: true, retry: false })
          }, 100)
        }
      } catch {
        // 断开连接后不能继续展示旧的绿色状态
        setConnected(false)
      }
    }

    const unsubscribe = globalSDK.event.listen((event) => {
      const name = event.name
      if (directory() && name !== directory() && name !== "global") return
      const details = event.details as { type: string; properties?: Record<string, unknown> }
      const properties = details.properties ?? {}
      if (details.type === "model.status.updated") {
        applyUpdate(properties.status as ModelStatusValue, Number(properties.sequence ?? 0))
        return
      }
      if (details.type === "model.status.snapshot") {
        applySnapshot(properties.models as ModelStatusValue[], Number(properties.sequence ?? 0))
        return
      }
      if (details.type === "model.status.check.started") {
        setChecking(String(properties.providerInstanceId), true)
        return
      }
      if (details.type === "model.status.check.completed") {
        setChecking(String(properties.providerInstanceId), false)
        return
      }
      if (details.type === "server.connected") void fetchSnapshot({ force: true, resetChecking: true })
    })
    onCleanup(unsubscribe)

    // 切换 directory 时清掉旧目录的模型状态并重新建立基线；ModelStatusProvider
    // 挂在 Router 根部，路由变化不一定会重新挂载。
    let lastDirectory = directory()
    createEffect(() => {
      const next = directory()
      if (next === lastDirectory) return
      lastDirectory = next
      applySnapshot([], 0, { force: true, resetChecking: true })
      void fetchSnapshot({ force: true, resetChecking: true })
    })

    onMount(() => {
      void fetchSnapshot()
    })

    const refresh = async (input?: { providerID?: string }) => {
      setRefreshing(true)
      try {
        await client().modelStatus.refresh({
          ...(directory() ? { directory: directory() } : {}),
          modelStatusRefresh: input?.providerID ? { providerInstanceIds: [input.providerID] } : { all: true },
        })
      } catch {
        setConnected(false)
      } finally {
        setRefreshing(false)
      }
    }

    return {
      get ready() {
        return store.ready
      },
      get connected() {
        return store.connected
      },
      get refreshing() {
        return store.refreshing
      },
      /**
       * 后端关闭 model_status 时 /model-status 返回空 models；此时不应继续
       * 渲染灰色状态点，否则用户会误以为“状态未知”。
       */
      get enabled() {
        return !store.ready || Object.keys(store.models).length > 0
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
        return store.checking[providerID] === true
      },
      refresh,
      refetch: fetchSnapshot,
    }
  },
})
