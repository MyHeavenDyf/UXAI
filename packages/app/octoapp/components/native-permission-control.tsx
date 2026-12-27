import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createSignal, For, on, onCleanup, Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { projectionUnit, useRuntimeComposition } from "@/utils/runtime-composition"

type PermissionSelection = { currentValue?: unknown }

type Preset = { value: string; label: string; description: string }

/**
 * M15 T11: the native current-session permission selector.
 *
 * The current value is read from DSH's `permissions` projection and switches go
 * through the native `/permission` command. This never writes the profile or
 * another session. A preset switch is confirmed first, then the projection is
 * re-read before the UI changes.
 */
export const NativePermissionControl: Component<{ sessionID: string }> = (props) => {
  const language = useLanguage()
  const composition = useRuntimeComposition()
  const sdk = useSDK()
  const sync = useSync()
  const dialog = useDialog()
  const [current, setCurrent] = createSignal<string | undefined>()
  const [busy, setBusy] = createSignal(false)

  let read = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const presets = (): Preset[] => [
    {
      value: "read-only",
      label: language.t("native.permission.readOnly"),
      description: language.t("native.permission.readOnly.description"),
    },
    {
      value: "workspace-write",
      label: language.t("native.permission.workspaceWrite"),
      description: language.t("native.permission.workspaceWrite.description"),
    },
  ]

  const currentLabel = () => {
    const value = current()
    if (value === "read-only") return language.t("native.permission.readOnly")
    if (value === "workspace-write") return language.t("native.permission.workspaceWrite")
    if (value === "danger-full-access") return language.t("native.permission.fullAccess")
    if (value === "auto") return language.t("native.permission.auto")
    if (value === "custom") return language.t("native.permission.custom")
    return value ?? ""
  }

  const load = async () => {
    const id = props.sessionID
    if (!id) return
    const ticket = ++read
    try {
      const projection = await composition.projection(id, "permissions")
      if (ticket !== read || id !== props.sessionID) return
      const selection = projectionUnit<PermissionSelection>(projection, "permissions")
      setCurrent(typeof selection?.currentValue === "string" ? selection.currentValue : undefined)
    } catch {
      if (ticket === read) setCurrent(undefined)
    }
  }

  const scheduleRefresh = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void load()
    }, 200)
  }

  createEffect(
    on(
      () => props.sessionID,
      (id) => {
        read += 1
        setCurrent(undefined)
        if (!id) return
        void load()
        const controller = new AbortController()
        void composition
          .events(
            id,
            (event) => {
              if (event === "permission/preset" || event === "sandbox/mode" || event === "approval/policy") {
                scheduleRefresh()
              }
            },
            controller.signal,
          )
          .catch(() => {})
        onCleanup(() => {
          controller.abort()
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
        })
      },
    ),
  )

  const apply = async (value: string) => {
    const id = props.sessionID
    if (!id || busy()) return
    setBusy(true)
    try {
      const agent = sync.session.get(id)?.agent
      const result = await sdk.client.session.command({
        sessionID: id,
        command: "permission",
        arguments: value,
        ...(agent === undefined ? {} : { agent }),
      })
      const data = result.data as {
        kind?: string
        text?: string
        result?: { kind?: string; text?: string }
        info?: { kind?: string; text?: string }
      } | undefined
      const error = result.error as { data?: { message?: string }; message?: string } | undefined
      const outcome = data?.result ?? data?.info ?? data
      if (result.error || outcome?.kind === "error") {
        throw new Error(
          error?.data?.message ??
            error?.message ??
            (outcome?.kind === "error" ? outcome.text : undefined) ??
            language.t("native.permission.failed"),
        )
      }
      await load()
    } catch (error) {
      showToast({
        title: language.t("native.permission.failed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  const confirm = (preset: Preset) => {
    dialog.show(() => (
      <Dialog title={language.t("native.permission.confirmTitle")} fit class="delete-dialog">
        <div class="flex flex-col gap-4">
          <span class="text-14-regular text-text-strong">
            {language.t("native.permission.confirm", { preset: preset.label })}
          </span>
          <span class="text-12-regular text-text-weak">{preset.description}</span>
          <span class="text-12-regular text-text-weak">{language.t("native.permission.impact")}</span>
          <span class="text-12-regular text-text-weak">{language.t("native.permission.scope")}</span>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                dialog.close()
                void apply(preset.value)
              }}
            >
              {language.t("native.permission.confirmAction")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  return (
    <Show when={current()}>
      <div data-native-permission-control class="flex flex-col gap-2 rounded-[8px] bg-[rgba(0,0,0,0.03)] p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-12-medium text-text-strong">{language.t("native.permission.title")}</span>
          <span data-native-permission-current class="text-11-regular text-text-weak">
            {language.t("native.permission.current", { preset: currentLabel() })}
          </span>
        </div>
        <div class="flex flex-wrap gap-1">
          <For each={presets()}>
            {(preset) => (
              <button
                type="button"
                data-native-permission-preset={preset.value}
                class={`rounded-[4px] px-2 py-1 text-11-regular ${
                  current() === preset.value
                    ? "bg-[#191919] text-white"
                    : "bg-[#F3F3F3] text-[#191919] hover:bg-[#E8E8E8]"
                }`}
                disabled={busy() || current() === preset.value}
                title={preset.description}
                onClick={() => confirm(preset)}
              >
                {preset.label}
              </button>
            )}
          </For>
        </div>
        <span class="text-10-regular text-text-weaker">{language.t("native.permission.scope")}</span>
      </div>
    </Show>
  )
}
