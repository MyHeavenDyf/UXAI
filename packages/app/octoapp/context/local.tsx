import { createSimpleContext } from "@opencode-ai/ui/context"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { useParams } from "@solidjs/router"
import { batch, createEffect, createMemo, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useModels } from "@/context/models"
import { useProviders } from "@/hooks/use-providers"
import { Persist, persisted } from "@/utils/persist"
import { warmRuntime } from "@/utils/runtime-warm"
import {
  cycleModelVariant,
  getConfiguredAgentVariant,
  getLegacyModelVariant,
  getModelRequest,
  getModelVariantPreference,
  getSessionVariantPreference,
  getSessionVariantMemory,
  getSessionVariantSnapshot,
  resolveModelVariant,
} from "./model-variant"
import { createModelSelection } from "./model-selection"
import { useSDK } from "./sdk"
import { useSync } from "./sync"

export type ModelKey = { providerID: string; modelID: string; variant?: string }

type State = {
  agent?: string
  model?: ModelKey
  variant?: string | null
  variantByModel?: Record<string, string>
}

type Saved = {
  session: Record<string, State | undefined>
}

const WORKSPACE_KEY = "__workspace__"
const handoff = new Map<string, State>()
const lastState = new Map<string, State>()

const handoffKey = (dir: string, id: string) => `${dir}\n${id}`

const migrate = (value: unknown) => {
  if (!value || typeof value !== "object") return { session: {} }

  const item = value as {
    session?: Record<string, State | undefined>
    pick?: Record<string, State | undefined>
  }

  if (item.session && typeof item.session === "object") return { session: item.session }
  if (!item.pick || typeof item.pick !== "object") return { session: {} }

  return {
    session: Object.fromEntries(Object.entries(item.pick).filter(([key]) => key !== WORKSPACE_KEY)),
  }
}

const clone = (value: State | undefined) => {
  if (!value) return undefined
  return {
    ...value,
    model: value.model ? { ...value.model } : undefined,
    variantByModel: value.variantByModel ? { ...value.variantByModel } : undefined,
  } satisfies State
}

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: () => {
    const params = useParams()
    const sdk = useSDK()
    const sync = useSync()
    const providers = useProviders()
    const models = useModels()

    const id = createMemo(() => params.id || undefined)
    const list = createMemo(() => sync.data.agent.filter((item) => item.mode !== "subagent" && !item.hidden))
    const connected = createMemo(() => new Set(providers.connected().map((item) => item.id)))

    const [saved, setSaved, , savedReady] = persisted(
      {
        ...Persist.workspace(sdk.directory, "model-selection", ["model-selection.v1"]),
        migrate,
      },
      createStore<Saved>({
        session: {},
      }),
    )

    const [store, setStore] = createStore<{
      current?: string
      draft?: State
      last?: {
        type: "agent" | "model" | "variant"
        agent?: string
        model?: ModelKey | null
        variant?: string | null
      }
    }>({
      current: list()[0]?.name,
      draft: undefined,
      last: undefined,
    })

    const validModel = (model: ModelKey) => {
      return !!models.find(model) && connected().has(model.providerID) && models.visible(model)
    }

    const firstModel = (...items: Array<() => ModelKey | undefined>) => {
      for (const item of items) {
        const model = item()
        if (!model) continue
        if (validModel(model)) return model
      }
    }

    const pickAgent = (name: string | undefined) => {
      const items = list()
      if (items.length === 0) return undefined
      return items.find((item) => item.name === name) ?? items[0]
    }

    createEffect(() => {
      const items = list()
      if (items.length === 0) {
        if (store.current !== undefined) setStore("current", undefined)
        return
      }
      if (items.some((item) => item.name === store.current)) return
      setStore("current", items[0]?.name)
    })

    const draftKey = (dir: string) => `${dir}\n__draft__`

    const scope = createMemo<State | undefined>(() => {
      const session = id()
      if (!session) return store.draft ?? lastState.get(draftKey(sdk.directory))
      return (
        saved.session[session] ??
        lastState.get(handoffKey(sdk.directory, session)) ??
        handoff.get(handoffKey(sdk.directory, session))
      )
    })

    createEffect(() => {
      const session = id()
      if (!session) return

      const key = handoffKey(sdk.directory, session)
      const next = handoff.get(key)
      if (!next) return
      if (saved.session[session] !== undefined) {
        handoff.delete(key)
        return
      }

      setSaved("session", session, clone(next))
      handoff.delete(key)
    })

    const configuredModel = () => {
      if (!sync.data.config.model) return
      // A model id may contain slashes (`provider/vendor/model`); only the
      // first segment is the provider (same rule as Provider.parseModel).
      const value = sync.data.config.model
      const slash = value.indexOf("/")
      if (slash <= 0 || slash === value.length - 1) return
      const providerID = value.slice(0, slash)
      const modelID = value.slice(slash + 1)
      const model = { providerID, modelID }
      if (validModel(model)) return model
    }

    const recentModel = () => {
      for (const item of models.recent.list()) {
        if (validModel(item)) return item
      }
    }

    const defaultModel = () => {
      const defaults = providers.default()
      for (const provider of providers.connected()) {
        const configured = defaults[provider.id]
        if (configured) {
          const model = { providerID: provider.id, modelID: configured }
          if (validModel(model)) return model
        }

        const first = models.list().find((model) => model.provider.id === provider.id)
        if (!first) continue
        const model = { providerID: provider.id, modelID: first.id }
        if (validModel(model)) return model
      }
    }

    const fallback = createMemo<ModelKey | undefined>(() => configuredModel() ?? recentModel() ?? defaultModel())

    const agent = {
      list,
      current() {
        return pickAgent(scope()?.agent ?? store.current)
      },
      set(name: string | undefined) {
        const item = pickAgent(name)
        if (!item) {
          setStore("current", undefined)
          return
        }

        batch(() => {
          setStore("current", item.name)
          setStore("last", {
            type: "agent",
            agent: item.name,
            model: item.model,
            variant: item.variant ?? null,
          })
          const prev = scope()
          const next = {
            ...prev,
            variantByModel: getSessionVariantMemory(prev),
            agent: item.name,
            model: item.model ?? prev?.model,
            variant: prev?.variant ?? selected(),
          } satisfies State
          const session = id()
          if (session) {
            setSaved("session", session, next)
            return
          }
          setStore("draft", next)
        })
      },
      move(direction: 1 | -1) {
        const items = list()
        if (items.length === 0) {
          setStore("current", undefined)
          return
        }

        let next = items.findIndex((item) => item.name === agent.current()?.name) + direction
        if (next < 0) next = items.length - 1
        if (next >= items.length) next = 0
        const item = items[next]
        if (!item) return
        agent.set(item.name)
      },
    }

    const current = () => {
      if (!savedReady()) return undefined
      const item = firstModel(
        () => scope()?.model,
        () => agent.current()?.model,
        fallback,
      )
      if (!item) return undefined
      return models.find(item)
    }

    const warmTarget = () => {
      const directory = sdk.directory
      const item = current()
      if (!directory || !item) return undefined
      return { directory, provider: item.provider.id, model: item.id }
    }

    // The DSH runtime starts lazily on the first prompt; start it while the
    // composer is open so the child process boot is not on the send path.
    createEffect(() => {
      const target = warmTarget()
      if (target) warmRuntime(sdk.url, target)
    })

    if (typeof document !== "undefined") {
      const onVisibility = () => {
        if (document.visibilityState !== "visible") return
        const target = warmTarget()
        if (target) warmRuntime(sdk.url, target, { force: true })
      }
      document.addEventListener("visibilitychange", onVisibility)
      onCleanup(() => document.removeEventListener("visibilitychange", onVisibility))
    }

    const configured = () => {
      const item = agent.current()
      const model = current()
      if (!item || !model) return undefined
      return getConfiguredAgentVariant({
        agent: { model: item.model, variant: item.variant },
        model: { providerID: model.provider.id, modelID: model.id, variants: model.variants },
      })
    }

    const legacyVariant = () => {
      const item = current()
      const key = item ? { providerID: item.provider.id, modelID: item.id } : undefined
      return getLegacyModelVariant({
        modelPreference: key ? models.variant.get(key) : undefined,
        previousPreference: models.variant.preferred(),
        previousPreferenceIsLegacy: models.variant.isLegacyPreference(),
        current: key,
        saved: scope()?.model,
        variant: scope()?.variant === undefined ? scope()?.model?.variant : scope()?.variant,
      })
    }

    createEffect(() => {
      if (!models.ready() || !savedReady()) return
      const item = current()
      const preference = legacyVariant()
      if (!item || preference === undefined) return
      batch(() => {
        models.variant.migrate({ providerID: item.provider.id, modelID: item.id }, preference)
      })
    })

    const selected = () => {
      const item = current()
      return getSessionVariantPreference({
        model: item ? { providerID: item.provider.id, modelID: item.id } : undefined,
        state: scope(),
        fallback: id() ? "none" : getModelVariantPreference(
          (item ? models.variant.get({ providerID: item.provider.id, modelID: item.id }) : undefined) ?? legacyVariant(),
          models.variant.preferred(),
        ),
      })
    }

    const snapshot = () => {
      const model = current()
      return {
        ...scope(),
        ...getSessionVariantSnapshot(scope(), selected()),
        agent: agent.current()?.name,
        model: model ? { providerID: model.provider.id, modelID: model.id } : undefined,
      } satisfies State
    }

    const write = (next: Partial<State>) => {
      const state = {
        ...(scope() ?? { agent: agent.current()?.name }),
        variantByModel: getSessionVariantMemory(scope()),
        variant: scope()?.variant ?? selected(),
        ...next,
      } satisfies State

      const session = id()
      if (session) {
        lastState.set(handoffKey(sdk.directory, session), clone(state)!)
        setSaved("session", session, state)
        return
      }
      lastState.set(draftKey(sdk.directory), clone(state)!)
      setStore("draft", state)
    }

    const recent = createMemo(() => models.recent.list().map(models.find).filter(Boolean))

    const model = {
      ready: models.ready,
      current,
      request() {
        const item = current()
        return getModelRequest(
          item ? { providerID: item.provider.id, modelID: item.id, variant: model.variant.current() } : undefined,
        )
      },
      recent,
      list: models.list,
      cycle(direction: 1 | -1) {
        const items = recent()
        const item = current()
        if (!item) return

        const index = items.findIndex((entry) => entry?.provider.id === item.provider.id && entry?.id === item.id)
        if (index === -1) return

        let next = index + direction
        if (next < 0) next = items.length - 1
        if (next >= items.length) next = 0

        const entry = items[next]
        if (!entry) return
        model.set({ providerID: entry.provider.id, modelID: entry.id }, { enable: true })
      },
      set: createModelSelection({
        select(item) {
          setStore("last", {
            type: "model",
            agent: agent.current()?.name,
            model: item ?? null,
            variant: selected(),
          })
          write({ model: item })
        },
        setVisibility: models.setVisibility,
        pushRecent: models.recent.push,
      }),
      visible(item: ModelKey) {
        return models.visible(item)
      },
      setVisibility(item: ModelKey, visible: boolean) {
        models.setVisibility(item, visible)
      },
      variant: {
        configured,
        selected,
        current() {
          return resolveModelVariant({
            variants: this.list(),
            selected: this.selected(),
            configured: this.configured(),
          })
        },
        list() {
          const item = current()
          if (!item?.variants) return []
          return Object.keys(item.variants)
        },
        set(value: string | undefined) {
          batch(() => {
            const model = current()
            if (!model) return
            const preference = value ?? "none"
            models.variant.set({ providerID: model.provider.id, modelID: model.id }, preference)
            models.variant.prefer(preference)
            setStore("last", {
              type: "variant",
              agent: agent.current()?.name,
              model: { providerID: model.provider.id, modelID: model.id },
              variant: preference,
            })
            write({
              variant: preference,
              variantByModel: {
                ...getSessionVariantMemory(scope()),
                [`${model.provider.id}/${model.id}`]: preference,
              },
            })
          })
        },
        cycle() {
          const items = this.list()
          if (items.length === 0) return
          const next = cycleModelVariant({
            variants: items,
            selected: this.selected(),
            configured: this.configured(),
          })
          if (next === undefined) return
          this.set(next)
        },
      },
    }

    const result = {
      slug: createMemo(() => base64Encode(sdk.directory)),
      model,
      agent,
      session: {
        reset() {
          setStore("draft", undefined)
        },
        promote(dir: string, session: string) {
          const next = clone(snapshot())
          if (!next) return

          if (dir === sdk.directory) {
            setSaved("session", session, next)
            setStore("draft", undefined)
            return
          }

          handoff.set(handoffKey(dir, session), next)
          setStore("draft", undefined)
        },
        restore(msg: { sessionID: string; agent: string; model: ModelKey }) {
          const session = id()
          if (!session) return
          if (msg.sessionID !== session) return
          if (saved.session[session] !== undefined) return
          if (handoff.has(handoffKey(sdk.directory, session))) return

          setSaved("session", session, {
            agent: msg.agent,
            model: msg.model,
            variant: msg.model?.variant ?? null,
            variantByModel: getSessionVariantMemory({ model: msg.model, variant: msg.model?.variant ?? null }),
          })
        },
      },
    }
    return result
  },
})
