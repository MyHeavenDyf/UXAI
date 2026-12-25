/**
 * M11-0-13 / R-120: a model switch selected while a session is busy is queued by
 * the runtime and only applied before the next turn. The composer reads that
 * queued route back and tells the user it is pending; without this hint the
 * selection looks applied while the running turn still uses the old model.
 *
 * Every value shown comes from the runtime queue. A disabled runtime, an
 * unmapped session or a failed request is "nothing queued", never a fake hint.
 *
 * The hint only polls sessions served by the DSH runtime. In-tree sessions are
 * not runtime-mapped, so their queued-route lookup would answer 404 by design
 * and produce a failed-resource console error on every composer mount.
 */
import { useSync } from "@/context/sync"
import { isRuntimeSession } from "@/utils/runtime-capability"
import { useRuntimeComposition } from "@/utils/runtime-composition"
import { createQueuedModelSwitch } from "@/utils/queued-model-switch"
import { QueuedModelSwitchStatus, type QueuedModelSwitchTextKey } from "@/components/queued-model-switch-status"

export function QueuedModelSwitchHint(props: {
  sessionID?: string
  busy?: boolean
  t?: (key: QueuedModelSwitchTextKey, params?: Record<string, string | number>) => string
  pollMs?: number
}) {
  const sync = useSync()
  const composition = useRuntimeComposition()
  const state = createQueuedModelSwitch({
    sessionID: () => props.sessionID,
    busy: () => props.busy,
    enabled: () => isRuntimeSession(sync.session.get(props.sessionID ?? "")),
    load: (sessionID) => composition.queuedRoute(sessionID),
    pollMs: props.pollMs,
  })
  return <QueuedModelSwitchStatus queued={state.queued() ?? undefined} t={props.t} />
}
