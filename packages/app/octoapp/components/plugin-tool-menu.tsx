import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { JSX } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { useRuntimeComposition } from "@/utils/runtime-composition"
import type { PluginToolSelection } from "@/utils/plugin-tool-intent"

const panelStyle = {
  "margin": "4px 0 4px 22px",
  "padding": "6px",
  "border-radius": "8px",
  "background": "rgba(0,0,0,0.04)",
  "display": "flex",
  "flex-direction": "column",
  "gap": "2px",
  "max-height": "240px",
  "overflow": "auto",
} as const

/**
 * M15 T2.2: the `+ → 插件` entry lists the tools the current session can see
 * right now. Tool ownership is not exposed by the native tool list, so an
 * unmapped tool keeps its native name and is labelled "source unknown" rather
 * than guessed. Selecting one only adds a removable per-turn intent.
 */
export function PluginToolMenu(props: {
  sessionId?: string
  selection: PluginToolSelection | null
  active: boolean
  onToggle: () => void
  onSelect: (selection: PluginToolSelection) => void
  onClear: () => void
  onOpenPlugins?: () => void
  onClose?: () => void
}): JSX.Element {
  const language = useLanguage()
  const composition = useRuntimeComposition()
  const [tools, setTools] = createSignal<string[]>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let loadEpoch = 0

  const load = async () => {
    const sessionID = props.sessionId
    const epoch = ++loadEpoch
    setError(undefined)
    setTools(undefined)
    if (!sessionID) {
      setError(language.t("prompt.plugins.tools.noSession"))
      return
    }
    setLoading(true)
    try {
      const result = await composition.sessionTools(sessionID)
      if (epoch !== loadEpoch) return
      if (!result.live) {
        setError(language.t("prompt.plugins.tools.unavailable"))
        return
      }
      setTools(result.tools ?? [])
    } catch (cause) {
      if (epoch !== loadEpoch) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (epoch === loadEpoch) setLoading(false)
    }
  }

  createEffect(() => {
    if (props.active) void load()
  })
  createEffect(() => {
    props.sessionId
    loadEpoch += 1
    setTools(undefined)
    setError(undefined)
    setLoading(false)
  })
  onCleanup(() => {
    loadEpoch += 1
  })

  return (
    <>
      <button
        type="button"
        class="addon-menu-item"
        data-plugin-tool-menu
        aria-expanded={props.active}
        aria-haspopup="menu"
        onClick={() => props.onToggle()}
      >
        <span class="addon-menu-item-icon">
          <Icon name="settings-gear" size="small" />
        </span>
        <span class="addon-menu-item-text">{language.t("prompt.plugins.tools.menu")}</span>
        <Show when={props.selection}>
          <span aria-label={language.t("prompt.plugins.tools.selected")}>●</span>
        </Show>
        <Icon name="chevron-right" size="small" />
      </button>
      <Show when={props.active}>
        <div role="menu" aria-label={language.t("prompt.plugins.tools.menu")} style={panelStyle}>
          <Show when={loading()}>
            <div data-plugin-tools-loading>{language.t("prompt.plugins.tools.loading")}</div>
          </Show>
          <Show when={!loading() && error()}>
            <div role="alert" data-plugin-tools-error style={{ color: "var(--octo-danger, #d93025)" }}>
              {language.t("prompt.plugins.tools.error", { reason: error() ?? "" })}
            </div>
          </Show>
          <Show when={!loading() && !error() && tools()}>
            <Show
              when={(tools()?.length ?? 0) > 0}
              fallback={<div data-plugin-tools-empty>{language.t("prompt.plugins.tools.empty")}</div>}
            >
              <For each={tools()}>
                {(tool) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    data-plugin-tool-option={tool}
                    aria-checked={props.selection?.name === tool}
                    class="addon-menu-item"
                    onClick={() => {
                      props.onSelect({ name: tool })
                      if (props.onClose) props.onClose()
                      else props.onToggle()
                    }}
                  >
                    <span class="addon-menu-item-text">{tool}</span>
                    <span style={{ color: "var(--octo-text-tertiary, #999)", "font-size": "11px" }}>
                      {language.t("prompt.plugins.tools.sourceUnknown")}
                    </span>
                    <Show when={props.selection?.name === tool}>
                      <span>✓</span>
                    </Show>
                  </button>
                )}
              </For>
            </Show>
          </Show>
          <Show when={!loading()}>
            <button
              type="button"
              class="addon-menu-item"
              data-plugin-tools-manage
              onClick={() => {
                props.onOpenPlugins?.()
                props.onClose?.()
              }}
            >
              <span class="addon-menu-item-icon">
                <Icon name="settings-gear" size="small" />
              </span>
              <span class="addon-menu-item-text">{language.t("prompt.plugins.manage")}</span>
            </button>
          </Show>
        </div>
      </Show>
    </>
  )
}

export function PluginToolChip(props: {
  selection: PluginToolSelection | null
  onClear: () => void
}): JSX.Element {
  const language = useLanguage()
  return (
    <Show when={props.selection}>
      {(selection) => (
        <div data-plugin-tool-chip style={{ display: "flex", "align-items": "center", gap: "4px", "font-size": "12px" }}>
          <span>{language.t("prompt.plugins.tools.chip", { name: selection().name })}</span>
          <button
            type="button"
            data-plugin-tool-clear
            aria-label={language.t("prompt.plugins.tools.clear")}
            onClick={() => props.onClear()}
          >
            ×
          </button>
        </div>
      )}
    </Show>
  )
}
