import { onCleanup, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { MakeGroupsContextValue } from "@/context/make-groups"
import type { MakeGroup } from "@/hooks/use-make-groups"
import type { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { showToast } from "@opencode-ai/ui/toast"
import { IconFolder } from "@/pages/make/icons/design-files-icons"
import { tracker } from "@/utils/tracker"
import { boardErrorMessage } from "./board/studio-board-api"

export function showStudioGroupDialog(props: {
  dialog: ReturnType<typeof useDialog>
  groups: MakeGroupsContextValue
  mode: "conversation" | "board"
  group?: MakeGroup
  sessionID?: string
  onCreated?: () => void
}) {
  props.dialog.show(() =>
    untrack(() => {
      const [state, setState] = createStore({
        name: props.group?.name ?? "",
        submitting: false,
        error: "",
        createdID: "",
        savedName: "",
      })
      let disposed = false
      onCleanup(() => {
        disposed = true
      })
      const validation = () => {
        if (state.name.length > 50) return "分组名称不得超过50个字符"
        const name = state.name.trim().toLowerCase()
        return props.groups.groups.some(
          (group) =>
            group.id !== props.group?.id && group.id !== state.createdID && group.name.trim().toLowerCase() === name,
        )
          ? "该分组名称已存在"
          : ""
      }
      async function submit() {
        if (state.submitting || !state.name.trim() || validation()) return
        const name = state.name.trim()
        setState({ submitting: true, error: "" })
        await (async () => {
          if (props.group) {
            await props.groups.renameGroup(props.group.id, name)
            tracker.interaction({ module: "studio", name: "rename-group" })
            return
          }
          if (!state.createdID) {
            const id = await props.groups.addGroup(name, props.mode)
            if (!id) throw new Error("新建分组失败，请重试")
            setState({ createdID: id, savedName: name })
          }
          if (name !== state.savedName) {
            await props.groups.renameGroup(state.createdID, name)
            setState("savedName", name)
          }
          if (props.sessionID) await props.groups.moveSessionToGroup(props.sessionID, state.createdID)
          props.groups.expandGroup(state.createdID)
          if (!disposed) props.onCreated?.()
          tracker.interaction({ module: "studio", name: props.sessionID ? "create-group-for-session" : "create-group" })
        })()
          .then(() => {
            if (!disposed) props.dialog.close()
          })
          .catch((error: unknown) => {
            if (disposed) return
            const message = boardErrorMessage(error, props.group ? "分组重命名失败，请重试" : "创建分组失败，请重试")
            setState({ submitting: false, error: message })
            showToast({ title: message })
          })
      }
      return (
        <Dialog title={props.group ? "编辑分组" : "创建分组"} fit class="create-group-dialog">
          <div class="flex flex-col gap-3">
            <div data-component="input" data-variant="normal">
              <label data-slot="input-label">分组名称</label>
              <div data-slot="input-wrapper">
                <IconFolder size={16} class="create-group-input-icon" />
                <input
                  data-slot="input-input"
                  placeholder="请输入分组名称"
                  value={state.name}
                  disabled={state.submitting}
                  onInput={(event) => setState({ name: event.currentTarget.value, error: "" })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.isComposing) return
                    event.preventDefault()
                    void submit()
                  }}
                  autofocus
                />
              </div>
              <Show when={state.error || validation()}>
                <div
                  role="alert"
                  data-slot="input-error"
                  style={{ color: "#ed4831", position: "absolute", top: "100%", left: "0", "margin-top": "4px" }}
                >
                  {state.error || validation()}
                </div>
              </Show>
            </div>
            <div class="flex justify-end gap-2 items-end create-group-actions">
              <Button
                variant="ghost"
                size="large"
                class="create-group-cancel-btn"
                disabled={state.submitting}
                onClick={() => props.dialog.close()}
              >
                取消
              </Button>
              <Button
                variant="primary"
                size="large"
                class="create-group-create-btn"
                disabled={state.submitting || !state.name.trim() || !!validation()}
                onClick={() => void submit()}
              >
                {state.submitting ? (props.group ? "保存中…" : "创建中…") : props.group ? "保存" : "创建分组"}
              </Button>
            </div>
          </div>
        </Dialog>
      )
    }),
  )
}
