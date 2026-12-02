import { afterEach, describe, expect } from "bun:test"
import { Effect, Fiber, Layer, Schema } from "effect"
import path from "node:path"
import { Bus } from "@/bus"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Session } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { Collab } from "../../src/collab"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ref = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }

const it = testEffect(
  Layer.provideMerge(Collab.layer, Layer.mergeAll(Session.defaultLayer, Bus.layer, AppFileSystem.defaultLayer)),
)

// 建一条 depth 层的会话链,返回 {根, 叶}
const seedTree = Effect.fn("CollabTest.seedTree")(function* (depth: number) {
  const sessions = yield* Session.Service
  const root = yield* sessions.create({ title: "root" })
  const leaf = yield* Array.from({ length: depth }, (_, index) => index).reduce(
    (acc, index) => acc.pipe(Effect.flatMap((parent) => sessions.create({ parentID: parent.id, title: `child-${index}` }))),
    Effect.succeed(root),
  )
  return { root, leaf }
})

// 给会话 seed 一条带文本的 user 消息(brief 编译的「原始需求」来源)
const seedUserText = Effect.fn("CollabTest.seedUserText")(function* (sessionID: SessionID, text: string) {
  const sessions = yield* Session.Service
  const id = MessageID.ascending()
  yield* sessions.updateMessage({
    id,
    role: "user",
    sessionID,
    agent: "octo_collab",
    model: ref,
    time: { created: Date.now() },
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: id,
    sessionID,
    type: "text",
    text,
  } satisfies MessageV2.TextPart)
})

const prepareOrThrow = Effect.fn("CollabTest.prepareOrThrow")(function* (sessionID: SessionID) {
  const collab = yield* Collab.Service
  const workspace = yield* collab.prepare({ sessionID })
  if (!workspace) return yield* Effect.fail(new Error(`prepare failed for ${sessionID}`))
  return workspace
})

describe("collab service", () => {
  it.instance(
    "resolves the root session by walking parentID and builds the shared workspace",
    () =>
      Effect.gen(function* () {
        const collab = yield* Collab.Service
        const test = yield* TestInstance
        const { root, leaf } = yield* seedTree(2)

        const workspace = yield* collab.prepare({ sessionID: leaf.id })
        expect(workspace).toBeDefined()
        if (!workspace) return

        expect(workspace.rootSessionID).toBe(root.id)
        expect(workspace.sharedDir).toBe(path.join(test.directory, ".octo", root.id, "shared"))
        expect(workspace.artifactsDir).toBe(path.join(test.directory, ".octo", root.id, "shared", "artifacts"))
        expect(workspace.editPattern).toBe(`.octo/${root.id}/shared/**`)

        const solo = yield* collab.prepare({ sessionID: root.id })
        expect(solo?.rootSessionID).toBe(root.id)
      }),
    { git: true },
  )

  it.instance("beginDispatch registers the task and renders the injection snapshot", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "做一个支持多页签的设置中心")
      const workspace = yield* prepareOrThrow(leaf.id)

      const { attempt, injection } = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })

      expect(attempt).toBe(1)
      expect(injection).toContain("<shared_context>")
      expect(injection).toContain("做一个支持多页签的设置中心")
      expect(injection).toContain("collab_requirement")
      expect(injection).toContain("需求分析")
      expect(injection).toContain(workspace.artifactsDir)

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(1)
      expect(tasks.tasks[0]).toMatchObject({ id: "ses_child_1", agent: "collab_requirement", status: "running", attempts: 1 })

      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(1)

      const brief = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "brief.md"))
      expect(brief).toContain("## 原始需求")
      expect(brief).toContain("暂无——尚未有完成的任务")
    }),
  )

  it.instance("re-dispatching the same taskID increments attempts without new entries", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })
      const second = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })

      expect(second.attempt).toBe(2)
      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(1)
      expect(tasks.tasks[0]).toMatchObject({ attempts: 2, status: "running" })

      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(2)
    }),
  )

  it.instance("recordOutcome completed updates state, journal and publishes the event", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const bus = yield* Bus.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const completed: Array<Schema.Schema.Type<(typeof Collab.Event.Completed)["properties"]>> = []
      const unsubscribe = yield* bus.subscribeCallback(Collab.Event.Completed, (event) => void completed.push(event.properties))
      yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe()))

      yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })
      yield* collab.recordOutcome({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
        status: "completed",
        summary: "完成需求分析,识别 3 个功能需求",
      })

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks[0]).toMatchObject({ status: "completed", summary: "完成需求分析,识别 3 个功能需求" })

      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      const lines = journal?.split("\n").filter((line) => line.trim().length > 0) ?? []
      expect(lines).toHaveLength(2)
      expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ type: "completed" })

      expect(completed).toHaveLength(1)
      expect(completed[0]).toMatchObject({ agent: "collab_requirement", attempt: 1, summary: "完成需求分析,识别 3 个功能需求" })
    }),
  )

  it.instance("recordOutcome failed and interrupted update state; interrupted publishes no event", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const bus = yield* Bus.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const failed: Array<Schema.Schema.Type<(typeof Collab.Event.Failed)["properties"]>> = []
      const unsubscribe = yield* bus.subscribeCallback(Collab.Event.Failed, (event) => void failed.push(event.properties))
      yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe()))

      yield* collab.recordOutcome({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_fail"),
        agent: "collab_design_spec",
        description: "设计规范",
        status: "failed",
        error: "LLM provider error",
      })
      yield* collab.recordOutcome({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_interrupt"),
        agent: "collab_requirement",
        description: "需求分析",
        status: "interrupted",
      })

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(2)
      expect(tasks.tasks[0]).toMatchObject({ id: "ses_fail", status: "failed", error: "LLM provider error" })
      expect(tasks.tasks[1]).toMatchObject({ id: "ses_interrupt", status: "interrupted" })

      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      const lines = journal?.split("\n").filter((line) => line.trim().length > 0) ?? []
      expect(lines).toHaveLength(2)
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ type: "failed" })
      expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ type: "interrupted" })

      expect(failed).toHaveLength(1)
    }),
  )

  it.instance("validateArtifact checks existence and the front matter contract", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      expect(yield* collab.validateArtifact({ workspace, agent: "general" })).toBeUndefined()

      const missing = yield* collab.validateArtifact({ workspace, agent: "collab_requirement" })
      expect(missing?.exists).toBe(false)
      expect(missing?.valid).toBe(false)

      yield* fs.writeWithDirs(path.join(workspace.artifactsDir, "requirement.md"), "---\ntitle: 需求\n---\n\n正文")
      const invalid = yield* collab.validateArtifact({ workspace, agent: "collab_requirement" })
      expect(invalid?.exists).toBe(true)
      expect(invalid?.issues.join("; ")).toContain("summary")

      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "requirement.md"),
        "---\ntitle: 需求\nsummary: 设置中心需求\n---\n\n正文内容",
      )
      const valid = yield* collab.validateArtifact({ workspace, agent: "collab_requirement" })
      expect(valid?.valid).toBe(true)
    }),
  )

  it.instance("brief compiles the first user message and truncates overlong input", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "需".repeat(2000))
      const workspace = yield* prepareOrThrow(leaf.id)

      yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })

      const brief = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "brief.md"))
      expect(brief).toContain("## 原始需求")
      expect(brief).toContain("需".repeat(1500))
      expect(brief).not.toContain("需".repeat(1501))
      expect(brief).toContain("暂无——尚未有完成的任务")
    }),
  )

  it.instance("snapshot limits the journal tail to 10 entries", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const seeded = Array.from({ length: 12 }, (_, index) =>
        JSON.stringify({
          time: 1000 + index,
          type: "dispatched",
          taskID: "ses_seed",
          agent: "collab_requirement",
          description: `seed-${index}`,
          attempt: 1,
        }),
      )
      yield* fs.writeWithDirs(path.join(workspace.sharedDir, "journal.jsonl"), seeded.join("\n") + "\n")

      const { injection } = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "current",
      })

      expect(injection).toContain("seed-3")
      expect(injection).toContain("current")
      expect(injection).not.toContain("seed-2")
    }),
  )

  it.instance("beginDispatch rebuilds when tasks.json is corrupted", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      yield* fs.writeWithDirs(path.join(workspace.sharedDir, "tasks.json"), "{not json")

      const { attempt } = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_child_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })

      expect(attempt).toBe(1)
      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(1)
      expect(tasks.tasks[0]).toMatchObject({ id: "ses_child_1", attempts: 1 })
    }),
  )
})

// ── Phase 2:并发写锁与类型化校验器 ─────────────────────────────────────────

describe("collab concurrency & validators", () => {
  it.instance("concurrent recordOutcome does not lose updates", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const fibers = yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => SessionID.make(`ses_conc_${index}`)),
        (taskID) =>
          Effect.forkChild(
            collab.recordOutcome({
              workspace,
              sessionID: leaf.id,
              taskID,
              agent: "collab_requirement",
              description: "并发回写",
              status: "completed",
              summary: `结论 ${taskID}`,
            }),
          ),
      )
      yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber))

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(8)
      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(8)
    }),
  )

  it.instance("concurrent beginDispatch and recordOutcome keep state consistent", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const ids = Array.from({ length: 4 }, (_, index) => SessionID.make(`ses_mix_${index}`))
      const ops = [
        ...ids.map((taskID) =>
          collab.beginDispatch({
            workspace,
            sessionID: leaf.id,
            taskID,
            agent: "collab_requirement",
            description: "并发派发",
          }),
        ),
        ...ids.map((taskID) =>
          collab.recordOutcome({
            workspace,
            sessionID: leaf.id,
            taskID,
            agent: "collab_requirement",
            description: "并发回写",
            status: "completed",
            summary: "ok",
          }),
        ),
      ]
      const fibers = yield* Effect.forEach(ops, (op) => Effect.forkChild(op))
      yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber))

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(4)
      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(8)
    }),
  )

  it.instance("verdict validation enforces the pass/issues contract", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)
      const verdictPath = path.join(workspace.artifactsDir, "verdict.md")

      const verdict = (frontmatter: string) => `---\ntitle: 检查\nsummary: 结论\n${frontmatter}\n---\n\n正文`
      const check = () => collab.validateArtifact({ workspace, agent: "collab_check" })

      yield* fs.writeWithDirs(verdictPath, verdict("pass: true"))
      expect((yield* check())?.valid).toBe(true)
      yield* fs.writeWithDirs(verdictPath, verdict("pass: true\nissues: []"))
      expect((yield* check())?.valid).toBe(true)
      yield* fs.writeWithDirs(
        verdictPath,
        verdict(
          "pass: false\nissues:\n  - stage: collab_requirement\n    severity: high\n    description: 缺少验收标准\n    fix_hint: 补充 AC 条目",
        ),
      )
      expect((yield* check())?.valid).toBe(true)

      yield* fs.writeWithDirs(verdictPath, verdict("pass: false"))
      expect((yield* check())?.issues.join("; ")).toContain("pass=false 时 issues 不能缺省")
      yield* fs.writeWithDirs(verdictPath, verdict("pass: false\nissues: []"))
      expect((yield* check())?.issues.join("; ")).toContain("pass=false 时 issues 不能为空")
      yield* fs.writeWithDirs(verdictPath, verdict("pass: false\nissues:\n  - stage: \"  \"\n    description: x"))
      expect((yield* check())?.issues.join("; ")).toContain("stage")
      // pass 缺省:额外字段留空(模板已含 summary,再写会成重复键导致 YAML 解析失败)
      yield* fs.writeWithDirs(verdictPath, verdict(""))
      expect((yield* check())?.issues.join("; ")).toContain("pass")
      yield* fs.writeWithDirs(verdictPath, verdict("pass: yes"))
      expect((yield* check())?.issues.join("; ")).toContain("pass")
    }),
  )

  it.instance("htmldir validation covers missing, empty, and file-shadowed states", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)
      const check = () => collab.validateArtifact({ workspace, agent: "collab_page_design" })
      const pages = path.join(workspace.artifactsDir, "pages")

      expect((yield* check())?.exists).toBe(false)

      // pages 被写成同名文件:isDir 防御,不冒错误通道
      yield* fs.writeWithDirs(pages, "not a dir")
      expect((yield* check())?.exists).toBe(false)

      // 移除同名文件后再建目录继续三态
      yield* fs.remove(pages)
      yield* fs.ensureDir(pages)
      yield* fs.writeWithDirs(path.join(pages, "notes.txt"), "text")
      expect((yield* check())?.issues.join("; ")).toContain("没有 .html 文件")

      yield* fs.writeWithDirs(path.join(pages, "home.html"), "   ")
      expect((yield* check())?.issues.join("; ")).toContain("均为空")

      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html><body>hi</body></html>")
      expect((yield* check())?.valid).toBe(true)
    }),
  )

  it.instance("integration validation requires the index.html companion", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)
      const check = () => collab.validateArtifact({ workspace, agent: "collab_integration" })

      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "integration-report.md"),
        "---\ntitle: 集成\nsummary: 装配完成\n---\n\n正文",
      )
      expect((yield* check())?.issues.join("; ")).toContain("index.html")

      yield* fs.writeWithDirs(path.join(workspace.artifactsDir, "index.html"), "<html></html>")
      expect((yield* check())?.valid).toBe(true)
    }),
  )

  it.instance("verdict extras do not leak into plain markdown artifacts", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      // requirement 没有 extra:front matter 出现 pass 字段不影响校验
      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "requirement.md"),
        "---\ntitle: 需求\nsummary: 摘要\npass: false\n---\n\n正文",
      )
      expect((yield* collab.validateArtifact({ workspace, agent: "collab_requirement" }))?.valid).toBe(true)
    }),
  )

  it.instance("snapshot workspace conventions dispatch per artifact spec", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "多页设置中心")
      const workspace = yield* prepareOrThrow(leaf.id)

      const page = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_page_1"),
        agent: "collab_page_design",
        description: "设置页设计",
      })
      expect(page.injection).toContain(path.join(workspace.artifactsDir, "pages"))
      expect(page.injection).toContain("单文件 HTML")

      const requirement = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_req_1"),
        agent: "collab_requirement",
        description: "需求分析",
      })
      expect(requirement.injection).toContain("requirement.md")
      expect(requirement.injection).toContain("Markdown + YAML front matter")
    }),
  )
})
