import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { usePlatform, type UpdateIssue, type UpdateProgress } from "@/context/platform"
import { updateFeedback } from "@/utils/update-feedback"
import { createStore } from "solid-js/store"
import { UpdateDescription } from "./update-description"

const MAC_DOWNLOAD_PAGE_URL = "https://octo.hdesign.huawei.com/design/agentdesktop/mac-download.html"

export function useUpdateAvailableDialog() {
  const dialog = useDialog()
  const platform = usePlatform()

  return (version: string, releaseNotes?: string, onClose?: () => void, forceUpdate = false) =>
    dialog.show(
      () => (
        <DialogUpdateAvailable
          os={platform.os === "macos" ? "macos" : "windows"}
          version={version}
          releaseNotes={releaseNotes}
          forceUpdate={forceUpdate}
          onUpgrade={(onProgress) => {
            if (platform.os === "macos") {
              platform.openLink(MAC_DOWNLOAD_PAGE_URL)
              return
            }
            if (!platform.updateAndRestart) throw new Error("Updater unavailable")
            return platform.updateAndRestart(onProgress)
          }}
        />
      ),
      onClose,
      { dismissible: !forceUpdate },
    )
}

export function DialogUpdateAvailable(props: {
  os: "windows" | "macos"
  version: string
  releaseNotes?: string
  forceUpdate?: boolean
  onUpgrade: (onProgress: (progress: UpdateProgress) => void) => void | Promise<void | UpdateIssue>
}) {
  const dialog = useDialog()
  const [state, setState] = createStore({ progress: undefined as UpdateProgress | undefined, issue: undefined as UpdateIssue | undefined })
  const feedback = () => state.issue && updateFeedback[state.issue]
  const setProgress = (progress: UpdateProgress) => setState("progress", progress)
  const pending = () => state.progress !== undefined
  const percent = () => typeof state.progress === "number" ? state.progress : undefined
  const action = () => {
    if (state.progress === "checking") return "正在检查任务…"
    if (state.progress === "installing") return "正在准备安装…"
    if (typeof state.progress === "number") return `下载中 ${Math.round(state.progress)}%`
    return feedback()?.action ?? "立即升级"
  }
  const upgrade = () => {
    if (props.os === "macos") {
      if (!props.forceUpdate) dialog.close()
      void props.onUpgrade(setProgress)
      return
    }
    if (pending()) return
    setState({ progress: "checking", issue: undefined })
    void Promise.resolve()
      .then(() => props.onUpgrade(setProgress))
      .then((issue) => {
        if (issue) setState({ progress: undefined, issue })
      })
      .catch((error: unknown) => {
        console.warn("Update request failed", error)
        setState({ progress: undefined, issue: "unknown" })
      })
  }

  return (
    <Dialog fit class="octo-update-dialog">
      <section class="octo-update-dialog-hero">
        <img src="/update-dialog-hero.png" alt="Octo Agent" />
        {!props.forceUpdate && (
          <button type="button" class="octo-update-dialog-close" aria-label="关闭" onClick={() => dialog.close()}>
            ×
          </button>
        )}
      </section>

      <section class="octo-update-dialog-content">
        <h2>检测到更新（v{props.version.replace(/^v/i, "")}）</h2>
        <UpdateDescription releaseNotes={props.releaseNotes} />
        {feedback() && <p role="status" class="octo-update-dialog-status">{feedback()?.message}</p>}
        {percent() !== undefined && (
          <div class="octo-update-dialog-progress">
            <div>
              <span>正在下载更新</span>
              <span>{Math.round(percent() ?? 0)}%</span>
            </div>
            <div class="octo-update-dialog-progress-track">
              <div style={{ width: `${Math.max(0, Math.min(100, percent() ?? 0))}%` }} />
            </div>
          </div>
        )}
        <div class="octo-update-dialog-actions" data-os={props.os} data-forced={props.forceUpdate ? true : undefined} data-progress={percent() !== undefined ? true : undefined}>
          {props.os === "windows" && !props.forceUpdate && (
            <button type="button" class="octo-update-dialog-later" disabled={pending()} onClick={() => dialog.close()}>
              以后再说
            </button>
          )}
          <button type="button" class="octo-update-dialog-upgrade" disabled={pending()} onClick={upgrade}>
            {action()}
          </button>
        </div>
      </section>

      <style>{`
        body:has(.octo-update-dialog) [data-component="dialog-overlay"],
        [data-component="dialog"]:has(.octo-update-dialog),
        [data-component="dialog"]:has(.octo-update-dialog) [data-slot="dialog-container"],
        .octo-update-dialog-close {
          z-index: 19900 !important;
        }
        .octo-update-dialog {
          width: min(calc(100vw - 32px), 500px) !important;
          min-height: 0 !important;
          align-self: center !important;
          overflow: hidden !important;
          border-radius: 12px !important;
          background: #fff !important;
        }
        .octo-update-dialog-hero {
          position: relative;
          height: 240px;
          flex: none;
          overflow: hidden;
        }
        .octo-update-dialog-hero > img {
          display: block;
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .octo-update-dialog-close {
          position: absolute;
          top: 16px;
          right: 18px;
          width: 28px;
          height: 28px;
          padding: 0;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: rgba(0, 0, 0, 0.9);
          font-size: 24px;
          line-height: 25px;
          font-weight: 300;
          cursor: pointer;
        }
        .octo-update-dialog-close:hover {
          background: rgba(255, 255, 255, 0.35);
        }
        .octo-update-dialog-content {
          box-sizing: border-box;
          padding: 40px 32px;
          color: rgba(0, 0, 0, 0.9);
        }
        .octo-update-dialog-content h2 {
          margin: 0;
          font-size: 16px;
          line-height: 24px;
          font-weight: 700;
        }
        .octo-update-dialog-actions {
          display: flex;
          gap: 12px;
          margin-top: 40px;
        }
        .octo-update-dialog-progress {
          margin-top: 28px;
        }
        .octo-update-dialog-status {
          margin: 16px 0 0;
          font-size: 13px;
          line-height: 20px;
          color: #cf1322;
        }
        .octo-update-dialog-progress > div:first-child {
          display: flex;
          justify-content: space-between;
          margin-bottom: 8px;
          color: rgba(0, 0, 0, 0.65);
          font-size: 13px;
          line-height: 20px;
        }
        .octo-update-dialog-progress-track {
          height: 6px;
          overflow: hidden;
          border-radius: 999px;
          background: #e9edf5;
        }
        .octo-update-dialog-progress-track > div {
          height: 100%;
          border-radius: inherit;
          background: #0a59f7;
          transition: width 160ms ease-out;
        }
        .octo-update-dialog-actions[data-progress] {
          margin-top: 24px;
        }
        .octo-update-dialog-actions[data-os="macos"],
        .octo-update-dialog-actions[data-forced] {
          justify-content: center;
        }
        .octo-update-dialog-actions button {
          height: 42px;
          border: 0;
          border-radius: 999px;
          font-size: 16px;
          line-height: 22px;
          cursor: pointer;
        }
        .octo-update-dialog-actions button:disabled {
          cursor: default;
          opacity: 0.65;
        }
        .octo-update-dialog-later,
        .octo-update-dialog-upgrade {
          flex: 1;
        }
        .octo-update-dialog-actions[data-os="macos"] .octo-update-dialog-upgrade {
          max-width: 328px;
        }
        .octo-update-dialog-later {
          background: #f3f3f3;
          color: rgba(0, 0, 0, 0.9);
        }
        .octo-update-dialog-later:hover {
          background: #e9e9e9;
        }
        .octo-update-dialog-upgrade {
          background: #0a59f7;
          color: #fff;
        }
        .octo-update-dialog-upgrade:hover {
          background: #064ee0;
        }
      `}</style>
    </Dialog>
  )
}
