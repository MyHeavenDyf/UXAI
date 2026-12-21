/** Cross-component link from the Task Plan Dock/Card into the titlebar workbench. */
export const WORKBENCH_INSPECT_STEP_EVENT = "octo-agent-workbench-inspect-step"

export type WorkbenchInspectStepDetail = {
  planId?: string
  stepId: string
}

export function openWorkbenchStep(planId: string | undefined, stepId: string) {
  if (typeof window === "undefined") return
  const detail: WorkbenchInspectStepDetail = { stepId, ...(planId === undefined ? {} : { planId }) }
  window.dispatchEvent(new CustomEvent<WorkbenchInspectStepDetail>(WORKBENCH_INSPECT_STEP_EVENT, { detail }))
}
