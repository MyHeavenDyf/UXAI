import { For, Show, createMemo, createSignal } from "solid-js"
import type { JSX } from "solid-js"
import type { RuntimeTrace, RuntimeTraceEvent } from "@/utils/runtime-composition"
import { useTaskText } from "./text"

export type AgentTimelineProps = {
  trace?: RuntimeTrace
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
}

const clip = (value: string, max = 500) => (value.length > max ? `${value.slice(0, max)}…` : value)
const jsonText = (value: unknown) => {
  if (typeof value === "string") return clip(value)
  try {
    return clip(JSON.stringify(value) ?? String(value))
  } catch {
    return clip(String(value))
  }
}
const timeLabel = (time: number | undefined) => {
  if (time === undefined) return "—"
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? String(time) : date.toISOString()
}

/**
 * M11-C-3 first slice: real DSH events in log order, filterable by event type.
 *
 * The timeline reads the backend trace page; it does not synthesize events.
 * Agent/step filters, product plan events, cursor paging and reconnect remain
 * open work.
 */
export function AgentTimeline(props: AgentTimelineProps): JSX.Element {
  const t = useTaskText(props.t)
  const [typeFilter, setTypeFilter] = createSignal("all")
  const types = createMemo(() => [
    ...new Set(
      (props.trace?.events ?? [])
        .map((event) => event.type)
        .filter((type): type is string => typeof type === "string"),
    ),
  ])
  const events = createMemo(() => {
    const all = props.trace?.events ?? []
    return typeFilter() === "all" ? all : all.filter((event) => event.type === typeFilter())
  })
  return (
    <div data-agent-timeline style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.timeline.title")}
      </div>
      <Show when={props.loading}>
        <div data-agent-timeline-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.timeline.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div
          data-agent-timeline-error
          style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
        >
          {t("task.timeline.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && !props.trace}>
        <div data-agent-timeline-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.timeline.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error ? props.trace : undefined}>
        <>
            <div data-agent-timeline-filter style={{ "margin-top": "6px", display: "flex", gap: "6px", "align-items": "center" }}>
              <span style={{ "font-size": "11px" }}>{t("task.timeline.filter")}</span>
              <select
                value={typeFilter()}
                onChange={(event) => setTypeFilter(event.currentTarget.value)}
                style={{ "font-size": "11px" }}
              >
                <option value="all">{t("task.timeline.all")}</option>
                <For each={types()}>{(type) => <option value={type}>{type}</option>}</For>
              </select>
            </div>
            <Show
              when={events().length > 0}
              fallback={
                <div data-agent-timeline-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
                  {t("task.timeline.empty")}
                </div>
              }
            >
              <For each={events()}>
                {(event, index) => (
                  <div
                    data-agent-timeline-event={event.seq ?? index()}
                    data-agent-timeline-type={event.type ?? ""}
                    style={{ "margin-top": "6px", "font-size": "11px" }}
                  >
                    <div style={{ "font-weight": 600 }}>
                      {event.type ?? t("task.inspector.unknown")} · #{event.seq ?? "—"}
                    </div>
                    <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{timeLabel(event.time)}</div>
                    <Show when={event.data !== undefined}>
                      <div style={{ "white-space": "pre-wrap" }}>{jsonText(event.data)}</div>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
        </>
      </Show>
    </div>
  )
}
