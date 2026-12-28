import { For, Show, onCleanup, type JSX } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { groupFixItems, severityLabel, type CriticFixItem } from "../utils/critic-fix"

// SPEC-DES-014 §4.2:修改前的确认面板,以及采用时的覆盖确认。样式待设计师出稿。

/**
 * 弹出一个对话框并等待结果。用任何方式离开(按钮、关闭、Esc、点遮罩、被别的对话框顶掉、页面卸载)
 * 都会结束等待:以组件卸载为准 —— 被顶掉时 dialog 的 onClose 不会触发。
 */
export function askDialog(
  dialog: ReturnType<typeof useDialog>,
  render: (confirm: () => void) => JSX.Element,
): Promise<boolean> {
  return new Promise((resolve) => {
    let shown = false
    const Body = () => {
      shown = true
      onCleanup(() => resolve(false))
      return render(() => {
        resolve(true)
        dialog.close()
      })
    }
    dialog.show(() => <Body />)
    // 当前有不可关闭的对话框时 show 不生效
    if (!shown) resolve(false)
  })
}

function Actions(props: { confirmText: string; onConfirm: () => void }) {
  const dialog = useDialog()
  return (
    <div class="flex justify-end gap-2">
      <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>
        取消
      </Button>
      <Button
        variant="primary"
        size="large"
        class="delete-dialog-btn delete-dialog-btn-primary"
        onClick={props.onConfirm}
      >
        {props.confirmText}
      </Button>
    </div>
  )
}

export function CriticFixConfirmDialog(props: {
  fileName: string
  items: CriticFixItem[]
  sourceChanged: boolean
  onConfirm: () => void
}): JSX.Element {
  return (
    <Dialog title="确认修改" fit class="delete-dialog">
      <div class="flex flex-col gap-4" data-critic-fix-confirm="">
        <span class="text-14-regular text-text-strong">
          将修改「{props.fileName}」的 {props.items.length} 项问题
        </span>
        <div class="flex flex-col gap-3" style={{ "max-height": "min(360px, 45vh)", "overflow-y": "auto" }}>
          <For each={groupFixItems(props.items)}>
            {(group) => (
              <div class="flex flex-col gap-1">
                <span class="text-12-medium text-text-strong">
                  {group.label}（{group.items.length}）
                  <Show when={group.note}>
                    <span class="text-12-regular text-text-weak"> · {group.note}</span>
                  </Show>
                </span>
                <For each={group.items}>
                  {(item) => (
                    <div class="flex gap-2 text-12-regular text-text-base" style={{ "line-height": "20px" }}>
                      <span class="shrink-0" style={{ "min-width": "52px" }}>
                        第 {item.no} 条
                      </span>
                      <Show when={severityLabel(item.severity)}>
                        <span class="shrink-0">{severityLabel(item.severity)}</span>
                      </Show>
                      <span class="min-w-0" style={{ "overflow-wrap": "anywhere" }}>
                        {item.title}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
        <Show when={props.sourceChanged}>
          <span class="text-12-regular" style={{ color: "#b45309" }}>
            页面在评审后有改动，部分意见可能已不适用。
          </span>
        </Show>
        <span class="text-12-regular text-text-weak">在副本上修改，原页面不变，改完由你选择是否采用。</span>
        <Actions confirmText="开始修改" onConfirm={props.onConfirm} />
      </div>
    </Dialog>
  )
}

export function CriticFixAdoptDialog(props: {
  kind: "changed" | "missing"
  fileName: string
  onConfirm: () => void
}): JSX.Element {
  return (
    <Dialog title="采用修改后" fit class="delete-dialog">
      <div class="flex flex-col gap-4" data-critic-fix-adopt="">
        <span class="text-14-regular text-text-strong">
          {props.kind === "changed"
            ? `「${props.fileName}」在修改期间又被改过，采用修改稿会覆盖这些改动。覆盖前的内容会保留在历史记录里。`
            : `「${props.fileName}」已不存在，采用修改稿会重新创建这个文件。`}
        </span>
        <Actions confirmText={props.kind === "changed" ? "覆盖并采用" : "重新创建"} onConfirm={props.onConfirm} />
      </div>
    </Dialog>
  )
}
