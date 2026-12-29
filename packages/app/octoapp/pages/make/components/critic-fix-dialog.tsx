import { For, Show, onCleanup, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import {
  answerFixItems,
  groupFixItems,
  severityLabel,
  type CriticFixChoice,
  type CriticFixItem,
  type CriticFixPick,
} from "../utils/critic-fix"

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

const ROW: JSX.CSSProperties = { "line-height": "20px", "overflow-wrap": "anywhere" }

/** 一个问题的几种做法;默认选中第一种 */
function ChoiceField(props: {
  name: string
  choice: CriticFixChoice
  pick: CriticFixPick | undefined
  onPick: (pick: CriticFixPick) => void
}) {
  let input: HTMLInputElement | undefined
  const option = () => (!props.pick ? 0 : "option" in props.pick ? props.pick.option : -1)
  const other = () => (props.pick && "other" in props.pick ? props.pick.other : undefined)
  const radio = { "margin-top": "3px", "accent-color": "#0a59f7" }
  return (
    <div
      class="flex flex-col gap-1 text-12-regular text-text-base"
      role="radiogroup"
      aria-label={props.choice.question}
      style={{ "padding-left": "60px" }}
    >
      <Show when={props.choice.question}>
        <span class="text-text-weak" style={ROW}>
          {props.choice.question}
        </span>
      </Show>
      <For each={props.choice.options}>
        {(text, index) => (
          <label class="flex items-start gap-2 cursor-pointer" style={ROW}>
            <input
              type="radio"
              class="shrink-0"
              style={radio}
              name={props.name}
              checked={option() === index()}
              onChange={() => props.onPick({ option: index() })}
            />
            <span class="min-w-0">{text}</span>
          </label>
        )}
      </For>
      <div class="flex gap-2 items-start" style={ROW}>
        <label class="flex items-start gap-2 shrink-0 cursor-pointer">
          <input
            type="radio"
            class="shrink-0"
            style={radio}
            name={props.name}
            checked={other() !== undefined}
            onChange={() => {
              props.onPick({ other: input?.value ?? "" })
              input?.focus()
            }}
          />
          其他
        </label>
        <div class="flex flex-col flex-1 min-w-0">
          <input
            ref={input}
            type="text"
            class="w-full bg-transparent outline-none text-12-regular text-text-strong"
            style={{ "border-bottom": "1px solid rgba(0,0,0,0.2)", "line-height": "20px" }}
            aria-label="其他做法"
            placeholder="请输入希望的做法"
            onFocus={() => {
              if (other() === undefined) props.onPick({ other: input?.value ?? "" })
            }}
            onInput={(e) => props.onPick({ other: e.currentTarget.value })}
          />
          <Show when={other() !== undefined && !other()!.trim()}>
            <span class="text-text-weak">未填写，将按第一种做法修改</span>
          </Show>
        </div>
      </div>
    </div>
  )
}

export function CriticFixConfirmDialog(props: {
  fileName: string
  items: CriticFixItem[]
  sourceChanged: boolean
  onConfirm: (items: CriticFixItem[]) => void
}): JSX.Element {
  const [picks, setPicks] = createStore<Record<string, CriticFixPick | undefined>>({})
  const keyOf = (item: CriticFixItem, choice: number) => `${item.id}:${item.no}:${choice}`
  return (
    <Dialog title="确认修改" fit class="delete-dialog critic-fix-dialog">
      <div class="flex flex-col gap-4" data-critic-fix-confirm="">
        <span class="text-14-regular text-text-strong">
          将修改「{props.fileName}」的 {props.items.length} 项问题
        </span>
        <div class="flex flex-col gap-4" style={{ "max-height": "min(480px, 55vh)", "overflow-y": "auto" }}>
          <For each={groupFixItems(props.items)}>
            {(group) => (
              <div
                class="flex flex-col"
                style={{ gap: group.key === "choose" ? "16px" : "4px" }}
                data-critic-fix-group={group.key}
              >
                <span class="text-12-medium text-text-strong">
                  {group.label}（{group.items.length}）
                  <Show when={group.key === "choose"}>
                    <span class="text-12-regular text-text-weak"> · 默认选中第一种，可以直接开始</span>
                  </Show>
                </span>
                <For each={group.items}>
                  {(item) => (
                    <div class="flex flex-col gap-1">
                      <div class="flex gap-2 text-12-regular text-text-base" style={ROW}>
                        <span class="shrink-0" style={{ "min-width": "52px" }}>
                          第 {item.no} 条
                        </span>
                        <Show when={severityLabel(item.severity)}>
                          <span class="shrink-0">{severityLabel(item.severity)}</span>
                        </Show>
                        <span class="min-w-0 text-text-strong">
                          {item.title}
                          <Show when={item.group === "mock"}>
                            <span class="text-text-weak">（使用示例数据，上线前需替换为真实数据）</span>
                          </Show>
                        </span>
                      </div>
                      <For each={item.choices}>
                        {(choice, index) => (
                          <ChoiceField
                            name={`critic-fix-${keyOf(item, index())}`}
                            choice={choice}
                            pick={picks[keyOf(item, index())]}
                            onPick={(pick) => setPicks({ [keyOf(item, index())]: pick })}
                          />
                        )}
                      </For>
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
        <Actions
          confirmText="开始修改"
          onConfirm={() => props.onConfirm(answerFixItems(props.items, (item, choice) => picks[keyOf(item, choice)]))}
        />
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
