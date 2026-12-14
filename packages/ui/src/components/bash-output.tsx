import { createMemo, createSignal } from "solid-js"
import stripAnsi from "strip-ansi"
import { useI18n } from "../context/i18n"
import { Tooltip } from "./tooltip"
import { IconButton } from "./icon-button"

export function BashOutput(props: { command?: string; output?: string }) {
  const i18n = useI18n()
  const text = createMemo(() => {
    const cmd = props.command ?? ""
    const out = stripAnsi(props.output || "")
    return `$ ${cmd}${out ? "\n\n" + out : ""}`
  })
  const [copied, setCopied] = createSignal(false)

  const handleCopy = async () => {
    const content = text()
    if (!content) return
    await navigator.clipboard.writeText(content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div data-component="bash-output">
      <div data-slot="bash-copy">
        <Tooltip value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copy")} placement="top" gutter={4}>
          <IconButton
            icon={copied() ? "check" : "copy"}
            size="small"
            variant="secondary"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleCopy}
            aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copy")}
          />
        </Tooltip>
      </div>
      <div data-slot="bash-scroll" data-scrollable>
        <pre data-slot="bash-pre">
          <code>{text()}</code>
        </pre>
      </div>
    </div>
  )
}
