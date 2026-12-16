import { Show, createMemo } from "solid-js"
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
      lines.push(language.t(reasonKey))
      if (value.activeRequests > 0) lines.push(language.t("model.status.inUse", { count: value.activeRequests }))
      if (availability === "busy" && value.healthConfidence === "low") {
        lines.push(language.t("model.status.serviceUnconfirmed"))
      }
    }
    if (status && !status.connected) lines.push(language.t("model.status.reason.networkError"))
    return lines.join(" · ")
  }
}

/** 8px status dot. Never changes the alignment of the model name. */
export function ModelStatusDot(props: { providerID: string; modelID: string }) {
  const status = useOptionalModelStatus()
  const text = useModelStatusText()
  const value = createMemo(() => status?.get(props.providerID, props.modelID))
  // 断连时一律显示未知,不沿用旧的绿色状态
  const availability = () => status?.availability(props.providerID, props.modelID) ?? "unknown"
  const label = () => text(props.providerID, props.modelID)
  return (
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

/** Refresh glyph rendered locally so the model status button does not depend on a shared icon rename. */
function RefreshIconButton(props: { label: string; disabled: boolean; onClick: (event: MouseEvent) => void }) {
  return (
    <button
      type="button"
      data-component="icon-button"
      data-variant="ghost"
      data-size="normal"
      class="size-6"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span data-component="icon" data-size="normal">
        <svg data-slot="icon-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M16.6667 10C16.6667 13.6819 13.6819 16.6667 10 16.6667C6.3181 16.6667 3.33333 13.6819 3.33333 10C3.33333 6.3181 6.3181 3.33333 10 3.33333C12.1333 3.33333 14.0667 4.33333 15.4 5.9M15.8333 2.5V6.66667H11.6667"
            stroke="currentColor"
            stroke-linecap="square"
            stroke-linejoin="round"
          />
        </svg>
      </span>
    </button>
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
        <RefreshIconButton
          label={label()}
          disabled={busy()}
          onClick={(event) => {
            event.stopPropagation()
            void status.refresh(props.providerID ? { providerID: props.providerID } : undefined)
          }}
        />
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
