import { createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { DateTime } from "luxon"
import { filter, firstBy, flat, groupBy, mapValues, pipe, uniqueBy, values } from "remeda"
import { createSimpleContext } from "@opencode-ai/ui/context"
import { useProviders } from "@/hooks/use-providers"
import { useGlobalSync } from "@/context/global-sync"
import {
  fetchModelsApi,
  hasApiModels,
  invalidateModelsApiCache,
  modelsApiAuthRevision,
  modelsApiListForProviders,
  modelsApiProviders,
  modelsApiToken,
  modelsApiUrl,
  modelsLocalListForProviders,
  publishedModelsApi,
  refreshRemoteModels,
  registerModelsApiRefresh,
} from "@/network/models-api"
import { authIdentityKey } from "@/context/auth"
import { Persist, persisted } from "@/utils/persist"
import { isProviderApiKeyMissing } from "@/utils/provider-api-key"

export type ModelKey = { providerID: string; modelID: string }

type Visibility = "show" | "hide"
type User = ModelKey & { visibility: Visibility; favorite?: boolean }
type Store = {
  user: User[]
  recent: ModelKey[]
  variant?: Record<string, string | undefined>
  reasoningPreference?: string
  reasoningPreferenceSource?: "user" | "legacy"
}

const RECENT_LIMIT = 5
const STARTUP_TOKEN_WAIT_MS = 30_000
const STARTUP_TOKEN_CHECK_MS = 250
const STARTUP_TOKEN_RETRY_MS = 2_000

function modelKey(model: ModelKey) {
  return `${model.providerID}:${model.modelID}`
}

function waitForStartupCheck(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      signal.removeEventListener("abort", abort)
      resolve()
    }
    const timer = window.setTimeout(done, STARTUP_TOKEN_CHECK_MS)
    const abort = () => {
      window.clearTimeout(timer)
      done()
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

export const { use: useModels, provider: ModelsProvider } = createSimpleContext({
  name: "Models",
  init: () => {
    const providers = useProviders()
    const globalSync = useGlobalSync()
    const mergeApiModels = (models: Awaited<ReturnType<typeof fetchModelsApi>>) => {
      const remoteProviders = modelsApiProviders(models, providers.all())
      globalSync.replaceProviders(remoteProviders)
      globalSync.invalidateProviders()
    }
    const [apiModels, setApiModels] = createSignal<Awaited<ReturnType<typeof fetchModelsApi>>>()
    const [refreshing, setRefreshing] = createSignal(false)
    const [refreshError, setRefreshError] = createSignal<unknown>()
    let refreshTask: Promise<boolean> | undefined

    const refreshApiModels = () => {
      if (!modelsApiUrl()) return Promise.resolve(false)
      if (refreshTask) return refreshTask
      const revision = modelsApiAuthRevision()
      const task = (async () => {
        setRefreshing(true)
        setRefreshError(undefined)
        try {
          await refreshRemoteModels()
          return modelsApiAuthRevision() === revision
        } catch (error) {
          if (modelsApiAuthRevision() === revision) setRefreshError(error)
          return false
        } finally {
          refreshTask = undefined
          setRefreshing(false)
        }
      })()
      refreshTask = task
      return task
    }

    const resetRemoteModels = () => {
      invalidateModelsApiCache()
      setApiModels(undefined)
      setRefreshError(undefined)
      // Drop only remote providers; local/custom providers stay untouched.
      globalSync.replaceProviders([])
    }

    const refreshStartupModels = async (signal: AbortSignal) => {
      const deadline = Date.now() + STARTUP_TOKEN_WAIT_MS
      let attemptedToken = ""
      let nextAttemptAt = 0

      while (!signal.aborted && Date.now() < deadline) {
        const token = modelsApiToken()
        if (token && (token !== attemptedToken || Date.now() >= nextAttemptAt)) {
          attemptedToken = token
          nextAttemptAt = Date.now() + STARTUP_TOKEN_RETRY_MS
          const success = await refreshApiModels()
          if (success && modelsApiToken() === token) return
        }
        await waitForStartupCheck(signal)
      }
    }

    let identity = authIdentityKey()
    const onAuthChanged = () => {
      const next = authIdentityKey()
      if (next === identity) return
      identity = next
      resetRemoteModels()
      // A fresh login/renewal gets its new catalog as soon as possible; the fetch layer
      // deduplicates the request with the login policy refresh if both run together.
      if (modelsApiToken() && !(import.meta.env.VITE_OCTO_LOGIN_REQUIRED === "true" && window.api && "checkAuthReady" in window.api)) {
        void refreshApiModels()
      }
    }

    onMount(() => {
      window.addEventListener("octo:auth-changed", onAuthChanged)
      onCleanup(() => window.removeEventListener("octo:auth-changed", onAuthChanged))
      const published = publishedModelsApi()
      if (published) {
        mergeApiModels(published)
        setApiModels(published)
      }
      if (import.meta.env.VITE_OCTO_LOGIN_REQUIRED === "true" && window.api && "checkAuthReady" in window.api) return
      const controller = new AbortController()
      void refreshStartupModels(controller.signal)
      onCleanup(() => controller.abort())
    })

    onCleanup(
      registerModelsApiRefresh(async (models) => {
        mergeApiModels(models)
        setApiModels(models)
      }),
    )

    const [store, setStore, _, ready] = persisted(
      Persist.global("model", ["model.v1"]),
      createStore<Store>({
        user: [],
        recent: [],
        variant: {},
      }),
    )

    const available = createMemo(() => {
      const api = apiModels()
      if (!hasApiModels(api)) return modelsLocalListForProviders(providers.connected())
      const remoteProviderIDs = new Set(
        Object.entries(api).map(([key, provider]) =>
          typeof provider?.id === "string" && provider.id ? provider.id : key,
        ),
      )
      const connected = providers.connected()
      return uniqueBy(
        [
          ...modelsApiListForProviders(api, connected),
          ...modelsLocalListForProviders(
            connected.filter((provider) => provider.source === "config" && !remoteProviderIDs.has(provider.id)),
          ),
        ],
        (model) => modelKey({ providerID: model.provider.id, modelID: model.id }),
      )
    })

    const release = createMemo(
      () =>
        new Map(
          available().map((model) => {
            const parsed = DateTime.fromISO(model.release_date)
            return [modelKey({ providerID: model.provider.id, modelID: model.id }), parsed] as const
          }),
        ),
    )

    const latest = createMemo(() =>
      pipe(
        available(),
        filter(
          (x) =>
            Math.abs(
              (release().get(modelKey({ providerID: x.provider.id, modelID: x.id })) ?? DateTime.invalid("invalid"))
                .diffNow()
                .as("months"),
            ) < 6,
        ),
        groupBy((x) => x.provider.id),
        mapValues((models) =>
          pipe(
            models,
            groupBy((x) => x.family),
            values(),
            (groups) =>
              groups.flatMap((g) => {
                const first = firstBy(g, [(x) => x.release_date, "desc"])
                return first ? [{ modelID: first.id, providerID: first.provider.id }] : []
              }),
          ),
        ),
        values(),
        flat(),
      ),
    )

    const latestSet = createMemo(() => new Set(latest().map((x) => modelKey(x))))

    const visibility = createMemo(() => {
      const map = new Map<string, Visibility>()
      for (const item of store.user) map.set(`${item.providerID}:${item.modelID}`, item.visibility)
      return map
    })

    const list = createMemo(() =>
      available().map((m) => ({
        ...m,
        name: m.name.replace("(latest)", "").trim(),
        latest: m.name.includes("(latest)"),
      })),
    )

    const find = (key: ModelKey) => list().find((m) => m.id === key.modelID && m.provider.id === key.providerID)

    function update(model: ModelKey, state: Visibility) {
      const index = store.user.findIndex((x) => x.modelID === model.modelID && x.providerID === model.providerID)
      if (index >= 0) {
        setStore("user", index, (current) => ({ ...current, visibility: state }))
        return
      }
      setStore("user", store.user.length, { ...model, visibility: state })
    }

    const visible = (model: ModelKey) => {
      if (isProviderApiKeyMissing(find(model)?.provider)) return false
      const key = modelKey(model)
      const state = visibility().get(key)
      if (state === "hide") return false
      if (state === "show") return true
      if (find(model)?.defaultDisabled) return false
      if (latestSet().has(key)) return true
      const date = release().get(key)
      if (!date?.isValid) return true
      return false
    }

    const setVisibility = (model: ModelKey, state: boolean) => {
      if (state && isProviderApiKeyMissing(find(model)?.provider)) return
      update(model, state ? "show" : "hide")
    }

    const push = (model: ModelKey) => {
      const uniq = uniqueBy([model, ...store.recent], (x) => `${x.providerID}:${x.modelID}`)
      if (uniq.length > RECENT_LIMIT) uniq.pop()
      setStore("recent", uniq)
    }

    const variantKey = (model: ModelKey) => `${model.providerID}/${model.modelID}`
    const getVariant = (model: ModelKey) => store.variant?.[variantKey(model)]

    const setVariant = (model: ModelKey, value: string | undefined) => {
      const key = variantKey(model)
      if (!store.variant) {
        setStore("variant", { [key]: value })
        return
      }
      setStore("variant", key, value)
    }

    return {
      ready,
      remote: {
        api: apiModels,
        loading: refreshing,
        error: refreshError,
        refresh: refreshApiModels,
      },
      list,
      find,
      apiKeyMissing: (model: ModelKey) => isProviderApiKeyMissing(find(model)?.provider),
      visible,
      setVisibility,
      recent: {
        list: createMemo(() => store.recent),
        push,
      },
      variant: {
        get: getVariant,
        set: setVariant,
        preferred: () => store.reasoningPreference,
        isLegacyPreference: () => store.reasoningPreferenceSource === "legacy",
        prefer: (value: string) => setStore({ reasoningPreference: value, reasoningPreferenceSource: "user" }),
        migrate: (model: ModelKey, value: string) => {
          setVariant(model, value)
          if (store.reasoningPreference !== undefined) return
          setStore({ reasoningPreference: value, reasoningPreferenceSource: "legacy" })
        },
      },
    }
  },
})
