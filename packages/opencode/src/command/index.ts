import { BusEvent } from "@/bus/bus-event"
import { InstanceState } from "@/effect/instance-state"
import { elapsedMs, PerfPrefix, perfInfo } from "@/util/perf"
import { EffectBridge } from "@/effect/bridge"
import type { InstanceContext } from "@/project/instance"
import { SessionID, MessageID } from "@/session/schema"
import { Effect, Layer, Context, Schema } from "effect"
import path from "path"
import z from "zod"
import { zod, ZodOverride } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"
import { Config } from "@/config/config"
import { MCP } from "../mcp"
import { Skill } from "../skill"
import PROMPT_INITIALIZE from "./template/initialize.txt"
import PROMPT_REVIEW from "./template/review.txt"
import PROMPT_GOAL from "./template/goal.txt"
import PROMPT_COMPACT from "./template/compact.txt"

type State = {
  commands: Record<string, Info>
}

export const Event = {
  Executed: BusEvent.define(
    "command.executed",
    Schema.Struct({
      name: Schema.String,
      sessionID: SessionID,
      arguments: Schema.String,
      messageID: MessageID,
    }),
  ),
}

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["command", "mcp", "skill"])),
  // Some command templates are lazy promises from MCP prompt resolution.
  template: Schema.Unknown.annotate({ [ZodOverride]: z.promise(z.string()).or(z.string()) }),
  subtask: Schema.optional(Schema.Boolean),
  hints: Schema.Array(Schema.String),
})
  .annotate({ identifier: "Command" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

// for some reason zod is inferring `string` for z.promise(z.string()).or(z.string()) so we have to manually override it
export type Info = Omit<Schema.Schema.Type<typeof Info>, "template"> & { template: Promise<string> | string }

export function hints(template: string) {
  const result: string[] = []
  const numbered = template.match(/\$\d+/g)
  if (numbered) {
    for (const match of [...new Set(numbered)].sort()) result.push(match)
  }
  if (template.includes("$ARGUMENTS")) result.push("$ARGUMENTS")
  return result
}

export const Default = {
  INIT: "init",
  REVIEW: "review",
  COMPACT: "compact",
  GOAL: "goal",
} as const

export interface Interface {
  readonly get: (name: string) => Effect.Effect<Info | undefined>
  readonly list: () => Effect.Effect<Info[]>
  readonly refresh: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Command") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const skill = yield* Skill.Service

    const init = Effect.fn("Command.state")(function* (ctx: InstanceContext) {
      const startedAt = performance.now()
      const cfg = yield* config.get()
      const bridge = yield* EffectBridge.make()
      const commands: Record<string, Info> = {}

      commands[Default.INIT] = {
        name: Default.INIT,
        description: "guided AGENTS.md setup",
        source: "command",
        get template() {
          return PROMPT_INITIALIZE.replace("${path}", ctx.worktree)
        },
        hints: hints(PROMPT_INITIALIZE),
      }
      commands[Default.GOAL] = {
        name: Default.GOAL,
        description: "start or control a long-horizon goal [goal]",
        source: "command",
        get template() {
          return PROMPT_GOAL
        },
        hints: hints(PROMPT_GOAL),
      }
      commands[Default.REVIEW] = {
        name: Default.REVIEW,
        description: "review changes [commit|branch|pr], defaults to uncommitted",
        source: "command",
        get template() {
          return PROMPT_REVIEW.replace("${path}", ctx.worktree)
        },
        subtask: true,
        hints: hints(PROMPT_REVIEW),
      }

      for (const [name, command] of Object.entries(cfg.command ?? {})) {
        commands[name] = {
          name,
          agent: command.agent,
          model: command.model,
          description: command.description,
          source: "command",
          get template() {
            return command.template
          },
          subtask: command.subtask,
          hints: hints(command.template),
        }
      }

      for (const [name, prompt] of Object.entries(yield* mcp.prompts())) {
        commands[name] = {
          name,
          source: "mcp",
          description: prompt.description,
          get template() {
            return bridge.promise(
              mcp
                .getPrompt(
                  prompt.client,
                  prompt.name,
                  prompt.arguments
                    ? Object.fromEntries(prompt.arguments.map((argument, i) => [argument.name, `$${i + 1}`]))
                    : {},
                )
                .pipe(
                  Effect.map(
                    (template) =>
                      template?.messages
                        .map((message) => (message.content.type === "text" ? message.content.text : ""))
                        .join("\n") || "",
                  ),
                ),
            )
          },
          hints: prompt.arguments?.map((_, i) => `$${i + 1}`) ?? [],
        }
      }

      const skillCommand = (name: string, item: Skill.Info): Info => ({
        name,
        description: item.description,
        source: "skill",
        get template() {
          return Effect.runPromise(
            skill.files(item).pipe(Effect.map((files) => Skill.formatLoaded(item, files))),
          )
        },
        hints: [],
      })

      // compact/summarize 是 SessionPrompt.command 里的拦截命令(见 prompt.ts compactCommand),
      // 不走模板执行;注册 stub 只为让 command.list() → 前端 sync.data.command 能命中多斜杠检测,
      // 使 /compact、/summarize 在 GET /command 与 /make 等输入框中可被识别为命令而发送。
      commands[Default.COMPACT] = {
        name: Default.COMPACT,
        description: "summarize and compact the current session",
        source: "command",
        get template() {
          return PROMPT_COMPACT
        },
        hints: [],
      }
      commands["summarize"] = {
        name: "summarize",
        description: "alias of /compact, summarize and compact the current session",
        source: "command",
        get template() {
          return PROMPT_COMPACT
        },
        hints: [],
      }

      for (const item of yield* skill.all()) {
        if (!commands[item.name]) {
          commands[item.name] = skillCommand(item.name, item)
        }
        // 同时用 skill 目录名(文件夹名)注册别名,使 /文件夹名 也能命中 cmd.source==="skill" 走 session.command,
        // 进而触发 prompt.ts 的 skill.used 发布。
        const dirName = path.basename(path.dirname(item.location))
        if (dirName && dirName !== item.name && !commands[dirName]) {
          commands[dirName] = skillCommand(dirName, item)
        }
      }

      perfInfo(PerfPrefix.command, "build.complete", {
        directory: ctx.directory,
        durationMs: elapsedMs(startedAt),
        count: Object.keys(commands).length,
      })
      return {
        commands,
      }
    })

    const state = yield* InstanceState.make<State>((ctx) => init(ctx))

    const get = Effect.fn("Command.get")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      return s.commands[name]
    })

    const list = Effect.fn("Command.list")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.values(s.commands)
    })

    // Command.state 把 skill.all() 的结果缓存为 slash command,
    // skill 列表变化时必须同步刷新所有 directory,否则旧 skill 命令残留 / 新 skill 命令缺失。
    const refresh = Effect.fn("Command.refresh")(function* () {
      const startedAt = performance.now()
      yield* InstanceState.invalidateAll(state)
      perfInfo(PerfPrefix.command, "refresh.complete", { durationMs: elapsedMs(startedAt) })
    })

    return Service.of({ get, list, refresh })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(Config.defaultLayer),
  Layer.provide(MCP.defaultLayer),
  Layer.provide(Skill.defaultLayer),
)

export * as Command from "."
