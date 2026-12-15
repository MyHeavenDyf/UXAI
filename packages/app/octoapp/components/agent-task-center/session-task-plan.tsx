import { Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import {
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  forceAgentTaskStep,
  getAgentTask,
  listAgentTasks,
  watchAgentTask,
  type AgentTaskPlan,
} from "@/context/agent-task"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { TaskPlanCard } from "./task-plan-card"

/**
 * In-session task plan card: shows the plan created by the DSH task tools for
 * this session and exposes the operator actions (continue/cancel/confirm/sign).
 * Renders nothing when the session has no plan.
 */
export function SessionTaskPlan(props: { sessionID?: string }) {
  const sdk = useSDK()
  const server = useServer()
  const client = createMemo(() => {
    const current = server.current
    return current ? createAgentTaskClient({ ...current.http, directory: sdk.directory }) : undefined
  })
  const [plan, setPlan] = createSignal<AgentTaskPlan>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()

  const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

  const run = async (action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>) => {
    const current = plan()
    const target = client()
    if (!current || !target) return
    setBusy(true)
    setError(undefined)
    try {
      setPlan(await action(target, current.planId))
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  createEffect(
    on(
      () => [props.sessionID, sdk.directory] as const,
      ([sessionID]) => {
        setPlan(undefined)
        setError(undefined)
        const target = client()
        if (!sessionID || !target) return undefined
        let disposed = false
        let unwatch: (() => void) | undefined
        void listAgentTasks(target, { sessionID, limit: 1 })
          .then((page) => {
            if (disposed) return
            const found = page.items[0]
            setPlan(found)
            if (!found) return
            unwatch = watchAgentTask(
              target,
              found.planId,
              () => {
                void getAgentTask(target, found.planId)
                  .then((next) => {
                    if (!disposed) setPlan(next)
                  })
                  .catch(() => undefined)
              },
              () => undefined,
            )
          })
          .catch((cause) => {
            if (!disposed) setError(message(cause))
          })
        onCleanup(() => {
          disposed = true
          unwatch?.()
        })
        return undefined
      },
    ),
  )

  return (
    <Show when={plan()}>
      {(current) => (
        <TaskPlanCard
          plan={current()}
          busy={busy()}
          error={error()}
          onRefresh={() => run((client, planId) => getAgentTask(client, planId))}
          onContinue={() => run((client, planId) => continueAgentTask(client, planId))}
          onCancel={() => run((client, planId) => cancelAgentTask(client, planId))}
          onForce={(stepId) => run((client, planId) => forceAgentTaskStep(client, planId, stepId))}
          onApprove={(stepId, input) => run((client, planId) => approveAgentTaskStep(client, planId, stepId, input))}
        />
      )}
    </Show>
  )
}
