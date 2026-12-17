import { Show } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { useLanguage } from "@/context/language"
import { useModelStatus, type ModelStatusValue } from "@/context/model-status"

const REASON_KEYS = {
  IDLE: "model.status.reason.idle",
  LOCAL_REQUEST_ACTIVE: "model.status.reason.localActive",
  LOCAL_REQUEST_QUEUED: "model.status.reason.localQueued",
  PROVIDER_BUSY: "model.status.reason.providerBusy",
  PROVIDER_RATE_LIMITED: "model.status.reason.rateLimited",
  HIGH_LATENCY: "model.status.reason.highLatency",
  AUTH_FAILED: "model.status.reason.authFailed",
  QUOTA_EXHAUSTED: "model.status.reason.quotaExhausted",
  MODEL_NOT_FOUND: "model.status.reason.modelNotFound",
  MODEL_ACCESS_DENIED: "model.status.reason.accessDenied",
  MODEL_NOT_LISTED: "model.status.reason.notListed",
  LOCAL_SPEED_SLOW: "model.status.reason.localSpeedSlow",
  PROVIDER_UNAVAILABLE: "model.status.reason.providerUnavailable",
  NETWORK_ERROR: "model.status.reason.networkError",
  REQUEST_TIMEOUT: "model.status.reason.timeout",
  PROVIDER_ERROR_TRANSIENT: "model.status.reason.transient",
  STATUS_STALE: "model.status.reason.stale",
  CHECKING: "model.status.checking",
  STATUS_UNKNOWN: "model.status.reason.unknown",
} as const

const AVAILABILITY_KEYS = {
  available: "model.status.available",
  busy: "model.status.busy",
  unavailable: "model.status.unavailable",
  unknown: "model.status.unknown",
} as const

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
    const value = status?.get(providerID, modelID)
    const availability = status?.availability(providerID, modelID) ?? "unknown"
    const lines = [language.t(AVAILABILITY_KEYS[availability])]
    if (status?.checking(providerID)) lines.push(language.t("model.status.checking"))
    if (value && status?.connected !== false) {
      const reasonKey = REASON_KEYS[value.reasonCode as keyof typeof REASON_KEYS] ?? "model.status.reason.unknown"
      // 速度原因本身已表达"变慢"，把实测详情直接接在后面，避免重复一行。
      const detail = value.reasonCode === "LOCAL_SPEED_SLOW" && value.speedDetail ? ` · ${value.speedDetail}` : ""
      lines.push(`${language.t(reasonKey)}${detail}`)
      if (value.activeRequests > 0) lines.push(language.t("model.status.inUse", { count: value.activeRequests }))
      if (availability === "busy" && value.healthConfidence === "low") {
        lines.push(language.t("model.status.serviceUnconfirmed"))
      }
    }
    // 本地占用时 reason 是 LOCAL_REQUEST_*，速度信息单独补一行；必须写明是本地实测。
    if (value?.speed === "slow" && value.reasonCode !== "LOCAL_SPEED_SLOW") {
      const detail = value.speedDetail ? ` · ${value.speedDetail}` : ""
      lines.push(`${language.t("model.status.speed.slow")}${detail}`)
    }
    if (status && !status.connected) lines.push(language.t("model.status.reason.networkError"))
    return lines.join(" · ")
  }
}

/** 8px status dot. Never changes the alignment of the model name. */
export function ModelStatusDot(props: { providerID: string; modelID: string }) {
  const status = useOptionalModelStatus()
  const text = useModelStatusText()
  // 断连时一律显示未知,不沿用旧的绿色状态
  const availability = () => status?.availability(props.providerID, props.modelID) ?? "unknown"
  const label = () => text(props.providerID, props.modelID)
  return (
    // 固定宽度的槽位：功能关闭时不渲染圆点，但模型名称的对齐不能跳动。
    <span data-slot="model-status-slot" class="inline-flex size-2 shrink-0 items-center justify-center">
      <Show when={!status || status.enabled}>
        <span
          data-slot="model-status-dot"
          data-availability={availability()}
          role="img"
          aria-label={label()}
          title={label()}
          tabIndex={0}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          class="size-2 shrink-0 rounded-full outline-none focus-visible:ring-1 focus-visible:ring-border-strong-base"
          classList={{
            "bg-icon-success-base": availability() === "available",
            "bg-icon-warning-base": availability() === "busy",
            "bg-icon-critical-base": availability() === "unavailable",
            "bg-border-weak-base": availability() === "unknown",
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
