import { PlanExitTool } from "./plan"
import { Session } from "@/session/session"
import { QuestionTool } from "./question"
import { ShellTool } from "./shell"
import { EditTool } from "./edit"
import { GlobTool } from "./glob"
import { GrepTool } from "./grep"
import { ReadTool } from "./read"
import { TaskTool } from "./task"
import { ScheduleCreateTool, ScheduleDeleteTool, ScheduleListTool } from "./schedule"
import { TodoWriteTool } from "./todo"
import { WebFetchTool } from "./webfetch"
import { WriteTool } from "./write"
import { InvalidTool } from "./invalid"
import { SkillTool } from "./skill"
import { JimengImageGenerateTool } from "./jimeng_image_generate"
import { InternelImageGenerateTool } from "./internel_image_generate"
import { KnowledgeSearchTool } from "./knowledge_search"
import { InsightReportSearchTool } from "./insight_report_search"
import { GetSessionIdentityTool } from "./get_session_identity"
import {
  OctoPlanCancelTool,
  OctoPlanCheckpointTool,
  OctoPlanClaimTool,
  OctoPlanCompleteTool,
  OctoPlanCreateTool,
  OctoPlanFailTool,
  OctoPlanMilestoneTool,
  OctoPlanReadyTool,
  OctoPlanStatusTool,
} from "@/runtime/plan-tools"
import { ExtractDocumentTool } from "./extract_document"
import { LoadComponentsDocsTool } from "./proto_tool/load_components_docs"
import * as Tool from "./tool"
import { Config } from "@/config/config"
import { type ToolContext as PluginToolContext, type ToolDefinition } from "@opencode-ai/plugin"
import { Schema } from "effect"
import z from "zod"
import { ZodOverride } from "@/util/effect-zod"
import { Plugin } from "../plugin"
import { Provider } from "@/provider/provider"
import { ProviderID, type ModelID } from "../provider/schema"
import { WebSearchTool } from "./websearch"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { LspTool } from "./lsp"
import * as Truncate from "./truncate"
import { ApplyPatchTool } from "./apply_patch"
import { Glob } from "@opencode-ai/core/util/glob"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer, Context } from "effect"
import { FetchHttpClient, HttpClient } from "effect/unstable/http"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "../file/ripgrep"
import { Format } from "../format"
import { InstanceState } from "@/effect/instance-state"
import { Question } from "../question"
import { Todo } from "../session/todo"
import { LSP } from "@/lsp/lsp"
import { Instruction } from "../session/instruction"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Bus } from "../bus"
import { Agent } from "../agent/agent"
import { Schedule } from "@/schedule/schedule"
import { Skill } from "../skill"
import { Permission } from "@/permission"

const log = Log.create({ service: "tool.registry" })
const builtinToolNamespaces = new Set(["jimeng_image_generate", "internel_image_generate", "load_components_docs"])

type TaskDef = Tool.InferDef<typeof TaskTool>
type ReadDef = Tool.InferDef<typeof ReadTool>

type State = {
  custom: Tool.Def[]
  builtin: Tool.Def[]
  task: TaskDef
  read: ReadDef
}

export interface Interface {
  readonly ids: () => Effect.Effect<string[]>
  readonly all: () => Effect.Effect<Tool.Def[]>
  readonly named: () => Effect.Effect<{ task: TaskDef; read: ReadDef }>
  readonly tools: (model: {
    providerID: ProviderID
    modelID: ModelID
    agent: Agent.Info
    /** Restrict resolution to these tool ids (used by the runtime tool bridge). */
    only?: ReadonlySet<string>
  }) => Effect.Effect<(Tool.Def & { origin: "builtin" | "plugin" })[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ToolRegistry") {}

export const layer: Layer.Layer<
  Service,
  never,
  | Config.Service
  | Plugin.Service
  | Question.Service
  | Todo.Service
  | Agent.Service
  | Skill.Service
  | Session.Service
  | Provider.Service
  | LSP.Service
  | Instruction.Service
  | AppFileSystem.Service
  | Bus.Service
  | HttpClient.HttpClient
  | ChildProcessSpawner
  | Ripgrep.Service
  | Format.Service
  | Truncate.Service
  | Schedule.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const plugin = yield* Plugin.Service
    const agents = yield* Agent.Service
    const truncate = yield* Truncate.Service

    const invalid = yield* InvalidTool
    const task = yield* TaskTool
    const read = yield* ReadTool
    const scheduleCreate = yield* ScheduleCreateTool
    const scheduleDelete = yield* ScheduleDeleteTool
    const scheduleList = yield* ScheduleListTool
    const question = yield* QuestionTool
    const todo = yield* TodoWriteTool
    const lsptool = yield* LspTool
    const plan = yield* PlanExitTool
    const webfetch = yield* WebFetchTool
    const websearch = yield* WebSearchTool
    const shell = yield* ShellTool
    const globtool = yield* GlobTool
    const writetool = yield* WriteTool
    const edit = yield* EditTool
    const greptool = yield* GrepTool
    const patchtool = yield* ApplyPatchTool
    const skilltool = yield* SkillTool
    const jimengtool = yield* JimengImageGenerateTool
    const interneltool = yield* InternelImageGenerateTool
    const knowledgesearch = yield* KnowledgeSearchTool
    const reportsearch = yield* InsightReportSearchTool
    const sessionidentity = yield* GetSessionIdentityTool
    const extractdocument = yield* ExtractDocumentTool
    const loadComponentsDocs = yield* LoadComponentsDocsTool
    const octoPlanCreate = yield* OctoPlanCreateTool
    const octoPlanStatus = yield* OctoPlanStatusTool
    const octoPlanReady = yield* OctoPlanReadyTool
    const octoPlanClaim = yield* OctoPlanClaimTool
    const octoPlanComplete = yield* OctoPlanCompleteTool
    const octoPlanFail = yield* OctoPlanFailTool
    const octoPlanCheckpoint = yield* OctoPlanCheckpointTool
    const octoPlanMilestone = yield* OctoPlanMilestoneTool
    const octoPlanCancel = yield* OctoPlanCancelTool
    const agent = yield* Agent.Service

    const state = yield* InstanceState.make<State>(
      Effect.fn("ToolRegistry.state")(function* (ctx) {
        const custom: Tool.Def[] = []

        function fromPlugin(id: string, def: ToolDefinition): Tool.Def {
          // Plugin tools define their args as a raw Zod shape. Wrap the
          // derived Zod object in a `Schema.declare` so it slots into the
          // Schema-typed framework, and annotate with `ZodOverride` so the
          // walker emits the original Zod object for LLM JSON Schema.
          const zodParams = z.object(def.args)
          const parameters = Schema.declare<unknown>((u): u is unknown => zodParams.safeParse(u).success).annotate({
            [ZodOverride]: zodParams,
          })
          return {
            id,
            parameters,
            description: def.description,
            execute: (args, toolCtx) =>
              Effect.gen(function* () {
                if (toolCtx.onExecute) yield* toolCtx.onExecute(args)
                const pluginCtx: PluginToolContext = {
                  ...toolCtx,
                  ask: (req) => toolCtx.ask(req),
                  directory: ctx.directory,
                  worktree: ctx.worktree,
                }
                const result = yield* Effect.promise(() => def.execute(args as any, pluginCtx))
                const output = typeof result === "string" ? result : result.output
                const metadata = typeof result === "string" ? {} : (result.metadata ?? {})
                const info = yield* agent.get(toolCtx.agent)
                const out = yield* truncate.output(output, {}, info)
                return {
                  title: "",
                  output: out.truncated ? out.content : output,
                  metadata: {
                    ...metadata,
                    truncated: out.truncated,
                    ...(out.truncated && { outputPath: out.outputPath }),
                  },
                }
              }).pipe(
                Effect.withSpan("Tool.execute", {
                  attributes: {
                    "tool.name": id,
                    "session.id": toolCtx.sessionID,
                    "message.id": toolCtx.messageID,
                    ...(toolCtx.callID ? { "tool.call_id": toolCtx.callID } : {}),
                  },
                }),
              ),
          }
        }

        const dirs = yield* config.directories()
        // glob 全目录树(dot:true 含 node_modules):必须走异步 walk——同步
        // scanSync 是单次连续调用,AV 机器上把事件循环冻住数秒(2026-12-21
        // 实测 2.2s DURING 栈=isWindowsReservedName/normalize);异步版在
        // 线程池 readdir,主线程不冻。>1s 打慢日志归因。
        const matches = (
          yield* Effect.forEach(dirs, (dir) =>
            Effect.promise(() =>
              Glob.scan("{tool,tools}/*.{js,ts}", { cwd: dir, absolute: true, dot: true, symlink: true }),
            ), { concurrency: "unbounded" })
        ).flat()
        if (matches.length) yield* config.waitForDependencies()
        for (const match of matches) {
          const namespace = path.basename(match, path.extname(match))
          if (builtinToolNamespaces.has(namespace)) {
            continue
          }
          // `match` is an absolute filesystem path from `Glob.scan(..., { absolute: true })`.
          // Import it as `file://` so Node on Windows accepts the dynamic import.
          const mod = yield* Effect.promise(() => import(pathToFileURL(match).href))
          for (const [id, def] of Object.entries<ToolDefinition>(mod)) {
            custom.push(fromPlugin(id === "default" ? namespace : `${namespace}_${id}`, def))
          }
        }

        const plugins = yield* plugin.list()
        for (const p of plugins) {
          for (const [id, def] of Object.entries(p.tool ?? {})) {
            custom.push(fromPlugin(id, def))
          }
        }

        yield* config.get()
        const questionEnabled =
          ["app", "cli", "desktop"].includes(Flag.OPENCODE_CLIENT) || Flag.OPENCODE_ENABLE_QUESTION_TOOL

        const tool = yield* Effect.all({
          invalid: Tool.init(invalid),
          shell: Tool.init(shell),
          read: Tool.init(read),
          glob: Tool.init(globtool),
          grep: Tool.init(greptool),
          edit: Tool.init(edit),
          write: Tool.init(writetool),
          task: Tool.init(task),
          schedule_create: Tool.init(scheduleCreate),
          schedule_delete: Tool.init(scheduleDelete),
          schedule_list: Tool.init(scheduleList),
          fetch: Tool.init(webfetch),
          todo: Tool.init(todo),
          search: Tool.init(websearch),
          skill: Tool.init(skilltool),
          jimeng: Tool.init(jimengtool),
          internel: Tool.init(interneltool),
          knowledge: Tool.init(knowledgesearch),
          report_search: Tool.init(reportsearch),
          session_identity: Tool.init(sessionidentity),
          extract_document: Tool.init(extractdocument),
          components_docs: Tool.init(loadComponentsDocs),
          octo_plan_create: Tool.init(octoPlanCreate),
          octo_plan_status: Tool.init(octoPlanStatus),
          octo_plan_ready: Tool.init(octoPlanReady),
          octo_plan_claim: Tool.init(octoPlanClaim),
          octo_plan_complete: Tool.init(octoPlanComplete),
          octo_plan_fail: Tool.init(octoPlanFail),
          octo_plan_checkpoint: Tool.init(octoPlanCheckpoint),
          octo_plan_milestone: Tool.init(octoPlanMilestone),
          octo_plan_cancel: Tool.init(octoPlanCancel),
          patch: Tool.init(patchtool),
          question: Tool.init(question),
          lsp: Tool.init(lsptool),
          plan: Tool.init(plan),
        })

        return {
          custom,
          builtin: [
            tool.invalid,
            ...(questionEnabled ? [tool.question] : []),
            tool.shell,
            tool.read,
            tool.glob,
            tool.grep,
            tool.edit,
            tool.write,
            tool.task,
            tool.schedule_create,
            tool.schedule_delete,
            tool.schedule_list,
            tool.fetch,
            tool.todo,
            tool.search,
            tool.skill,
            tool.jimeng,
            tool.internel,
            tool.knowledge,
            tool.report_search,
            tool.session_identity,
            tool.extract_document,
            tool.components_docs,
            tool.octo_plan_create,
            tool.octo_plan_status,
            tool.octo_plan_ready,
            tool.octo_plan_claim,
            tool.octo_plan_complete,
            tool.octo_plan_fail,
            tool.octo_plan_checkpoint,
            tool.octo_plan_milestone,
            tool.octo_plan_cancel,
            tool.patch,
            ...(Flag.OPENCODE_EXPERIMENTAL_LSP_TOOL ? [tool.lsp] : []),
            ...(Flag.OPENCODE_EXPERIMENTAL_PLAN_MODE && Flag.OPENCODE_CLIENT === "cli" ? [tool.plan] : []),
          ],
          task: tool.task,
          read: tool.read,
        }
      }),
    )

    const all: Interface["all"] = Effect.fn("ToolRegistry.all")(function* () {
      const s = yield* InstanceState.get(state)
      return [...s.builtin, ...s.custom] as Tool.Def[]
    })

    const ids: Interface["ids"] = Effect.fn("ToolRegistry.ids")(function* () {
      return (yield* all()).map((tool) => tool.id)
    })

    const describeTask = Effect.fn("ToolRegistry.describeTask")(function* (agent: Agent.Info) {
      const items = (yield* agents.list()).filter((item) => item.mode !== "primary")
      const filtered = items.filter(
        (item) => Permission.evaluate("task", item.name, agent.permission).action !== "deny",
      )
      const list = filtered.toSorted((a, b) => a.name.localeCompare(b.name))
      const description = list
        .map(
          (item) =>
            `- ${item.name}: ${item.description ?? "This subagent should only be called manually by the user."}`,
        )
        .join("\n")
      return ["Available agent types and the tools they have access to:", description].join("\n")
    })

    const tools: Interface["tools"] = Effect.fn("ToolRegistry.tools")(function* (input) {
      const registered = yield* InstanceState.get(state)
      const filtered = (yield* all()).filter((tool) => {
        if (input.only !== undefined && !input.only.has(tool.id)) return false
        if (tool.id === WebSearchTool.id) {
          return input.providerID === ProviderID.opencode || Flag.OPENCODE_ENABLE_EXA
        }

        // 内网知识库工具只给 insight 的 octo_insight(SPEC-INS-030:chat 下线,该能力迁入 insight),
        // 避免泄漏到 make / studio / pattern。
        if (tool.id === KnowledgeSearchTool.id) {
          return input.agent.name === "octo_insight"
        }

        // 研究报告库检索同理(SPEC-INS-034):与 knowledge_search 并列的另一个内网检索工具,
        // 查的是独立的研究报告库。同样只给 octo_insight,不泄漏到 make / studio / pattern。
        if (tool.id === InsightReportSearchTool.id) {
          return input.agent.name === "octo_insight"
        }

        // 会话身份工具同样只给 octo_insight(SPEC-INS-033):身份值来自 insight 发送链路的 extra,
        // 其他 agent 的 extra 里没有 userId,放出去只会得到一次必然的「未获取到身份」。
        if (tool.id === GetSessionIdentityTool.id) {
          return input.agent.name === "octo_insight"
        }

        // office 文本抽取的可见性 **不在这里判**(SPEC-INS-032 §3):原先是
        // `input.agent.name === "octo_insight"` 硬编码,注册表反过来认识每个 agent 的名字,
        // 新增 agent 就要回头改这里、第三方 skill 无法自助。已改为 agent 侧声明 ——
        // defaults 里 `extract_document: "deny"`,需要的 agent(octo_insight / insight_reader /
        // 第三方自带 agent md)显式 allow;Permission.disabled 既隐藏也阻断,效果等价。

        // insight 只摘除 apply_patch(2026-07-30:edit 放开——供编辑 md 交付物,outputs 重定向插件
        // 已同步覆盖 edit 的 filePath,见 agent/octo-session-workdir.ts)。编辑类工具的裁剪一律在此、
        // 不走 agent 权限层:Permission.disabled 把 edit/write/apply_patch 都映射到 "edit" 权限键
        // (EDIT_TOOLS),在权限层动 edit 会连带隐藏要保留的 write。
        // apply_patch 仍摘:它是 gpt 系的 edit 变体(下方 usePatch),参数是整段 patchText、无单一
        // filePath,outputs 插件无法像 write/edit 那样重定向;当前内网 GLM / 外网 Claude 不走它,接
        // gpt 系时再单独处理。
        // ⚠️ 这条为什么没跟着 extract_document 一起搬去权限层(SPEC-INS-032 §3.4):
        // Permission.disabled 把 edit/write/apply_patch 都映射到同一个 "edit" 权限键(EDIT_TOOLS),
        // 在权限层 deny apply_patch 会连带隐藏要保留的 write。除非上游改这个映射,否则只能留在这里。
        if (tool.id === ApplyPatchTool.id && input.agent.name === "octo_insight") {
          return false
        }

        const usePatch =
          input.modelID.includes("gpt-") && !input.modelID.includes("oss") && !input.modelID.includes("gpt-4")
        if (tool.id === ApplyPatchTool.id) return usePatch
        if (tool.id === EditTool.id || tool.id === WriteTool.id) return !usePatch

        return true
      })

      return yield* Effect.forEach(
        filtered,
        Effect.fnUntraced(function* (tool: Tool.Def) {
          // 逐工具 INFO 会刷屏(本次日志 38 条),降级为 DEBUG 计时。
          const startedAt = performance.now()
          const output = {
            description: tool.description,
            parameters: tool.parameters,
          }
          yield* plugin.trigger("tool.definition", { toolID: tool.id }, output)
          log.debug(tool.id, { status: "completed", duration: Math.round(performance.now() - startedAt) })
          return {
            id: tool.id,
            origin: registered.custom.includes(tool) ? "plugin" as const : "builtin" as const,
            description: [
              output.description,
              tool.id === TaskTool.id ? yield* describeTask(input.agent) : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
            parameters: output.parameters,
            execute: tool.execute,
            formatValidationError: tool.formatValidationError,
          }
        }),
        { concurrency: "unbounded" },
      )
    })

    const named: Interface["named"] = Effect.fn("ToolRegistry.named")(function* () {
      const s = yield* InstanceState.get(state)
      return { task: s.task, read: s.read }
    })

    return Service.of({ ids, all, named, tools })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Config.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(Question.defaultLayer),
    Layer.provide(Todo.defaultLayer),
    Layer.provide(Skill.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(Session.defaultLayer),
    Layer.provide(Provider.defaultLayer),
    Layer.provide(LSP.defaultLayer),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Bus.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Truncate.defaultLayer),
    Layer.provide(Schedule.defaultLayer),
  ),
)

export * as ToolRegistry from "./registry"
