import { createSignal, Show, onCleanup, type JSX } from "solid-js"

const STORAGE_KEY = "octo:canvas-onboarding"

/** 首次提示条（M12.1）：按用户记一次（localStorage），点「知道了」或首次点击画布元素后消失。 */
export function OnboardingTip(props: { hidden?: () => boolean }): JSX.Element {
  const [visible, setVisible] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    if (localStorage.getItem(STORAGE_KEY) !== "1") {
      timer = setTimeout(() => setVisible(true), 400)
    }
  } catch { /* localStorage 不可用时跳过 */ }

  const hide = () => {
    setVisible(false)
    try { localStorage.setItem(STORAGE_KEY, "1") } catch { /* ignore */ }
  }

  // 首次选中画布元素也触发隐藏（bridge 首次 od:model-edit-selected → design:element-selected 事件）
  const onElementSelected = () => hide()
  window.addEventListener("design:element-selected", onElementSelected)
  onCleanup(() => {
    window.removeEventListener("design:element-selected", onElementSelected)
    if (timer) clearTimeout(timer)
  })

  return (
    <Show when={visible() && !props.hidden?.()}>
      <div class="octo-onboarding-tip">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#2F6BFF" stroke-width="1.5" aria-hidden="true">
          <path d="M3 2.5l9 4.2-3.9 1.3L6.8 12z" stroke-linejoin="round" />
        </svg>
        <span>点击页面任意元素即可直接修改，双击改文字；点空白处取消选中</span>
        <button type="button" onClick={hide}>知道了</button>
      </div>
    </Show>
  )
}
