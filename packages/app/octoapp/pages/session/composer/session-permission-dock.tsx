import type { PermissionRequest } from "@opencode-ai/sdk/v2"
import { PermissionDialog } from "@/components/permission-dialog"

export function SessionPermissionDock(props: {
  request: PermissionRequest
  responding: boolean
  onDecide: (response: "once" | "always" | "reject") => void
  context?: { task?: string; project?: string; directory?: string }
}) {
  return (
    <PermissionDialog
      request={props.request}
      responding={props.responding}
      onDecide={props.onDecide}
      context={props.context}
    />
  )
}
