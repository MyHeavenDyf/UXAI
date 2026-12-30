import { For, Show, createEffect, onCleanup, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { showOctoToast } from "../octo-toast"
import alertbSvg from "../../icons/alertb.svg"

const RING_RADIUS = 20
const SPINNER_SIZE = RING_RADIUS * 2 + 5
const RING_CENTER = SPINNER_SIZE / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const DOT_ANGLES = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)

/** 弹出框宽度：24 padding ×2 + 422 输入框 + 8 间距 + 复制按钮 + 提示行单行余量 */
const POPUP_WIDTH = 552
const POPUP_GAP = 4
const VIEWPORT_PADDING = 8

type SharePhase = "loading" | "done" | "error"

/** 锚定分享按钮的弹出选项框：
 *  右边框与按钮右边框对齐，顶部距按钮底部 4px，视口越界时翻转/夹取。 */
export function DialogShareArtifact(props: {
  anchorRect: { top: number; bottom: number; left: number; right: number }
  onClose: () => void
  /** 弹窗标题里的文件名（含扩展名） */
  fileName: string
  hint?: JSX.Element
  /** 挂载时调用：打包 + 上传，resolve 分享链接 */
  createLink: () => Promise<string>
  /** 点击该元素不触发关闭（分享按钮自身，用于 toggle） */
  ignoreRef?: () => HTMLElement | undefined
}): JSX.Element {
  let panelRef: HTMLDivElement | undefined
  const [state, setState] = createStore<{ phase: SharePhase; url: string; error: string }>({
    phase: "loading",
    url: "",
    error: "",
  })
  const [position, setPosition] = createStore({ top: 0, left: 0 })

  // 挂载即开始打包上传（组件仅在被打开时挂载）
  createEffect(() => {
    props.createLink().then(
      (url) => setState({ phase: "done", url }),
      (err) => setState({ phase: "error", error: err instanceof Error ? err.message : String(err) }),
    )
  })

  // 点击面板外 / 窗口失焦关闭（排除分享按钮自身，便于按钮 toggle）
  createEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelRef?.contains(target)) return
      if (props.ignoreRef?.()?.contains(target)) return
      props.onClose()
    }
    const onBlur = () => props.onClose()
    document.addEventListener("click", handler)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      document.removeEventListener("click", handler)
      window.removeEventListener("blur", onBlur)
    })
  })

  // 定位：右对齐按钮右边框 + 距按钮底部 4px；高度随 phase 变化，渲染后实测并重算；
  // 底部越界翻到按钮上方，仍越界夹回视口内。
  createEffect(() => {
    state.phase
    queueMicrotask(() => {
      const { top: anchorTop, bottom: anchorBottom, right: anchorRight } = props.anchorRect
      const vh = window.innerHeight
      const vw = window.innerWidth
      const height = panelRef?.offsetHeight ?? 120

      let left = anchorRight - POPUP_WIDTH
      left = Math.min(Math.max(left, VIEWPORT_PADDING), vw - POPUP_WIDTH - VIEWPORT_PADDING)

      let top = anchorBottom + POPUP_GAP
      if (top + height > vh - VIEWPORT_PADDING) top = anchorTop - POPUP_GAP - height
      if (top < VIEWPORT_PADDING) top = VIEWPORT_PADDING

      setPosition({ top, left })
    })
  })

  const copyLink = async () => {
    const copied = await navigator.clipboard?.writeText(state.url).then(() => true, () => false)
    if (!copied) {
      const textarea = document.createElement("textarea")
      textarea.value = state.url
      textarea.setAttribute("readonly", "")
      textarea.style.position = "fixed"
      textarea.style.opacity = "0"
      document.body.appendChild(textarea)
      textarea.select()
      const success = document.execCommand("copy")
      textarea.remove()
      if (!success) {
        showOctoToast({ title: "复制失败", variant: "error" })
        return
      }
    }
    showOctoToast({ title: "链接已复制" })
  }

  return (
    <Portal mount={document.body}>
      <div
        ref={panelRef}
        class="dialog-share-pop"
        style={{
          top: `${position.top}px`,
          left: `${position.left}px`,
          width: `min(${POPUP_WIDTH}px, calc(100vw - ${VIEWPORT_PADDING * 2}px))`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div class="dialog-share-heading">
          <h3 class="dialog-share-title" title={`分享 ${props.fileName}`}>分享 {props.fileName}</h3>
          <button type="button" class="dialog-share-close" aria-label="关闭分享弹窗" onClick={props.onClose}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
        <Show when={state.phase === "loading"}>
          <div class="dialog-share-loading">
            <svg class="dialog-share-spinner" width={SPINNER_SIZE} height={SPINNER_SIZE} viewBox={`0 0 ${SPINNER_SIZE} ${SPINNER_SIZE}`} aria-hidden="true">
              <For each={DOT_ANGLES}>
                {(angle) => (
                  <circle
                    cx={RING_CENTER + RING_RADIUS * Math.cos(angle)}
                    cy={RING_CENTER + RING_RADIUS * Math.sin(angle)}
                    r="2.5"
                    fill="#DFDFDF"
                  />
                )}
              </For>
              <circle
                class="dialog-share-arc"
                cx={RING_CENTER}
                cy={RING_CENTER}
                r={RING_RADIUS}
                fill="none"
                stroke="#0A59F7"
                stroke-width="5"
                stroke-linecap="round"
              />
            </svg>
            <p class="dialog-share-loading-text">加载中</p>
          </div>
        </Show>
        <Show when={state.phase === "done"}>
          <div class="dialog-share-row">
            <input class="dialog-share-url" type="text" readonly value={state.url} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" class="dialog-share-copy" onClick={() => void copyLink()}>复制</button>
          </div>
          <p class="dialog-share-hint">
            <img src={alertbSvg} width="16" height="16" alt="" />
            {props.hint ?? <>打开后，<span class="dialog-share-hint-em">任何W3用户</span>都可以通过链接访问该文档。关闭后链接失效无法访问</>}
          </p>
        </Show>
        <Show when={state.phase === "error"}>
          <p class="dialog-share-error" role="alert">{state.error}</p>
        </Show>
      </div>
      <style>{`
        .dialog-share-pop {
          position: fixed;
          padding: 24px;
          background: white;
          border-radius: 12px;
          box-shadow: 0px 16px 48px 0px rgba(0, 0, 0, 0.16);
          display: flex;
          flex-direction: column;
          z-index: 99999;
        }
        .dialog-share-heading {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 16px;
          gap: 16px;
        }
        .dialog-share-title {
          margin: 0;
          font-size: 16px;
          font-weight: bold;
          color: #191919;
          line-height: 24px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .dialog-share-close {
          width: 28px;
          height: 28px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          border: none;
          background: transparent;
          cursor: pointer;
          color: rgba(0, 0, 0, 0.6);
          border-radius: 4px;
        }
        .dialog-share-close:hover {
          color: #0a59f7;
        }
        .dialog-share-loading {
          display: flex;
          flex-direction: column;
          align-items: center;
          padding: 8px 0;
        }
        .dialog-share-loading-text {
          margin: 8px 0 0;
          font-size: 12px;
          color: rgba(0, 0, 0, 0.9);
          line-height: 20px;
          text-align: center;
        }
        .dialog-share-arc {
          stroke-dasharray: ${RING_CIRCUMFERENCE};
          animation: dialog-share-arc-grow 1.5s ease-in-out infinite;
        }
        @keyframes dialog-share-arc-grow {
          from { stroke-dashoffset: ${RING_CIRCUMFERENCE}; }
          to { stroke-dashoffset: 0; }
        }
        .dialog-share-row {
          display: flex;
          align-items: center;
        }
        .dialog-share-url {
          border: 1px solid rgba(0, 0, 0, 0.1);
          border-radius: 8px;
          width: 422px;
          max-width: 100%;
          height: 32px;
          box-sizing: border-box;
          padding: 0 12px;
          font-size: 14px;
          color: rgba(0, 0, 0, 0.9);
          text-overflow: ellipsis;
          white-space: nowrap;
          outline: none;
          flex: 0 1 422px;
          min-width: 0;
        }
        .dialog-share-copy {
          background: #0A59F7;
          color: white;
          line-height: 32px;
          border: none;
          border-radius: 8px;
          margin-left: 8px;
          padding: 0 16px;
          font-size: 14px;
          cursor: pointer;
          flex-shrink: 0;
        }
        .dialog-share-copy:hover {
          background: #0950de;
        }
        .dialog-share-copy:active {
          background: #0a55eb;
        }
        .dialog-share-hint {
          margin: 16px 0 0;
          color: rgba(0, 0, 0, 0.6);
          font-size: 14px;
          line-height: 22px;
        }
        .dialog-share-hint img {
          display: inline-block;
          vertical-align: -3px;
          margin-right: 4px;
        }
        .dialog-share-hint-em {
          color: #0A59F7;
        }
        .dialog-share-error {
          margin: 0;
          max-width: 422px;
          overflow-wrap: anywhere;
          font-size: 14px;
          line-height: 22px;
          color: #d93026;
        }
      `}</style>
    </Portal>
  )
}
