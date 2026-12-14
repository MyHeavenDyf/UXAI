import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useDialog } from "@opencode-ai/ui/context/dialog"

/** notice：额外提醒（如内嵌页打开的编辑会话：草稿放在哪、删了会怎样），可不传 */
export function DialogDeleteSession(props: { name: string; kind?: "画布" | "对话"; notice?: string; onDelete: () => Promise<unknown> }) {
  const language = useLanguage()
  const dialog = useDialog()

  const [state, setState] = createStore({ busy: false, error: "" })
  const handleDelete = async () => {
    if (state.busy) return
    setState({ busy: true, error: "" })
    await props.onDelete().then(() => dialog.close()).catch((error: unknown) => setState("error", error instanceof Error ? error.message : "删除失败，请重试"))
    setState("busy", false)
  }

  return (
    <Dialog title={props.kind ? `确定删除该${props.kind}吗` : language.t("session.delete.title")} fit class="delete-dialog">
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-1">
          <span class="text-14-regular text-text-strong">
            {props.kind ? `删除后，该${props.kind}将从列表中消失。此操作不可撤销。` : language.t("session.delete.confirm", { name: props.name })}
          </span>
          {props.notice && <span class="text-13-regular text-text-weak">{props.notice}</span>}
        </div>
        <Show when={state.error}><p role="alert">{state.error}</p></Show>
        <div class="flex justify-end gap-2">
          <Button variant="ghost" size="large" class="delete-dialog-btn" disabled={state.busy} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" size="large" class="delete-dialog-btn delete-dialog-btn-primary" disabled={state.busy} onClick={handleDelete}>
            {language.t("session.delete.button")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
