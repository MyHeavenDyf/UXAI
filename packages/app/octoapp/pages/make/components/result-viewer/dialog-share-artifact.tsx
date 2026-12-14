import { For, Show, createEffect, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { showOctoToast } from "../octo-toast"
import alertbSvg from "../../icons/alertb.svg"

const RING_RADIUS = 20
const SPINNER_SIZE = RING_RADIUS * 2 + 5
const RING_CENTER = SPINNER_SIZE / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const DOT_ANGLES = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)

type SharePhase = "loading" | "done" | "error"

export function DialogShareArtifact(props: {
  open: boolean
  onClose: () => void
  /** 弹窗标题里的文件名（含扩展名） */
  fileName: string
  /** 打开时调用：打包 + 上传，resolve 分享链接 */
  createLink: () => Promise<string>
}): JSX.Element {
  const [state, setState] = createStore<{ phase: SharePhase; url: string; error: string }>({
    phase: "loading",
    url: "",
    error: "",
  })

  createEffect(() => {
    if (!props.open) return
    setState({ phase: "loading", url: "", error: "" })
    props.createLink().then(
      (url) => setState({ phase: "done", url }),
      (err) => setState("error", err instanceof Error ? err.message : String(err)),
    )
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
    <Show when={props.open}>
      <Portal mount={document.body}>
        <div class="dialog-share-overlay" onClick={props.onClose}>
          <div class="dialog-share" onClick={(e) => e.stopPropagation()}>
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
                打开后，<span class="dialog-share-hint-em">任何W3用户</span>都可以通过链接访问该文档。关闭后链接失效无法访问
              </p>
            </Show>
            <Show when={state.phase === "error"}>
              <p class="dialog-share-error" role="alert">{state.error}</p>
            </Show>
          </div>
        </div>
        <style>{`
          .dialog-share-overlay {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.4);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 10000;
          }
          .dialog-share {
            padding: 24px;
            background: white;
            border-radius: 12px;
            box-shadow: 0px 16px 48px 0px rgba(0, 0, 0, 0.16);
            margin-bottom: 16px;
            display: flex;
            flex-direction: column;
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
            display: flex;
            align-items: center;
            gap: 4px;
            margin: 16px 0 0;
            color: rgba(0, 0, 0, 0.6);
            font-size: 14px;
          }
          .dialog-share-hint img {
            flex-shrink: 0;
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
    </Show>
  )
}
