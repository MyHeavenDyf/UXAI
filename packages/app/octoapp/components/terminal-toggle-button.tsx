import type { JSX } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { useSessionLayout } from "@/pages/session/session-layout"

/** D12① / M11-0-6: visible terminal entry for the reachable session pages. */
export function TerminalToggleButton(props: { class?: string; style?: JSX.CSSProperties }) {
  const language = useLanguage()
  const { view } = useSessionLayout()
  return (
    <button
      type="button"
      onClick={() => view().terminal.toggle()}
      title={language.t("command.terminal.toggle")}
      aria-label={language.t("command.terminal.toggle")}
      aria-pressed={view().terminal.opened()}
      class={props.class}
      style={props.style}
    >
      <Icon name="terminal" class="size-4" />
    </button>
  )
}
