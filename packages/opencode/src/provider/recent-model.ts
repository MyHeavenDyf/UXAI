import path from "path"
import { Effect, Exit } from "effect"
import { Global } from "@opencode-ai/core/global"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { isRecord } from "@/util/record"

const RECENT_LIMIT = 10

const FILE = path.join(Global.Path.state, "model.json")

type RecentEntry = { providerID: string; modelID: string }

/** Record the last-used model into `Global.Path.state/model.json`'s `recent`
 *  list — the exact file+format `provider.defaultModel()` reads and the TUI
 *  writes. Desktop/web clients never ran the TUI, so in packaged environments
 *  that fallback had no signal at all (schedule runs with "默认模型" resolved
 *  an arbitrary catalog provider, or failed before the user message landed →
 *  blank session). `createUserMessage` — every client's common entry — now
 *  records it server-side, making "默认模型" resolve to what the user
 *  actually uses.
 *
 *  Merge-preserves the TUI's sibling fields (favorite/variant); best-effort:
 *  a failed read or write must never fail the prompt. */
export const track = Effect.fn("RecentModel.track")(function* (model: RecentEntry) {
  if (model.providerID === "auto" && model.modelID === "auto") return
  const fsys = yield* AppFileSystem.Service
  // 文件缺失/JSON 损坏(parse 抛 defect)都视为无历史;写失败只丢一次记录。
  // 两端都用 Effect.exit 兜:defect 不是 typed failure,Effect.catch 接不住。
  const readExit = yield* Effect.exit(fsys.readJson(FILE))
  const existing = Exit.isSuccess(readExit) && isRecord(readExit.value) ? readExit.value : {}
  const previous = (Array.isArray(existing.recent) ? existing.recent : []).filter(
    (item): item is RecentEntry =>
      isRecord(item) && typeof item.providerID === "string" && typeof item.modelID === "string",
  )
  const recent = [model, ...previous.filter((item) => item.providerID !== model.providerID || item.modelID !== model.modelID)].slice(
    0,
    RECENT_LIMIT,
  )
  yield* Effect.exit(fsys.writeJson(FILE, { ...existing, recent }))
})

export * as RecentModel from "./recent-model"
