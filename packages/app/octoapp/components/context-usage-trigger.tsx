import { Tooltip } from "@opencode-ai/ui/tooltip"
import { useLanguage } from "@/context/language"
import { ContextUsageCircle } from "./context-usage-circle"
import "./context-usage-trigger.css"

export function ContextUsageTrigger(props: {
  usage?: number
  tokens?: number
  limit?: number
  locale: string
  disabled: boolean
  onCompact: () => void
}) {
  const language = useLanguage()
  const unavailable = () => props.usage === undefined
  return (
    <Tooltip
      placement="top"
      gutter={8}
      arrow
      interactive
      contentClass="octo-context-usage-tooltip"
      value={
        <p>
          {language.t("contextUsage.tooltip.title")}
          {unavailable()
            ? language.t("contextUsage.tooltip.unavailable")
            : language.t("contextUsage.tooltip.used", { usage: props.usage! })}{" "}
          ({props.tokens?.toLocaleString(props.locale) ?? "--"}{" "}
          / {props.limit?.toLocaleString(props.locale) ?? "--"})
        </p>
      }
    >
      <button
        type="button"
        class="shrink-0 flex items-center justify-center"
        classList={{ "cursor-pointer": !props.disabled, "cursor-not-allowed": props.disabled }}
        style={{ "--border-weak-base": "rgba(0,0,0,0.1)", background: "transparent", border: "none", padding: "0" }}
        disabled={props.disabled}
        onClick={props.onCompact}
        aria-label={
          unavailable()
            ? language.t("contextUsage.aria.unavailable")
            : language.t("contextUsage.aria.used", { usage: props.usage! })
        }
      >
        <ContextUsageCircle percentage={props.usage} />
      </button>
    </Tooltip>
  )
}
