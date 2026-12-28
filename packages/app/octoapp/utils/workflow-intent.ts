export type WorkflowIntent = { mode: "foreground" | "background" }

export const WORKFLOW_INTENT_PREFIX = "[Workflow intent]"

/**
 * M15 T4: a workflow selection is a per-turn intent, not user text and not a
 * named DSH workflow definition. It travels as a synthetic context part so the
 * model can decide whether to call the native `workflow` tool; selecting it is
 * not proof that a run started.
 */
export function workflowIntentPart(intent: WorkflowIntent | null | undefined) {
  if (!intent) return undefined
  return {
    type: "text" as const,
    text: `${WORKFLOW_INTENT_PREFIX} The user selected the DSH workflow tool for this turn (${intent.mode}). Consider using it when the request needs multi-agent orchestration; this note is not user-visible text.`,
    synthetic: true as const,
    metadata: { context: true as const, workflow: intent.mode },
  }
}

export function workflowIntentText(intent: WorkflowIntent | null | undefined) {
  return workflowIntentPart(intent)?.text
}
