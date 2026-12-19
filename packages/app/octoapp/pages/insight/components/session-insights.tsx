import { createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { diffEmptyTextKey, isRuntimeSession } from "@/utils/runtime-capability"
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
  const sync = useSync()
  const language = useLanguage()
  const dialog = useDialog()
  const composition = useRuntimeComposition()
  const [tab, setTab] = createSignal<"usage" | "outline" | "changes">("usage")
  const [state, setState] = createStore({ exporting: "" })

  const [projection] = createResource(() => props.sessionID, (sessionID) =>
    composition.projection(sessionID, "sessionStats,turnOutline").catch(() => undefined),
  )
  const [diffs] = createResource(() => props.sessionID, (sessionID) =>
    sdk.client.session.diff({ sessionID }).then((result) => result.data ?? []),
  )
  const session = () => sync.session.get(props.sessionID)

  const stats = () => projectionUnit<SessionStats>(projection(), "sessionStats")
  const outline = () => projectionUnit<TurnOutlineEntry[]>(projection(), "turnOutline")

  /** Scroll the conversation to the Nth anchored turn (1-based, as DSH numbers them). */
  const jumpToTurn = (turn: number) => {
    const anchors = Array.from(document.querySelectorAll<HTMLElement>("[data-turn-id]"))
    const target = anchors[turn - 1]
    if (!target) {
      showToast({
        title: language.t("session.insights.turnNotLoaded.title"),
        description: language.t("session.insights.turnNotLoaded.description"),
      })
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
      showToast({
        title:
          format === "zip"
            ? language.t("session.insights.export.zipDone")
            : language.t("session.insights.export.markdownDone"),
      })
    } catch (error) {
      showToast({
        title: language.t("session.insights.export.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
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
    <Dialog title={language.t("session.insights.title")} class="w-[560px] max-w-[90vw]">
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <Button variant={tab() === "usage" ? "primary" : "ghost"} size="small" onClick={() => setTab("usage")}>
            {language.t("session.insights.tab.usage")}
          </Button>
          <Button variant={tab() === "outline" ? "primary" : "ghost"} size="small" onClick={() => setTab("outline")}>
            {language.t("session.insights.tab.outline")}
          </Button>
          <Button variant={tab() === "changes" ? "primary" : "ghost"} size="small" onClick={() => setTab("changes")}>
            {language.t("session.insights.tab.changes")}
          </Button>
        </div>

        <Switch>
          <Match when={tab() === "usage"}>
            <Show
              when={stats()}
              fallback={
                <p class="text-12-regular text-text-weak" role="status">
                  {projection.loading
                    ? language.t("session.insights.loading")
                    : language.t("session.insights.usage.empty")}
                </p>
              }
            >
              {(value) => (
                <div class="flex flex-col">
                  {row(language.t("session.insights.usage.turns"), String(value().turns))}
                  {row(language.t("session.insights.usage.steps"), String(value().steps))}
                  {row(language.t("session.insights.usage.llmMs"), formatDuration(value().llmMs))}
                  {row(language.t("session.insights.usage.toolMs"), formatDuration(value().toolMs))}
                  {row(language.t("session.insights.usage.ttft"), formatDuration(averageTtft(value())))}
                  {row(language.t("session.insights.usage.decodeMs"), formatDuration(value().decodeMs))}
                  {row(language.t("session.insights.usage.decodeTokens"), String(value().decodeTokens))}
                </div>
              )}
            </Show>
          </Match>

          <Match when={tab() === "outline"}>
            <Show
              when={(outline() ?? []).length > 0}
              fallback={
                <p class="text-12-regular text-text-weak" role="status">
                  {projection.loading
                    ? language.t("session.insights.loading")
                    : language.t("session.insights.outline.empty")}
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
                      <span class="text-12-medium text-text-strong">
                        {language.t("session.insights.outline.turn", { turn: entry.turn })}
                      </span>
                      <span class="text-12-regular text-text-weak truncate max-w-full">
                        {entry.prompt || language.t("session.insights.outline.noPrompt")}
                      </span>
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
                <div class="text-12-regular text-text-weak" role="status">
                  <p>
                    {diffs.loading
                      ? language.t("session.insights.loading")
                      : diffs.error
                        ? language.t("session.review.diffUnavailable")
                        : language.t(
                            diffEmptyTextKey(session(), diffs() ?? []) ?? "session.insights.changes.empty",
                          )}
                  </p>
                  <Show when={!diffs.loading && isRuntimeSession(session())}>
                    <p style={{ "margin-top": "4px" }}>{language.t("session.insights.changes.dshHint")}</p>
                  </Show>
                </div>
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
            {language.t("session.insights.export.markdown")}
          </Button>
          <Button variant="ghost" size="small" disabled={!!state.exporting} onClick={() => void exportLog("zip")}>
            {language.t("session.insights.export.zip")}
          </Button>
          <Button variant="primary" size="small" onClick={() => dialog.close()}>
            {language.t("session.insights.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
