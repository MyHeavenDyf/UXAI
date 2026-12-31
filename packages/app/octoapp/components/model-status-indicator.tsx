import { Show } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { useLanguage } from "@/context/language"
import { useModelStatus, type ModelStatusValue } from "@/context/model-status"
import { modelStatusDisplayAvailability, modelStatusLines, modelStatusProbeOnly } from "@/utils/model-status-text"

/** Never throws: the status UI must not break model selection when unmounted. */
function useOptionalModelStatus() {
  try {
    return useModelStatus()
  } catch {
    return undefined
  }
}

/** Full, screen-reader friendly description of a model status. */
export function useModelStatusText() {
  const language = useLanguage()
  const status = useOptionalModelStatus()
  return (providerID: string, modelID: string) => {
    return modelStatusLines({
      value: status?.get(providerID, modelID),
      availability: status?.availability(providerID, modelID) ?? "unknown",
      checking: status?.checking(providerID) === true,
      connected: status ? status.connected !== false : true,
    })
      .map((line) => {
        const text =
          line.count === undefined
            ? language.t(line.key)
            : language.t(line.key, {
                count: line.count,
                ...(line.total === undefined ? {} : { total: line.total }),
              })
        return line.detail ? `${text} · ${line.detail}` : text
      })
      .join(" · ")
  }
}

/** 8px status dot. Never changes the alignment of the model name. */
export function ModelStatusDot(props: { providerID: string; modelID: string }) {
  const status = useOptionalModelStatus()
  const text = useModelStatusText()
  const value = () => status?.get(props.providerID, props.modelID)
  // 断连时一律显示未知,不沿用旧的绿色状态
  const availability = () =>
    modelStatusDisplayAvailability(
      value(),
      status?.availability(props.providerID, props.modelID) ?? "unknown",
    )
  const probeOnly = () => modelStatusProbeOnly(value(), status?.availability(props.providerID, props.modelID) ?? "unknown")
  // 本客户端占用不再决定颜色：改用外环表达"正在使用"，四色只留给服务健康与性能。
  const inUse = () => (status?.get(props.providerID, props.modelID)?.activeRequests ?? 0) > 0
  const label = () => text(props.providerID, props.modelID)
  return (
    // 固定宽度的槽位：功能关闭时不渲染圆点，但模型名称的对齐不能跳动。
    <span data-slot="model-status-slot" class="inline-flex size-2 shrink-0 items-center justify-center">
      <Show when={!status || status.enabled}>
        <span
          data-slot="model-status-dot"
          data-availability={availability()}
          data-probe-only={probeOnly()}
          data-in-use={inUse()}
          role="img"
          aria-label={label()}
          title={label()}
          tabIndex={0}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          class="size-2 shrink-0 rounded-full outline-none focus-visible:ring-1 focus-visible:ring-border-strong-base"
          classList={{
            "bg-icon-success-base": availability() === "available" && !probeOnly(),
            "bg-icon-warning-base": availability() === "busy",
            "bg-icon-critical-base": availability() === "unavailable",
            // 探活可达但尚未用真实推理验证：空心绿，和"已验证可用"的实心绿、
            // "状态未知/未列出"的灰色区分开。
            "border border-icon-success-base bg-transparent": probeOnly(),
            "border border-border-weak-base bg-transparent": availability() === "unknown" && !probeOnly(),
            "ring-1 ring-border-strong-base": inUse(),
          }}
        />
      </Show>
    </span>
  )
}

/** Status lines appended to the model tooltip. */
export function ModelStatusTooltipLine(props: { providerID: string; modelID: string }) {
  const status = useOptionalModelStatus()
  const text = useModelStatusText()
  return (
    <Show when={!status || status.enabled}>
      <div class="text-12-regular text-text-invert-base">{text(props.providerID, props.modelID)}</div>
    </Show>
  )
}

export function ModelStatusRefreshButton(props: { providerID?: string }) {
  const language = useLanguage()
  const status = useOptionalModelStatus()
  const label = () => (props.providerID ? language.t("model.status.refresh.provider") : language.t("model.status.refresh"))
  const busy = () => status?.refreshing === true || (props.providerID ? status?.checking(props.providerID) === true : false)
  if (!status) return null
  return (
    <Show when={status.enabled}>
      <Tooltip placement="top" value={label()}>
        <Button
          size="small"
          variant="ghost"
          icon="refresh"
          aria-label={label()}
          disabled={busy()}
          onClick={(event: MouseEvent) => {
            event.stopPropagation()
            void status.refresh(props.providerID ? { providerID: props.providerID } : undefined)
          }}
        >
          {language.t("model.status.refresh.short")}
        </Button>
      </Tooltip>
    </Show>
  )
}

export function ModelStatusProviderHeader(props: { name: string; providerID: string }) {
  return (
    <div class="flex items-center justify-between gap-2 w-full">
      <span class="truncate">{props.name}</span>
      <Show when={props.providerID}>
        <ModelStatusRefreshButton providerID={props.providerID} />
      </Show>
    </div>
  )
}

export type { ModelStatusValue }
