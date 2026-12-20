/**
 * Presentational "model switch queued" hint (M11-0-13 / R-120). It has no
 * server access so the view can be rendered on its own; the line shown always
 * comes from the runtime's queued route.
 */
import { Show } from "solid-js"
import { queuedRouteLabel, type QueuedSwitch } from "@/utils/queued-model-switch"

export type QueuedModelSwitchTextKey = "session.modelSwitchQueued"

const fallback: Record<QueuedModelSwitchTextKey, string> = {
  "session.modelSwitchQueued": "Switching to {{model}} — takes effect on the next turn",
}

const resolve = (template: string, params?: Record<string, string | number>) => {
  if (!params) return template
  return Object.entries(params).reduce(
    (text, [key, value]) => text.replace(new RegExp(`{{\\s*${key}\\s*}}`, "g"), String(value)),
    template,
  )
}

export function QueuedModelSwitchStatus(props: {
  queued?: QueuedSwitch
  t?: (key: QueuedModelSwitchTextKey, params?: Record<string, string | number>) => string
}) {
  const text = (key: QueuedModelSwitchTextKey, params?: Record<string, string | number>) =>
    props.t?.(key, params) ?? resolve(fallback[key], params)

  return (
    <Show when={props.queued}>
      {(route) => (
        <div
          data-model-switch-queued
          role="status"
          aria-live="polite"
          style={{
            display: "flex",
            "align-items": "center",
            gap: "8px",
            margin: "0 12px",
            padding: "6px 10px",
            "border-radius": "var(--octo-radius-md, 8px)",
            border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
            background: "var(--octo-surface-page, #fff)",
            color: "var(--octo-text-primary, #191919)",
            "font-size": "12px",
          }}
        >
          <span
            aria-hidden="true"
            style={{ width: "6px", height: "6px", "border-radius": "50%", background: "var(--octo-warning, #b26a00)" }}
          />
          <span>{text("session.modelSwitchQueued", { model: queuedRouteLabel(route()) })}</span>
        </div>
      )}
    </Show>
  )
}
