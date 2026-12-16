import { createSimpleContext } from "@opencode-ai/ui/context"
import { createMemo, onCleanup, onMount } from "solid-js"
import { useParams } from "@solidjs/router"
import { decode64 } from "@/utils/base64"
import { modelKey } from "@/utils/model-key"
import { useGlobalSDK } from "@/context/global-sdk"
import { createModelStatusStore, type ModelStatusValue } from "./model-status-store"

export type { ModelStatusValue, ModelAvailability } from "./model-status-store"

export const { use: useModelStatus, provider: ModelStatusProvider } = createSimpleContext({
  name: "ModelStatus",
  init: () => {
    const globalSDK = useGlobalSDK()
    const params = useParams()
    const directory = createMemo(() => decode64(params.dir) ?? "")
    const { store, applySnapshot, applyUpdate, setChecking, setConnected, setRefreshing } = createModelStatusStore()

    const client = () => globalSDK.createClient({ directory: directory() || undefined, throwOnError: true })

    const fetchSnapshot = async () => {
      try {
        const result = await client().modelStatus.list(directory() ? { directory: directory() } : undefined)
        const data = result.data
        if (!data) return
        applySnapshot(data.models as ModelStatusValue[], data.sequence)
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
      if (details.type === "server.connected") void fetchSnapshot()
    })
    onCleanup(unsubscribe)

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
      get(providerID: string, modelID: string): ModelStatusValue | undefined {
        return store.models[modelKey(providerID, modelID)]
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
