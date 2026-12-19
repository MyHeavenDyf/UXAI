import { createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { useSDK } from "@/context/sdk"
import {
  averageTtft,
  downloadArtifact,
  exportArtifact,
  formatDuration,
  projectionUnit,
  useRuntimeComposition,
  type SessionStats,
  type TurnOutlineEntry,
} from "@/utils/runtime-composition"

/**
 * M10-C-1 — the product entries of the four composition plugins.
 *
 * Every section reads DSH's own data: `sessionStats` and `turnOutline` come
 * from the session-projection registry, the changed files from
 * `workspace/changes` (through `session.diff`), and the export from the
 * `dsh-session-log-export` routes. A unit the runtime does not serve stays
 * "unknown" — it is never rendered as a zero.
 */
export function DialogSessionInsights(props: { sessionID: string }) {
  const sdk = useSDK()
  const dialog = useDialog()
  const composition = useRuntimeComposition()
  const [tab, setTab] = createSignal<"usage" | "outline" | "changes">("usage")
  const [state, setState] = createStore({ exporting: "" })

  const [projection] = createResource(() => props.sessionID, (sessionID) =>
    composition.projection(sessionID, "sessionStats,turnOutline").catch(() => undefined),
  )
  const [diffs] = createResource(() => props.sessionID, (sessionID) =>
    sdk.client.session
      .diff({ sessionID })
      .then((result) => result.data ?? [])
      .catch(() => []),
  )

  const stats = () => projectionUnit<SessionStats>(projection(), "sessionStats")
  const outline = () => projectionUnit<TurnOutlineEntry[]>(projection(), "turnOutline")

  /** Scroll the conversation to the Nth anchored turn (1-based, as DSH numbers them). */
  const jumpToTurn = (turn: number) => {
    const anchors = Array.from(document.querySelectorAll<HTMLElement>("[data-turn-id]"))
    const target = anchors[turn - 1]
    if (!target) {
      showToast({ title: "该轮次尚未加载", description: "请先滚动到会话开头加载更早的消息" })
      return
    }
    target.scrollIntoView({ block: "start", behavior: "smooth" })
    dialog.close()
  }

  const exportLog = async (format: "zip" | "markdown") => {
    if (state.exporting) return
    setState("exporting", format)
    try {
      const artifact = exportArtifact(props.sessionID, await composition.logExport(props.sessionID, format))
      if (artifact.markdown !== undefined) {
        await navigator.clipboard?.writeText(artifact.markdown).catch(() => undefined)
      }
      downloadArtifact(artifact.filename, artifact.blob)
      showToast({ title: format === "zip" ? "已导出日志 ZIP" : "已导出 Markdown" })
    } catch (error) {
      showToast({ title: "导出失败", description: error instanceof Error ? error.message : String(error) })
    } finally {
      setState("exporting", "")
    }
  }

  const row = (label: string, value: string) => (
    <div class="flex items-center justify-between gap-4 py-1">
      <span class="text-12-regular text-text-weak">{label}</span>
      <span class="text-12-regular text-text-strong">{value}</span>
    </div>
  )

  return (
    <Dialog title="会话信息" class="w-[560px] max-w-[90vw]">
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <Button variant={tab() === "usage" ? "primary" : "ghost"} size="small" onClick={() => setTab("usage")}>
            用量与耗时
          </Button>
          <Button variant={tab() === "outline" ? "primary" : "ghost"} size="small" onClick={() => setTab("outline")}>
            会话大纲
          </Button>
          <Button variant={tab() === "changes" ? "primary" : "ghost"} size="small" onClick={() => setTab("changes")}>
            变更
          </Button>
        </div>

        <Switch>
          <Match when={tab() === "usage"}>
            <Show
              when={stats()}
              fallback={
                <p class="text-12-regular text-text-weak" role="status">
                  {projection.loading ? "加载中…" : "当前会话暂无用量数据（运行时未提供 sessionStats 投影）"}
                </p>
              }
            >
              {(value) => (
                <div class="flex flex-col">
                  {row("轮次", String(value().turns))}
                  {row("步骤", String(value().steps))}
                  {row("模型耗时", formatDuration(value().llmMs))}
                  {row("工具耗时", formatDuration(value().toolMs))}
                  {row("首 token 平均延迟", formatDuration(averageTtft(value())))}
                  {row("解码耗时", formatDuration(value().decodeMs))}
                  {row("输出 token（解码计）", String(value().decodeTokens))}
                </div>
              )}
            </Show>
          </Match>

          <Match when={tab() === "outline"}>
            <Show
              when={(outline() ?? []).length > 0}
              fallback={
                <p class="text-12-regular text-text-weak" role="status">
                  {projection.loading ? "加载中…" : "当前会话暂无大纲（运行时未提供 turnOutline 投影）"}
                </p>
              }
            >
              <div class="flex flex-col gap-1 max-h-[50vh] overflow-y-auto">
                <For each={outline()}>
                  {(entry) => (
                    <button
                      type="button"
                      class="flex flex-col items-start gap-0.5 rounded px-2 py-1 text-left hover:bg-black/5"
                      onClick={() => jumpToTurn(entry.turn)}
                    >
                      <span class="text-12-medium text-text-strong">第 {entry.turn} 轮</span>
                      <span class="text-12-regular text-text-weak truncate max-w-full">{entry.prompt || "（无提示）"}</span>
                      <Show when={entry.response}>
                        <span class="text-12-regular text-text-weak truncate max-w-full">{entry.response}</span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Match>

          <Match when={tab() === "changes"}>
            <Show
              when={(diffs() ?? []).length > 0}
              fallback={
                <p class="text-12-regular text-text-weak" role="status">
                  {diffs.loading ? "加载中…" : "此会话暂无文件变更"}
                </p>
              }
            >
              <div class="flex flex-col gap-2 max-h-[50vh] overflow-y-auto">
                <For each={diffs()}>
                  {(diff) => (
                    <div class="flex flex-col gap-1">
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-12-medium text-text-strong truncate">{diff.file}</span>
                        <span class="text-12-regular text-text-weak">
                          +{diff.additions} / -{diff.deletions}
                        </span>
                      </div>
                      <Show when={diff.patch}>
                        <pre class="text-11-regular text-text-weak overflow-x-auto rounded bg-black/5 p-2">{diff.patch}</pre>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Match>
        </Switch>

        <div class="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" size="small" disabled={!!state.exporting} onClick={() => void exportLog("markdown")}>
            导出 Markdown
          </Button>
          <Button variant="ghost" size="small" disabled={!!state.exporting} onClick={() => void exportLog("zip")}>
            导出日志 ZIP
          </Button>
          <Button variant="primary" size="small" onClick={() => dialog.close()}>
            关闭
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
