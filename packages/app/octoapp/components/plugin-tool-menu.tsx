import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { JSX } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import {
  useRuntimeComposition,
  type RuntimePluginBundle,
  type RuntimePluginInfo,
} from "@/utils/runtime-composition"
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
  onOpenPlugins?: (tab?: "installed" | "discover") => void
  onClose?: () => void
}): JSX.Element {
  const language = useLanguage()
  const composition = useRuntimeComposition()
  const [tools, setTools] = createSignal<string[]>()
  const [sources, setSources] = createSignal<Record<string, { kind: "mcp"; server: string } | { kind: "builtin" }>>({})
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [status, setStatus] = createSignal<{
    failed: Array<{ name: string; diagnostic?: string }>
    disabled: number
    bundleErrors: Array<{ name: string; diagnostic?: string }>
  }>()
  const [statusError, setStatusError] = createSignal<string>()
  let loadEpoch = 0

  const loadStatus = async (epoch: number) => {
    setStatus(undefined)
    setStatusError(undefined)
    if (typeof composition.plugins !== "function") return
    try {
      const [pluginsResult, bundlesResult] = await Promise.all([
        composition.plugins("list-plugins") as Promise<{ plugins?: RuntimePluginInfo[] }>,
        composition.plugins("list-bundles") as Promise<{ bundles?: RuntimePluginBundle[] }>,
      ])
      if (epoch !== loadEpoch) return
      const plugins = pluginsResult.plugins ?? []
      setStatus({
        failed: plugins
          .filter((plugin) => plugin.fiberPhase === "failed")
          .map((plugin) => ({
            name: plugin.moduleName,
            ...(plugin.diagnostic === undefined ? {} : { diagnostic: plugin.diagnostic }),
          })),
        disabled: plugins.filter((plugin) => !plugin.enabled).length,
        bundleErrors: (bundlesResult.bundles ?? [])
          .filter((bundle) => bundle.error !== undefined)
          .map((bundle) => ({
            name: bundle.name,
            ...(bundle.error?.diagnostic === undefined ? {} : { diagnostic: bundle.error.diagnostic }),
          })),
      })
    } catch (cause) {
      if (epoch !== loadEpoch) return
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    }
  }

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
      const list = result.tools ?? []
      setTools(list)
      setSources(result.sources ?? {})
      if (list.length === 0) void loadStatus(epoch)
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
    if (!props.active || typeof composition.pluginEvents !== "function") return
    const controller = new AbortController()
    void composition
      .pluginEvents((event) => {
        if (event === "plugin-manager/changed") void load()
      }, controller.signal)
      .catch(() => {})
    onCleanup(() => controller.abort())
  })
  createEffect(() => {
    props.sessionId
    loadEpoch += 1
    setTools(undefined)
    setError(undefined)
    setLoading(false)
    setStatus(undefined)
    setStatusError(undefined)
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
              fallback={
                <div>
                  <div data-plugin-tools-empty>{language.t("prompt.plugins.tools.empty")}</div>
                  <Show when={statusError()}>
                    <div data-plugin-tools-status-error>
                      {language.t("prompt.plugins.tools.statusUnavailable", { reason: statusError() ?? "" })}
                    </div>
                  </Show>
                  <Show when={status()}>
                    {(current) => (
                      <div data-plugin-tools-reasons>
                        <Show when={current().failed.length > 0}>
                          <div>
                            {language.t("prompt.plugins.tools.failed", {
                              names: current()
                                .failed.map((plugin) =>
                                  plugin.diagnostic === undefined
                                    ? plugin.name
                                    : `${plugin.name} (${plugin.diagnostic})`,
                                )
                                .join(", "),
                            })}
                          </div>
                        </Show>
                        <Show when={current().disabled > 0}>
                          <div>{language.t("prompt.plugins.tools.disabled", { count: current().disabled })}</div>
                        </Show>
                        <Show when={current().bundleErrors.length > 0}>
                          <div>
                            {language.t("prompt.plugins.tools.bundleErrors", {
                              names: current()
                                .bundleErrors.map((bundle) =>
                                  bundle.diagnostic === undefined
                                    ? bundle.name
                                    : `${bundle.name} (${bundle.diagnostic})`,
                                )
                                .join(", "),
                            })}
                          </div>
                        </Show>
                      </div>
                    )}
                  </Show>
                </div>
              }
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
                      {(() => {
                        const source = sources()[tool]
                        if (!source) return language.t("prompt.plugins.tools.sourceUnknown")
                        return source.kind === "mcp"
                          ? language.t("prompt.plugins.tools.sourceMcp", { server: source.server })
                          : language.t("prompt.plugins.tools.sourceBuiltin")
                      })()}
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
            <Show when={!(tools() ?? []).includes("plugin_market")}>
              <div data-plugin-market-missing class="px-2 py-1 text-11-regular" style={{ color: "var(--octo-text-tertiary, #999)" }}>
                {language.t("prompt.plugins.marketMissing")}
              </div>
            </Show>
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
            <button
              type="button"
              class="addon-menu-item"
              data-plugin-market-discover
              onClick={() => {
                props.onOpenPlugins?.("discover")
                props.onClose?.()
              }}
            >
              <span class="addon-menu-item-text">{language.t("prompt.plugins.discover")}</span>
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
