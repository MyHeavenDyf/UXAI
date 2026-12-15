import { afterEach, describe, expect, test } from "bun:test"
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
        expect(workspace.artifactsDir).toBe(test.directory)
        expect(workspace.editPattern).toBe("/**")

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

  it.instance("validateArtifact flags stale artifacts that predate this round's dispatch", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      // 上一轮残留的合格文件:内容合法,但 mtime 早于本轮派发(2026-12-07 E2E:
      // 设计规范子代理零产出,旧文件骗过纯存在性校验,journal 误报 valid:true)
      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "requirement.md"),
        "---\ntitle: 需求\nsummary: 上一轮产物\n---\n\n正文",
      )
      const stale = yield* collab.validateArtifact({
        workspace,
        agent: "collab_requirement",
        dispatchedAt: Date.now() + 60_000,
      })
      expect(stale?.exists).toBe(true)
      expect(stale?.valid).toBe(false)
      expect(stale?.issues.join("; ")).toContain("疑似上一轮残留")

      // dispatchedAt 缺省(旧调用契约):行为不变,仍是纯内容校验,不误报陈旧
      const legacy = yield* collab.validateArtifact({ workspace, agent: "collab_requirement" })
      expect(legacy?.valid).toBe(true)

      // 本轮真实产出:mtime 晚于派发时刻 → 合格
      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "requirement.md"),
        "---\ntitle: 需求\nsummary: 本轮产物\n---\n\n正文",
      )
      const fresh = yield* collab.validateArtifact({
        workspace,
        agent: "collab_requirement",
        dispatchedAt: Date.now() - 60_000,
      })
      expect(fresh?.valid).toBe(true)

      // htmldir 期望页:陈旧被拦、本轮产出放行;并行页(非期望)不受影响
      const pages = path.join(workspace.artifactsDir, "pages")
      yield* fs.ensureDir(pages)
      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html><body>old</body></html>")
      yield* fs.writeWithDirs(path.join(pages, "other.html"), "<html><body>parallel page</body></html>")
      const stalePage = yield* collab.validateArtifact({
        workspace,
        agent: "collab_page_design",
        expected: ["home"],
        dispatchedAt: Date.now() + 60_000,
      })
      expect(stalePage?.valid).toBe(false)
      expect(stalePage?.issues.join("; ")).toContain("疑似上一轮残留")

      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html><body>new</body></html>")
      const freshPage = yield* collab.validateArtifact({
        workspace,
        agent: "collab_page_design",
        expected: ["home"],
        dispatchedAt: Date.now() - 60_000,
      })
      expect(freshPage?.valid).toBe(true)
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

// ── Phase 3:观测性(tokens/verdict)与信箱 ───────────────────────────────

describe("collab observability & mailbox", () => {
  it.instance("recordOutcome persists tokens and verdict; the event carries both", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const bus = yield* Bus.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "多页需求")
      const workspace = yield* prepareOrThrow(leaf.id)

      yield* fs.writeWithDirs(
        path.join(workspace.artifactsDir, "verdict.md"),
        "---\ntitle: 检查\nsummary: 未通过\npass: false\nissues:\n  - stage: collab_requirement\n    description: 缺验收\n    fix_hint: 补充\n---\n\n正文",
      )
      const validation = yield* collab.validateArtifact({ workspace, agent: "collab_check" })
      expect(validation?.verdict).toEqual({ pass: false, issueCount: 1, stages: ["collab_requirement"] })

      const completed: Array<Schema.Schema.Type<(typeof Collab.Event.Completed)["properties"]>> = []
      const unsubscribe = yield* bus.subscribeCallback(Collab.Event.Completed, (event) => void completed.push(event.properties))
      yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe()))

      yield* collab.beginDispatch({ workspace, sessionID: leaf.id, taskID: SessionID.make("ses_tv"), agent: "collab_check", description: "检查" })
      yield* collab.recordOutcome({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_tv"),
        agent: "collab_check",
        description: "检查",
        status: "completed",
        summary: "未通过",
        validation,
        tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 10, write: 5 } },
      })

      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks[0].tokens).toMatchObject({ input: 100, output: 50 })
      expect(tasks.tasks[0].artifact.verdict).toMatchObject({ pass: false, issueCount: 1 })
      const journal = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "journal.jsonl"))
      expect(journal).toContain('"tokens"')
      expect(completed[0]).toMatchObject({
        verdict: { pass: false, issueCount: 1 },
        tokens: { input: 100, output: 50 },
      })
    }),
  )

  it.instance("verdict summary is gated to the check spec and parseable pass", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      // 普通角色产物(合法 markdown)不带 verdict 摘要
      yield* fs.writeWithDirs(path.join(workspace.artifactsDir, "requirement.md"), "---\ntitle: 需求\nsummary: 摘要\n---\n\n正文")
      expect((yield* collab.validateArtifact({ workspace, agent: "collab_requirement" }))?.verdict).toBeUndefined()

      // verdict.md 缺 pass → 摘要 undefined(格式 issue 走重试通道)
      yield* fs.writeWithDirs(path.join(workspace.artifactsDir, "verdict.md"), "---\ntitle: 检查\nsummary: 结论\n---\n\n正文")
      expect((yield* collab.validateArtifact({ workspace, agent: "collab_check" }))?.verdict).toBeUndefined()

      // pass=true 无 issues → 摘要只含 pass/issueCount
      yield* fs.writeWithDirs(path.join(workspace.artifactsDir, "verdict.md"), "---\ntitle: 检查\nsummary: 通过\npass: true\n---\n\n正文")
      expect((yield* collab.validateArtifact({ workspace, agent: "collab_check" }))?.verdict).toEqual({ pass: true, issueCount: 0 })
    }),
  )

  it.instance("htmldir expected slugs validate per-page presence and emptiness", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)
      const check = (expected?: string[]) => collab.validateArtifact({ workspace, agent: "collab_page_design", expected })
      const pages = path.join(workspace.artifactsDir, "pages")

      yield* fs.ensureDir(pages)
      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html><body>hi</body></html>")

      expect((yield* check(["home"]))?.valid).toBe(true)
      const missing = yield* check(["home", "settings"])
      expect(missing?.issues.join("; ")).toContain("期望的页面文件缺失: settings.html")

      yield* fs.writeWithDirs(path.join(pages, "home.html"), "   ")
      expect((yield* check(["home"]))?.issues.join("; ")).toContain("期望的页面文件为空: home.html")

      // 并行页共目录:多余文件不校验不误报
      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html></html>")
      yield* fs.writeWithDirs(path.join(pages, "other.html"), "<html></html>")
      expect((yield* check(["home"]))?.valid).toBe(true)
    }),
  )

  it.instance("htmldir falls back to directory-level check when expected misses", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)
      const check = (expected?: string[]) => collab.validateArtifact({ workspace, agent: "collab_page_design", expected })
      const pages = path.join(workspace.artifactsDir, "pages")

      yield* fs.ensureDir(pages)
      yield* fs.writeWithDirs(path.join(pages, "home.html"), "<html></html>")
      // expected 为空数组(标记未命中)→ 回退目录级:非空 html → valid
      expect((yield* check([]))?.valid).toBe(true)
      // expected 缺省 → 同现状
      expect((yield* check())?.valid).toBe(true)
    }),
  )

  it.instance("appendNote writes under the lock and rejects unknown recipients", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const entry = yield* collab.appendNote({
        sessionID: leaf.id,
        from: "collab_requirement",
        to: "collab_check",
        text: "需".repeat(600),
      })
      // truncate:500 字符 + 省略号
      expect(entry.text).toHaveLength(501)

      const text = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "notes.jsonl"))
      expect(text).toContain('"from":"collab_requirement"')
      expect(text).toContain('"to":"collab_check"')
      expect((text?.match(/需/g) ?? []).length).toBe(500)

      const message = yield* collab
        .appendNote({ sessionID: leaf.id, from: "collab_requirement", to: "collab_typo", text: "x" })
        .pipe(Effect.flip, Effect.map((error) => error.message))
      expect(message).toContain("collab_requirement")
      expect(message).toContain("collab_check")
    }),
  )

  it.instance("check invariant gate: soft warning at 8, hard refusal at 12, reset after check", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "检查不变量闸门测试")
      const workspace = yield* prepareOrThrow(leaf.id)

      const dispatch = (i: number, agent = "collab_page_design") =>
        collab.beginDispatch({
          workspace,
          sessionID: leaf.id,
          taskID: SessionID.make(`ses_gate_${i}`),
          agent,
          description: `任务 ${i}`,
        })

      // 前 8 个派发:unchecked 最多 7,无提醒无拒绝
      for (let i = 1; i <= 8; i++) {
        const result = yield* dispatch(i)
        expect(result.warning).toBeUndefined()
        expect(result.refusal).toBeUndefined()
      }
      // 第 9 个:软提醒注入,不拒绝
      const ninth = yield* dispatch(9)
      expect(ninth.refusal).toBeUndefined()
      expect(ninth.warning).toContain("未派检查")
      // 补满到 12 个
      for (let i = 10; i <= 12; i++) yield* dispatch(i)
      // 第 13 个:硬拒绝,任务不登记
      const refused = yield* dispatch(13)
      expect(refused.refusal).toContain("预算上限")
      const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "tasks.json"))) ?? "{}")
      expect(tasks.tasks).toHaveLength(12)
      // collab_check 派发永不被闸门拦截
      const check = yield* dispatch(100, "collab_check")
      expect(check.refusal).toBeUndefined()
      expect(check.warning).toBeUndefined()
      // check 派发后计数清零:继续派发无提醒、无拒绝
      const after = yield* dispatch(14)
      expect(after.refusal).toBeUndefined()
      expect(after.warning).toBeUndefined()
    }),
  )

  // 分批流水线新增角色 collab_progress_review 的闸门语义:批间检查按普通任务
  // 计数(不豁免、不重置)——只有真正的 collab_check 能清账,防止「批间检查与
  // 产出交替派发、永远不终检」绕过闸门(roles.ts 同源注释)。
  it.instance("progress review counts toward the gate but never resets it", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "批间检查闸门语义测试")
      const workspace = yield* prepareOrThrow(leaf.id)

      const dispatch = (i: number, agent = "collab_page_design") =>
        collab.beginDispatch({
          workspace,
          sessionID: leaf.id,
          taskID: SessionID.make(`ses_pr_${i}`),
          agent,
          description: `任务 ${i}`,
        })

      // 8 个产出任务 → unchecked=8 到软阈值
      for (let i = 1; i <= 8; i++) yield* dispatch(i)
      // 批间检查自身不豁免:吃到软提醒
      const review = yield* dispatch(9, "collab_progress_review")
      expect(review.refusal).toBeUndefined()
      expect(review.warning).toContain("未派检查")
      // 批间检查不重置计数:后续产出任务仍带提醒(若被重置,这里应为 undefined)
      const after = yield* dispatch(10)
      expect(after.warning).toContain("未派检查")
      // 只有真正的 collab_check 重置计数
      yield* dispatch(11, "collab_check")
      const reset = yield* dispatch(12)
      expect(reset.warning).toBeUndefined()
      expect(reset.refusal).toBeUndefined()
    }),
  )

  // 批间检查/同行评审产物(progress-review.md / review.md)复用 verdict 契约
  // (checkVerdict extra + verdict 摘要提取),格式违约走格式层重试通道,与
  // verdict.md 同规则。
  it.instance("progress-review and review artifacts validate the same verdict contract", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "评审产物契约测试")
      const workspace = yield* prepareOrThrow(leaf.id)

      for (const [agent, file] of [
        ["collab_progress_review", "progress-review.md"],
        ["collab_review", "review.md"],
      ] as const) {
        const reviewPath = path.join(workspace.artifactsDir, file)
        const review = (frontmatter: string) => `---\ntitle: 评审\nsummary: 结论\n${frontmatter}\n---\n\n正文`
        const validate = () => collab.validateArtifact({ workspace, agent })

        yield* fs.writeWithDirs(reviewPath, review("pass: true"))
        const ok = yield* validate()
        expect(ok?.valid, `${agent} pass=true 校验`).toBe(true)
        expect(ok?.verdict).toEqual({ pass: true, issueCount: 0 })

        yield* fs.writeWithDirs(
          reviewPath,
          review(
            "pass: false\nissues:\n  - stage: collab_page_design\n    severity: high\n    description: 首页导航缺失\n    fix_hint: 补齐导航条",
          ),
        )
        const failed = yield* validate()
        expect(failed?.valid, `${agent} 带挑战/issues 校验`).toBe(true)
        expect(failed?.verdict).toEqual({ pass: false, issueCount: 1, stages: ["collab_page_design"] })

        // 契约违约与 verdict.md 同规则:pass=false 时 issues 不能缺省
        yield* fs.writeWithDirs(reviewPath, review("pass: false"))
        expect((yield* validate())?.issues.join("; "), `${agent} 契约违约提示`).toContain("pass=false 时 issues 不能缺省")
      }
    }),
  )

  it.instance("beginDispatch claims notes for the target role and clears consumed", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { root, leaf } = yield* seedTree(1)
      yield* seedUserText(root.id, "需求")
      const workspace = yield* prepareOrThrow(leaf.id)

      yield* fs.writeWithDirs(
        path.join(workspace.sharedDir, "notes.jsonl"),
        [
          JSON.stringify({ time: 1, from: "collab_integration", to: "collab_check", text: "note-a" }),
          JSON.stringify({ time: 2, from: "collab_page_design", to: "collab_check", text: "note-b" }),
          JSON.stringify({ time: 3, from: "collab_check", to: "collab_requirement", text: "note-c" }),
          "{bad json",
        ].join("\n") + "\n",
      )

      const first = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_n1"),
        agent: "collab_check",
        description: "检查",
      })
      expect(first.injection).toContain("给你的留言")
      expect(first.injection).toContain("note-a")
      expect(first.injection).toContain("note-b")
      expect(first.injection).not.toContain("note-c")

      const after = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "notes.jsonl"))
      expect(after).toContain("note-c")
      expect(after).not.toContain("note-a")
      expect(after).not.toContain("{bad json")

      const second = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_n2"),
        agent: "collab_requirement",
        description: "需求",
      })
      expect(second.injection).toContain("note-c")

      const third = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_n3"),
        agent: "collab_design_spec",
        description: "设计",
      })
      expect(third.injection).not.toContain("给你的留言")
    }),
  )

  it.instance("concurrent appendNote does not lose notes, dispatch consumes all", () =>
    Effect.gen(function* () {
      const collab = yield* Collab.Service
      const fs = yield* AppFileSystem.Service
      const { leaf } = yield* seedTree(1)
      const workspace = yield* prepareOrThrow(leaf.id)

      const fibers = yield* Effect.forEach(
        Array.from({ length: 4 }, (_, index) => index),
        (index) =>
          Effect.forkChild(
            collab.appendNote({
              sessionID: leaf.id,
              from: "collab_page_design",
              to: "collab_check",
              text: `并发留言 ${index}`,
            }),
          ),
      )
      yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber))

      const lines = (yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "notes.jsonl")))?.split("\n").filter((line) => line.trim().length > 0)
      expect(lines).toHaveLength(4)

      const dispatch = yield* collab.beginDispatch({
        workspace,
        sessionID: leaf.id,
        taskID: SessionID.make("ses_consume"),
        agent: "collab_check",
        description: "检查",
      })
      expect(dispatch.injection).toContain("并发留言 3")
      const remaining = yield* fs.readFileStringSafe(path.join(workspace.sharedDir, "notes.jsonl"))
      expect(remaining?.trim().length ?? 0).toBe(0)
    }),
  )
})

test("extractPageSlugs tolerates suffixes, bullets, quotes; ignores prose", () => {
  expect(Collab.extractPageSlugs("page-slug: settings")).toEqual(["settings"])
  expect(Collab.extractPageSlugs("page-slug: settings.html")).toEqual(["settings"])
  expect(Collab.extractPageSlugs("- page-slug: user-profile")).toEqual(["user-profile"])
  expect(Collab.extractPageSlugs("page-slug:settings")).toEqual(["settings"])
  expect(Collab.extractPageSlugs("page-slug:settings")).toEqual(["settings"])
  expect(Collab.extractPageSlugs("page-slug: `home`")).toEqual(["home"])
  expect(Collab.extractPageSlugs("page-slug: a\npage-slug: a\npage-slug: b")).toEqual(["a", "b"])
  // 不命中:标题行(冒号在 page-slug 之前)、中文 slug、行中提及、无冒号
  expect(Collab.extractPageSlugs("每页 prompt 含【本页信息】:page-slug、页面名")).toEqual([])
  expect(Collab.extractPageSlugs("page-slug: 中文页")).toEqual([])
  expect(Collab.extractPageSlugs("见下文对 page-slug 的说明")).toEqual([])
  expect(Collab.extractPageSlugs("没有标记的普通任务")).toEqual([])
})
