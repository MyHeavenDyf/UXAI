import { Show } from "solid-js"
import { useLanguage } from "@/context/language"
import type { WorkflowIntent } from "@/utils/workflow-intent"

/** Removable per-turn tag for the DSH workflow intent (not a named workflow). */
export function WorkflowIntentChip(props: {
  intent: WorkflowIntent | null
  onToggleMode: () => void
  onClear: () => void
}) {
  const language = useLanguage()
  return (
    <Show when={props.intent}>
      {(intent) => (
        <div
          data-workflow-intent-chip
          style={{ display: "flex", "align-items": "center", gap: "4px", "font-size": "12px" }}
        >
          <span>
            {language.t("workflow.intent.chip", {
              mode: language.t(
                intent().mode === "background" ? "workflow.intent.background" : "workflow.intent.foreground",
              ),
            })}
          </span>
          <button type="button" data-workflow-intent-toggle onClick={() => props.onToggleMode()}>
            {language.t("workflow.intent.toggle")}
          </button>
          <button
            type="button"
            data-workflow-intent-clear
            aria-label={language.t("workflow.intent.clear")}
            onClick={() => props.onClear()}
          >
            ×
          </button>
        </div>
      )}
    </Show>
  )
}
