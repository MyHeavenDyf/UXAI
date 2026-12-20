import { Show } from "solid-js"
import type { JSX } from "solid-js"
import {
  averageTtft,
  formatDuration,
  type RuntimeTokenUsage,
  type SessionStats,
} from "@/utils/runtime-composition"
import { useTaskText } from "./text"

export type AgentUsageProps = {
  usage?: RuntimeTokenUsage | null
  stats?: SessionStats
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
}

/**
 * M11-C-6 first slice: real session token usage and timing for the selected
 * agent. Reasoning/cost are not exposed by the DSH tokenUsage projection and
 * stay unknown; per-Goal aggregation and the global task center are open work.
 */
export function AgentUsage(props: AgentUsageProps): JSX.Element {
  const t = useTaskText(props.t)
  const hasUsage = () => props.usage !== undefined && props.usage !== null
  const hasStats = () => props.stats !== undefined
  return (
    <div data-agent-usage style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.usage.title")}
      </div>
      <Show when={props.loading}>
        <div data-agent-usage-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.usage.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div
          data-agent-usage-error
          style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
        >
          {t("task.usage.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && !hasUsage() && !hasStats()}>
        <div data-agent-usage-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.usage.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && (hasUsage() || hasStats())}>
        <div style={{ "margin-top": "6px", "font-size": "11px" }}>
          <Show when={hasUsage()}>
            <div data-agent-usage-input>
              {t("task.usage.input")} {props.usage?.uncachedInputTokens}
            </div>
            <div data-agent-usage-output>
              {t("task.usage.output")} {props.usage?.outputTokens}
            </div>
            <div data-agent-usage-cache-read>
              {t("task.usage.cacheRead")} {props.usage?.cacheReadTokens}
            </div>
            <div data-agent-usage-cache-write>
              {t("task.usage.cacheWrite")} {props.usage?.cacheWriteTokens}
            </div>
          </Show>
          <div data-agent-usage-reasoning>
            {t("task.usage.reasoning")} {t("task.inspector.unknown")}
          </div>
          <div data-agent-usage-cost>
            {t("task.usage.cost")} {t("task.inspector.unknown")}
          </div>
          <Show when={hasStats()}>
            <div data-agent-usage-turns>
              {t("task.usage.turns")} {props.stats?.turns}
            </div>
            <div data-agent-usage-steps>
              {t("task.usage.steps")} {props.stats?.steps}
            </div>
            <div data-agent-usage-llm>
              {t("task.usage.llm")} {formatDuration(props.stats?.llmMs)}
            </div>
            <div data-agent-usage-tools>
              {t("task.usage.tools")} {formatDuration(props.stats?.toolMs)}
            </div>
            <div data-agent-usage-ttft>
              {t("task.usage.ttft")} {formatDuration(averageTtft(props.stats))}
            </div>
            <div data-agent-usage-decode>
              {t("task.usage.decode")} {props.stats?.decodeTokens}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}
