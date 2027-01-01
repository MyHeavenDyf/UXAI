import { createResource, type Accessor } from "solid-js"

/**
 * C02: the DSH workflow tool family is optional, and DSH 0.4 removed it
 * outright (`tool-workflow/*` events stay log-only for old sessions).
 *
 * A workflow selection travels as a hidden context part that invites the model
 * to call the native `workflow` tool, so offering the entry — or injecting the
 * part — while the tool is not mounted only produces an intent the runtime
 * cannot honour. Availability therefore comes from the session's real tool
 * list, never from a version check.
 */
export const WORKFLOW_TOOL_NAME = "workflow"

export type SessionToolsResult = { live: boolean; tools?: string[] }

/**
 * Fail-closed: only a live session that really lists the tool counts as
 * available. A cold session (`live: false`), a failed read and a session that
 * does not exist all answer "unavailable".
 */
export function workflowToolAvailable(result: SessionToolsResult | undefined): boolean {
  if (!result?.live) return false
  return (result.tools ?? []).includes(WORKFLOW_TOOL_NAME)
}

/**
 * Session-scoped availability for one composer.
 *
 * Without a session the answer is "unavailable": nothing proves the tool is
 * mounted, so the entry stays hidden instead of sending an intent the runtime
 * may not be able to honour. A read failure is treated the same way; the
 * caller can refetch when the plugin manager reports a change.
 */
export function createWorkflowAvailability(
  sessionID: Accessor<string | undefined>,
  fetchTools: (sessionID: string) => Promise<SessionToolsResult>,
) {
  const [result, { refetch }] = createResource(sessionID, async (id) => {
    try {
      return await fetchTools(id)
    } catch {
      return undefined
    }
  })
  return { available: () => workflowToolAvailable(result()), refetch }
}
