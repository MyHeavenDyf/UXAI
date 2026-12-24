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

  const tabs = [
    { id: "usage", label: "session.insights.tab.usage" },
    { id: "outline", label: "session.insights.tab.outline" },
    { id: "changes", label: "session.insights.tab.changes" },
  ] as const

  const divider = "var(--octo-border-divider, rgba(0,0,0,0.08))"
  const primary = "var(--octo-text-primary, #191919)"
  const secondary = "var(--octo-text-secondary, #666)"
  const tertiary = "var(--octo-text-tertiary, #9a9a9a)"
  const brand = "var(--octo-brand, #0a59f7)"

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
    <div
      style={{
        display: "flex",
        "align-items": "center",
        "justify-content": "space-between",
        gap: "16px",
        padding: "7px 12px",
        "border-bottom": `0.5px solid ${divider}`,
        "font-size": "12px",
      }}
    >
      <span style={{ color: secondary }}>{label}</span>
      <span style={{ color: primary, "font-variant-numeric": "tabular-nums" }}>{value}</span>
    </div>
  )

  return (
    <Dialog title={language.t("session.insights.title")} class="w-[620px] max-w-[92vw]">
      <div class="flex flex-col gap-3">
        <div
          role="tablist"
          aria-label={language.t("session.insights.title")}
          style={{
            display: "flex",
            "align-items": "center",
            gap: "18px",
            "border-bottom": `1px solid ${divider}`,
          }}
        >
          <For each={tabs}>
            {(item) => (
              <button
                type="button"
                role="tab"
                aria-selected={tab() === item.id}
                onClick={() => setTab(item.id)}
                style={{
                  background: "transparent",
                  border: "none",
                  padding: "6px 0",
                  cursor: "pointer",
                  "font-size": "12px",
                  "font-weight": tab() === item.id ? 600 : 400,
                  color: tab() === item.id ? primary : tertiary,
                  "border-bottom": tab() === item.id ? `2px solid ${brand}` : "2px solid transparent",
                  "margin-bottom": "-1px",
                }}
              >
                {language.t(item.label)}
              </button>
            )}
          </For>
        </div>

        <Switch>
          <Match when={tab() === "usage"}>
            <Show
              when={stats()}
              fallback={
                <p role="status" style={{ "font-size": "12px", color: tertiary, margin: "0", padding: "16px 0" }}>
                  {projection.loading ? language.t("session.insights.loading") : language.t("session.insights.usage.empty")}
                </p>
              }
            >
              {(value) => (
                <div
                  style={{
                    overflow: "hidden",
                    border: `1px solid ${divider}`,
                    "border-radius": "8px",
                    "border-bottom": "none",
                  }}
                >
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
                <p role="status" style={{ "font-size": "12px", color: tertiary, margin: "0", padding: "16px 0" }}>
                  {projection.loading
                    ? language.t("session.insights.loading")
                    : language.t("session.insights.outline.empty")}
                </p>
              }
            >
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  "max-height": "50vh",
                  "overflow-y": "auto",
                  border: `1px solid ${divider}`,
                  "border-radius": "8px",
                }}
              >
                <For each={outline()}>
                  {(entry) => (
                    <button
                      type="button"
                      onClick={() => jumpToTurn(entry.turn)}
                      style={{
                        display: "flex",
                        "flex-direction": "column",
                        "align-items": "flex-start",
                        gap: "2px",
                        padding: "8px 12px",
                        "text-align": "left",
                        background: "transparent",
                        border: "none",
                        "border-bottom": `0.5px solid ${divider}`,
                        cursor: "pointer",
                      }}
                      class="hover:bg-[var(--octo-surface-hover,rgba(0,0,0,0.04))]"
                    >
                      <span style={{ "font-size": "12px", "font-weight": 600, color: primary }}>
                        {language.t("session.insights.outline.turn", { turn: entry.turn })}
                      </span>
                      <span
                        style={{
                          "font-size": "11px",
                          color: secondary,
                          "max-width": "100%",
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                          "white-space": "nowrap",
                        }}
                      >
                        {entry.prompt || language.t("session.insights.outline.noPrompt")}
                      </span>
                      <Show when={entry.response}>
                        <span
                          style={{
                            "font-size": "11px",
                            color: tertiary,
                            "max-width": "100%",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                          }}
                        >
                          {entry.response}
                        </span>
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
                <div role="status" style={{ "font-size": "12px", color: tertiary, padding: "16px 0" }}>
                  <p style={{ margin: "0" }}>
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
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "8px",
                  "max-height": "50vh",
                  "overflow-y": "auto",
                }}
              >
                <For each={diffs()}>
                  {(diff) => (
                    <div
                      style={{
                        overflow: "hidden",
                        border: `1px solid ${divider}`,
                        "border-radius": "8px",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          "align-items": "center",
                          "justify-content": "space-between",
                          gap: "8px",
                          padding: "7px 12px",
                          background: "var(--octo-surface-hover, rgba(0,0,0,0.03))",
                        }}
                      >
                        <span
                          style={{
                            "font-size": "12px",
                            "font-weight": 500,
                            color: primary,
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                          }}
                        >
                          {diff.file}
                        </span>
                        <span
                          style={{
                            "font-size": "11px",
                            color: secondary,
                            "font-variant-numeric": "tabular-nums",
                            "flex-shrink": 0,
                          }}
                        >
                          +{diff.additions} / -{diff.deletions}
                        </span>
                      </div>
                      <Show when={diff.patch}>
                        <pre
                          style={{
                            margin: "0",
                            padding: "10px 12px",
                            "font-size": "11px",
                            "line-height": "1.5",
                            color: secondary,
                            background: "var(--octo-surface-page, #fff)",
                            "overflow-x": "auto",
                          }}
                        >
                          {diff.patch}
                        </pre>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Match>
        </Switch>

        <div
          style={{
            display: "flex",
            "align-items": "center",
            "justify-content": "flex-end",
            gap: "4px",
            "border-top": `1px solid ${divider}`,
            "padding-top": "8px",
          }}
        >
          <Button
            variant="ghost"
            size="small"
            disabled={!!state.exporting}
            onClick={() => void exportLog("markdown")}
          >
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
