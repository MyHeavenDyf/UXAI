import { afterAll, beforeAll, describe, expect } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Effect } from "effect"
import { RecentModel } from "@/provider/recent-model"
import { it } from "../lib/effect"

// track 落盘的是真实的 Global.Path.state/model.json(与 TUI/worker 同一文件):
// 备份还原,不让测试污染本机状态
const file = path.join(Global.Path.state, "model.json")
let backup: Buffer | undefined

beforeAll(() => {
  backup = fs.existsSync(file) ? fs.readFileSync(file) : undefined
  fs.rmSync(file, { force: true })
})

afterAll(() => {
  if (backup) fs.writeFileSync(file, backup)
  else fs.rmSync(file, { force: true })
})

const read = () => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>) : undefined)

const track = (model: { providerID: string; modelID: string }) =>
  RecentModel.track(model).pipe(Effect.provide(AppFileSystem.defaultLayer))

describe("provider/recent-model", () => {
  it.effect("prepends the tracked model and preserves TUI sibling fields", () => Effect.gen(function* () {
    fs.writeFileSync(file, JSON.stringify({ favorite: [{ providerID: "hs", modelID: "glm-5.3" }], variant: { "hs/glm-5.3": "high" } }))
    yield* track({ providerID: "hs", modelID: "glm-5.4" })

    const state = read()
    expect(state?.recent).toEqual([{ providerID: "hs", modelID: "glm-5.4" }])
    expect(state?.favorite).toEqual([{ providerID: "hs", modelID: "glm-5.3" }])
    expect(state?.variant).toEqual({ "hs/glm-5.3": "high" })
  }))

  it.effect("dedups on repeat and keeps most recent first", () => Effect.gen(function* () {
    yield* track({ providerID: "hs", modelID: "glm-5.3" })
    yield* track({ providerID: "hs", modelID: "glm-5.4" })
    yield* track({ providerID: "hs", modelID: "glm-5.3" })

    expect(read()?.recent).toEqual([
      { providerID: "hs", modelID: "glm-5.3" },
      { providerID: "hs", modelID: "glm-5.4" },
    ])
  }))

  it.effect("caps the recent list at 10 entries", () => Effect.gen(function* () {
    for (let i = 0; i < 12; i++) yield* track({ providerID: "p", modelID: `m${i}` })

    const recent = read()?.recent as { providerID: string; modelID: string }[]
    expect(recent).toHaveLength(10)
    expect(recent[0]).toEqual({ providerID: "p", modelID: "m11" })
  }))

  it.effect("resets gracefully when the file is corrupt", () => Effect.gen(function* () {
    fs.writeFileSync(file, "not json")
    yield* track({ providerID: "hs", modelID: "glm-5.3" })

    expect(read()?.recent).toEqual([{ providerID: "hs", modelID: "glm-5.3" }])
  }))
})
