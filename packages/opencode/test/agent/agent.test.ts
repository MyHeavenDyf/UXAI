import { afterEach, beforeEach, describe, test, expect } from "bun:test"
import { Effect } from "effect"
import path from "path"
import { disposeAllInstances, provideInstance, tmpdir } from "../fixture/fixture"
import { Instance } from "../../src/project/instance"
import { WithInstance } from "../../src/project/with-instance"
import { Agent } from "../../src/agent/agent"
import { Permission } from "../../src/permission"
import { Global } from "@opencode-ai/core/global"
import { MemoryStore } from "../../src/memory/store"
import { paths as memoryPaths } from "../../src/memory/persist"

// Helper to evaluate permission for a tool with wildcard pattern
function evalPerm(agent: Agent.Info | undefined, permission: string): Permission.Action | undefined {
  if (!agent) return undefined
  return Permission.evaluate(permission, "*", agent.permission).action
}

// 带 pattern 的求值(SPEC-INS-032 §5.2:task 的候选白/黑名单是 pattern 级的)
function evalPermPattern(
  agent: Agent.Info | undefined,
  permission: string,
  pattern: string,
): Permission.Action | undefined {
  if (!agent) return undefined
  return Permission.evaluate(permission, pattern, agent.permission).action
}

function load<A>(dir: string, fn: (svc: Agent.Interface) => Effect.Effect<A>) {
  return Effect.runPromise(provideInstance(dir)(Agent.Service.use(fn)).pipe(Effect.provide(Agent.defaultLayer)))
}

afterEach(async () => {
  await disposeAllInstances()
})

test("returns default native agents when no config", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agents = await load(tmp.path, (svc) => svc.list())
      const names = agents.map((a) => a.name)
      expect(names).toContain("octo_ai")
      expect(names).toContain("plan")
      expect(names).toContain("general")
      expect(names).toContain("explore")
      expect(names).toContain("compaction")
      expect(names).toContain("title")
      expect(names).toContain("summary")
    },
  })
})

test("octo_ai agent has correct default properties", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai).toBeDefined()
      expect(octo_ai?.mode).toBe("primary")
      expect(octo_ai?.native).toBe(true)
      expect(evalPerm(octo_ai, "edit")).toBe("allow")
      expect(evalPerm(octo_ai, "bash")).toBe("allow")
    },
  })
})

test("plan agent denies edits except .opencode/plans/*", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const plan = await load(tmp.path, (svc) => svc.get("plan"))
      expect(plan).toBeDefined()
      // Wildcard is denied
      expect(evalPerm(plan, "edit")).toBe("deny")
      // But specific path is allowed
      expect(Permission.evaluate("edit", ".opencode/plans/foo.md", plan!.permission).action).toBe("allow")
    },
  })
})

test("explore agent denies edit and write", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const explore = await load(tmp.path, (svc) => svc.get("explore"))
      expect(explore).toBeDefined()
      expect(explore?.mode).toBe("subagent")
      expect(evalPerm(explore, "edit")).toBe("deny")
      expect(evalPerm(explore, "write")).toBe("deny")
      expect(evalPerm(explore, "todowrite")).toBe("deny")
    },
  })
})

test("explore agent asks for external directories and allows whitelisted external paths", async () => {
  const { Truncate } = await import("../../src/tool/truncate")
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const explore = await load(tmp.path, (svc) => svc.get("explore"))
      expect(explore).toBeDefined()
      expect(Permission.evaluate("external_directory", "/some/other/path", explore!.permission).action).toBe("ask")
      expect(Permission.evaluate("external_directory", Truncate.GLOB, explore!.permission).action).toBe("allow")
      expect(
        Permission.evaluate("external_directory", path.join(Global.Path.tmp, "agent-work"), explore!.permission).action,
      ).toBe("allow")
    },
  })
})

test("general agent denies todo tools", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const general = await load(tmp.path, (svc) => svc.get("general"))
      expect(general).toBeDefined()
      expect(general?.mode).toBe("subagent")
      expect(general?.hidden).toBeUndefined()
      expect(evalPerm(general, "todowrite")).toBe("deny")
    },
  })
})

test("compaction agent denies all permissions", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const compaction = await load(tmp.path, (svc) => svc.get("compaction"))
      expect(compaction).toBeDefined()
      expect(compaction?.hidden).toBe(true)
      expect(evalPerm(compaction, "bash")).toBe("deny")
      expect(evalPerm(compaction, "edit")).toBe("deny")
      expect(evalPerm(compaction, "read")).toBe("deny")
    },
  })
})

test("custom agent from config creates new agent", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        my_custom_agent: {
          model: "openai/gpt-4",
          description: "My custom agent",
          temperature: 0.5,
          top_p: 0.9,
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const custom = await load(tmp.path, (svc) => svc.get("my_custom_agent"))
      expect(custom).toBeDefined()
      expect(String(custom?.model?.providerID)).toBe("openai")
      expect(String(custom?.model?.modelID)).toBe("gpt-4")
      expect(custom?.description).toBe("My custom agent")
      expect(custom?.temperature).toBe(0.5)
      expect(custom?.topP).toBe(0.9)
      expect(custom?.native).toBe(false)
      expect(custom?.mode).toBe("all")
    },
  })
})

test("custom agent config overrides native agent properties", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          model: "anthropic/claude-3",
          description: "Custom octo_ai agent",
          temperature: 0.7,
          color: "#FF0000",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai).toBeDefined()
      expect(String(octo_ai?.model?.providerID)).toBe("anthropic")
      expect(String(octo_ai?.model?.modelID)).toBe("claude-3")
      expect(octo_ai?.description).toBe("Custom octo_ai agent")
      expect(octo_ai?.temperature).toBe(0.7)
      expect(octo_ai?.color).toBe("#FF0000")
      expect(octo_ai?.native).toBe(true)
    },
  })
})

test("agent disable removes agent from list", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        explore: { disable: true },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const explore = await load(tmp.path, (svc) => svc.get("explore"))
      expect(explore).toBeUndefined()
      const agents = await load(tmp.path, (svc) => svc.list())
      const names = agents.map((a) => a.name)
      expect(names).not.toContain("explore")
    },
  })
})

test("agent permission config merges with defaults", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          permission: {
            bash: {
              "rm -rf *": "deny",
            },
          },
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai).toBeDefined()
      // Specific pattern is denied
      expect(Permission.evaluate("bash", "rm -rf *", octo_ai!.permission).action).toBe("deny")
      // Edit still allowed
      expect(evalPerm(octo_ai, "edit")).toBe("allow")
    },
  })
})

test("global permission config applies to all agents", async () => {
  await using tmp = await tmpdir({
    config: {
      permission: {
        bash: "deny",
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai).toBeDefined()
      expect(evalPerm(octo_ai, "bash")).toBe("deny")
    },
  })
})

test("agent steps/maxSteps config sets steps property", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: { steps: 50 },
        plan: { maxSteps: 100 },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      const plan = await load(tmp.path, (svc) => svc.get("plan"))
      expect(octo_ai?.steps).toBe(50)
      expect(plan?.steps).toBe(100)
    },
  })
})

test("agent mode can be overridden", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        explore: { mode: "primary" },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const explore = await load(tmp.path, (svc) => svc.get("explore"))
      expect(explore?.mode).toBe("primary")
    },
  })
})

test("agent name can be overridden", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: { name: "Builder" },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai?.name).toBe("Builder")
    },
  })
})

test("agent prompt can be set from config", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: { prompt: "Custom system prompt" },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai?.prompt).toBe("Custom system prompt")
    },
  })
})

test("unknown agent properties are placed into options", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          random_property: "hello",
          another_random: 123,
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai?.options.random_property).toBe("hello")
      expect(octo_ai?.options.another_random).toBe(123)
    },
  })
})

test("agent options merge correctly", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          options: {
            custom_option: true,
            another_option: "value",
          },
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(octo_ai?.options.custom_option).toBe(true)
      expect(octo_ai?.options.another_option).toBe("value")
    },
  })
})

test("multiple custom agents can be defined", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        agent_a: {
          description: "Agent A",
          mode: "subagent",
        },
        agent_b: {
          description: "Agent B",
          mode: "primary",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agentA = await load(tmp.path, (svc) => svc.get("agent_a"))
      const agentB = await load(tmp.path, (svc) => svc.get("agent_b"))
      expect(agentA?.description).toBe("Agent A")
      expect(agentA?.mode).toBe("subagent")
      expect(agentB?.description).toBe("Agent B")
      expect(agentB?.mode).toBe("primary")
    },
  })
})

test("Agent.list keeps the default agent first and sorts the rest by name", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "plan",
      agent: {
        zebra: {
          description: "Zebra",
          mode: "subagent",
        },
        alpha: {
          description: "Alpha",
          mode: "subagent",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const names = (await load(tmp.path, (svc) => svc.list())).map((a) => a.name)
      expect(names[0]).toBe("plan")
      expect(names.slice(1)).toEqual(names.slice(1).toSorted((a, b) => a.localeCompare(b)))
    },
  })
})

test("Agent.get returns undefined for non-existent agent", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const nonExistent = await load(tmp.path, (svc) => svc.get("does_not_exist"))
      expect(nonExistent).toBeUndefined()
    },
  })
})

test("default permission includes doom_loop and external_directory as ask", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(evalPerm(octo_ai, "doom_loop")).toBe("ask")
      expect(evalPerm(octo_ai, "external_directory")).toBe("ask")
    },
  })
})

// SPEC-INS-021 §1:octo_insight 工具白名单(deny = 隐藏 + 阻断,双层生效)
test("octo_insight denies escape-hatch tools and keeps analysis toolset", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const insight = await load(tmp.path, (svc) => svc.get("octo_insight"))
      expect(insight).toBeDefined()
      // deny 清单(edit/apply_patch 不在权限层——EDIT_TOOLS 共享 "edit" 权限键,deny 会连带
      // 隐藏要保留的 write,改在 registry.ts tools() 按 agent 裁剪;权限层 edit 维持 defaults allow
      // 以保 write 的执行链路)
      //
      // 2026-07-30 起 bash / todowrite 已在权限层放开(bash 供 interview-analysis skill,
      // todowrite 是 skill 多步执行的进度载体),断言随之更新 —— bash 的"逃生口"关闭改由
      // chip turn 的 buildToolGate 单点负责,不再靠常驻 deny。
      expect(evalPerm(insight, "bash")).toBe("allow")
      expect(evalPerm(insight, "edit")).toBe("allow")
      expect(evalPerm(insight, "todowrite")).toBe("allow")
      expect(evalPerm(insight, "jimeng_image_generate")).toBe("deny")
      expect(evalPerm(insight, "internel_image_generate")).toBe("deny")
      // 保留集(webfetch/websearch 经 2026-07-11 spec 修订保留)
      expect(evalPerm(insight, "extract_document")).toBe("allow")
      expect(evalPerm(insight, "read")).toBe("allow")
      expect(evalPerm(insight, "grep")).toBe("allow")
      expect(evalPerm(insight, "glob")).toBe("allow")
      expect(evalPerm(insight, "write")).toBe("allow")
      // task:通配 pattern 求值是 deny(SPEC-INS-032 v2 起 insight 的候选收敛到 insight_reader
      // 一个,`"*": deny` 挡掉 general / explore),但**工具本身仍可见可用** —— 那由
      // Permission.disabled 判定(见下面 "only a task candidate" 用例)。两者语义不同,别混。
      // 副作用只有一处且是往对的方向:truncate.ts 的 hasTaskTool 现在对 insight 返回 false,
      // 截断提示从「派 explore agent 处理」换成「用 Grep / Read offset」—— explore 已经不在
      // insight 的候选里了,原提示会让模型去派一个它根本没有的 subagent。
      expect(evalPerm(insight, "task")).toBe("deny")
      expect(Permission.disabled(["task"], insight!.permission).has("task")).toBe(false)
      expect(evalPerm(insight, "skill")).toBe("allow")
      expect(evalPerm(insight, "webfetch")).toBe("allow")
      expect(evalPerm(insight, "websearch")).toBe("allow")
      // 内置 MCP 绑定:uxr-tool(用研)+ octo-d2c(与 make 链同源,洞察页取设计数据)
      expect(insight?.mcp).toEqual(["uxr-tool", "octo-d2c"])
      // 外部目录询问不放宽(SPEC-INS-021 §2)
      expect(evalPerm(insight, "external_directory")).toBe("ask")
    },
  })
})

// 用例意图 = 「全局 defaults 不禁 webfetch」。原先拿 octo_ai 验,但 octo_ai 自己显式 deny 了
// webfetch(见 agent.ts 的 octo_ai 条目),断言与配置长期打架。改用不覆盖该键的 general 验默认值,
// 并顺带把 octo_ai 的显式 deny 也钉住 —— 两条各测各的,不再互相冒充。
test("webfetch is allowed by default", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const general = await load(tmp.path, (svc) => svc.get("general"))
      expect(evalPerm(general, "webfetch")).toBe("allow")
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(evalPerm(octo_ai, "webfetch")).toBe("deny")
    },
  })
})

test("legacy tools config converts to permissions", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          tools: {
            bash: false,
            read: false,
          },
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(evalPerm(octo_ai, "bash")).toBe("deny")
      expect(evalPerm(octo_ai, "read")).toBe("deny")
    },
  })
})

test("legacy tools config maps write/edit/patch to edit permission", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          tools: {
            write: false,
          },
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(evalPerm(octo_ai, "edit")).toBe("deny")
    },
  })
})

test("Truncate.GLOB is allowed even when user denies external_directory globally", async () => {
  const { Truncate } = await import("../../src/tool/truncate")
  await using tmp = await tmpdir({
    config: {
      permission: {
        external_directory: "deny",
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, octo_ai!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", Truncate.DIR, octo_ai!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", "/some/other/path", octo_ai!.permission).action).toBe("deny")
    },
  })
})

test("global tmp directory children are allowed for external_directory", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(
        Permission.evaluate("external_directory", path.join(Global.Path.tmp, "scratch"), octo_ai!.permission).action,
      ).toBe("allow")
      expect(Permission.evaluate("external_directory", "/some/other/path", octo_ai!.permission).action).toBe("ask")
    },
  })
})

test("Truncate.GLOB is allowed even when user denies external_directory per-agent", async () => {
  const { Truncate } = await import("../../src/tool/truncate")
  await using tmp = await tmpdir({
    config: {
      agent: {
        octo_ai: {
          permission: {
            external_directory: "deny",
          },
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, octo_ai!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", Truncate.DIR, octo_ai!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", "/some/other/path", octo_ai!.permission).action).toBe("deny")
    },
  })
})

test("explicit Truncate.GLOB deny is respected", async () => {
  const { Truncate } = await import("../../src/tool/truncate")
  await using tmp = await tmpdir({
    config: {
      permission: {
        external_directory: {
          "*": "deny",
          [Truncate.GLOB]: "deny",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const build = await load(tmp.path, (svc) => svc.get("build"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, build!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", Truncate.DIR, build!.permission).action).toBe("deny")
    },
  })
})

test("skill directories are allowed for external_directory", async () => {
  await using tmp = await tmpdir({
    git: true,
    init: async (dir) => {
      const skillDir = path.join(dir, ".opencode", "skill", "perm-skill")
      await Bun.write(
        path.join(skillDir, "SKILL.md"),
        `---
name: perm-skill
description: Permission skill.
---

# Permission Skill
`,
      )
    },
  })

  const home = process.env.OCTO_TEST_HOME
  process.env.OCTO_TEST_HOME = tmp.path

  try {
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octo_ai = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const skillDir = path.join(tmp.path, ".opencode", "skill", "perm-skill")
        const target = path.join(skillDir, "reference", "notes.md")
        expect(Permission.evaluate("external_directory", target, octo_ai!.permission).action).toBe("allow")
      },
    })
  } finally {
    process.env.OCTO_TEST_HOME = home
  }
})

describe("built-in memory auto-approval", () => {
  // preload 对整个测试进程设置了 OCTO_DISABLE_MEMORY=1;记忆规则只在记忆功能开启时追加
  const envDisabled = process.env.OCTO_DISABLE_MEMORY
  beforeEach(() => {
    delete process.env.OCTO_DISABLE_MEMORY
  })
  afterEach(() => {
    process.env.OCTO_DISABLE_MEMORY = envDisabled
  })

  const project = (dir: string) => memoryPaths(MemoryStore.scopeID(dir))
  const personal = () => memoryPaths(MemoryStore.PERSONAL_SCOPE_ID)
  // read 工具询问 external_directory 时用的是所在目录的 `<dir>/*`
  const askGlob = (file: string) => path.join(path.dirname(file), "*")
  const writeConfig = (dir: string, config: Record<string, unknown>) =>
    Bun.write(
      path.join(dir, "opencode.json"),
      JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }),
    )

  test("当前项目的记忆索引与正文自动放行,内部状态文件与普通文件的权限不变", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const { dir, index, topics } = project(tmp.path)
        const topic = path.join(topics, "pkg_manager.md")
        // 索引与正文:read 与 external_directory 两道检查都放行,不会弹授权
        for (const file of [index, topic]) {
          expect(evalPermPattern(octoAi, "read", file)).toBe("allow")
          expect(evalPermPattern(octoAi, "external_directory", askGlob(file))).toBe("allow")
        }
        // 作用域目录及其下的锁/墓碑/游标等内部文件、topics 下的非记忆文件仍需用户确认
        for (const file of [
          dir,
          path.join(dir, ".lock"),
          path.join(dir, ".tombstones.json"),
          path.join(dir, ".cursors", "ses_1"),
          path.join(dir, ".migrations", "journal.json"),
          path.join(topics, "notes.txt"),
        ]) {
          expect(evalPermPattern(octoAi, "read", file)).toBe("ask")
        }
        // 普通文件保持原有行为
        expect(evalPermPattern(octoAi, "read", path.join(tmp.path, "notes.md"))).toBe("allow")
        expect(evalPermPattern(octoAi, "read", path.join(tmp.path, ".env"))).toBe("ask")
        expect(evalPermPattern(octoAi, "external_directory", "/some/other/path")).toBe("ask")
      },
    })
  })

  test("启用个人记忆时,个人作用域的索引与正文同样自动放行", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const { index, topics } = personal()
        for (const file of [index, path.join(topics, "language_preference.md")]) {
          expect(evalPermPattern(octoAi, "read", file)).toBe("allow")
          expect(evalPermPattern(octoAi, "external_directory", askGlob(file))).toBe("allow")
        }
      },
    })
  })

  test("关闭个人记忆时不授予个人作用域的读取权限", async () => {
    await using tmp = await tmpdir({ config: { memory: { personal: false } } })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const { index, topics } = personal()
        expect(evalPermPattern(octoAi, "external_directory", askGlob(index))).toBe("ask")
        expect(evalPermPattern(octoAi, "external_directory", askGlob(path.join(topics, "x.md")))).toBe("ask")
        // 当前项目的记忆不受影响
        expect(evalPermPattern(octoAi, "external_directory", askGlob(project(tmp.path).index))).toBe("allow")
      },
    })
  })

  test("其他项目的记忆不获得自动授权", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const other = memoryPaths(MemoryStore.scopeID(path.join(tmp.path, "other-project")))
        expect(evalPermPattern(octoAi, "external_directory", askGlob(other.index))).toBe("ask")
        expect(evalPermPattern(octoAi, "external_directory", askGlob(path.join(other.topics, "x.md")))).toBe("ask")
      },
    })
  })

  test("用户为 agent 显式配置的 read: ask 同样优先于记忆放行", async () => {
    // 内置 agent 的默认 ask(external_directory)会被记忆放行覆盖(见上方用例);
    // 配置文件里为 agent 写的 permission 属于用户配置,与 deny 一样保持优先
    await using tmp = await tmpdir({
      config: { agent: { planner: { mode: "primary", permission: { read: "ask" } } } },
    })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const planner = await load(tmp.path, (svc) => svc.get("planner"))
        const { index, topics } = project(tmp.path)
        expect(evalPermPattern(planner, "read", index)).toBe("ask")
        expect(evalPermPattern(planner, "read", path.join(topics, "pkg_manager.md"))).toBe("ask")
        expect(evalPermPattern(planner, "read", path.join(tmp.path, "notes.md"))).toBe("ask")
        // 用户未触及的 external_directory 默认 ask 仍被覆盖为放行
        expect(evalPermPattern(planner, "external_directory", askGlob(path.join(topics, "pkg_manager.md")))).toBe(
          "allow",
        )
      },
    })
  })

  test("用户显式配置的 external_directory deny 不被放宽", async () => {
    await using tmp = await tmpdir({ config: { permission: { external_directory: "deny" } } })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const { index, topics } = project(tmp.path)
        expect(evalPermPattern(octoAi, "external_directory", askGlob(index))).toBe("deny")
        expect(evalPermPattern(octoAi, "external_directory", askGlob(path.join(topics, "pkg_manager.md")))).toBe(
          "deny",
        )
      },
    })
  })

  test("用户显式配置的 read deny 仍然优先于记忆放行", async () => {
    await using tmp = await tmpdir()
    const { index, topics } = project(tmp.path)
    const denied = path.join(topics, "pkg_manager.md")
    await writeConfig(tmp.path, { permission: { read: { [denied]: "deny" } } })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        expect(evalPermPattern(octoAi, "read", denied)).toBe("deny")
        // 未被 deny 的记忆照常放行
        expect(evalPermPattern(octoAi, "read", index)).toBe("allow")
        expect(evalPermPattern(octoAi, "read", path.join(topics, "deploy_flow.md"))).toBe("allow")
      },
    })
  })

  test("agent 级 read: deny 使 read 工具整体禁用,不追加记忆规则", async () => {
    await using tmp = await tmpdir({ config: { agent: { octo_ai: { permission: { read: "deny" } } } } })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        expect(Permission.disabled(["read"], octoAi.permission).has("read")).toBe(true)
        expect(evalPermPattern(octoAi, "read", project(tmp.path).index)).toBe("deny")
      },
    })
  })

  test("read 被整体禁用的内置 agent 不追加记忆规则", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const compaction = await load(tmp.path, (svc) => svc.get("compaction"))
        // 追加带具体路径的 read 规则会让 Permission.disabled 误判为可用,把 read 工具暴露给模型
        expect(Permission.disabled(["read"], compaction.permission).has("read")).toBe(true)
        expect(evalPermPattern(compaction, "read", project(tmp.path).index)).toBe("deny")
        // octo_make_plan 的 external_directory 本就是 deny:不放宽,read 仍为其自带的 ask
        const plan = await load(tmp.path, (svc) => svc.get("octo_make_plan"))
        const { index, topics } = project(tmp.path)
        expect(evalPermPattern(plan, "external_directory", askGlob(index))).toBe("deny")
        expect(evalPermPattern(plan, "read", path.join(topics, "pkg_manager.md"))).toBe("ask")
      },
    })
  })

  test("路径分隔符不影响权限匹配(Windows 与 Linux 行为一致)", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const octoAi = await load(tmp.path, (svc) => svc.get("octo_ai"))
        const { index, topics } = project(tmp.path)
        const variants = (file: string) => [file.replaceAll("\\", "/"), file.replaceAll("/", "\\")]
        for (const file of variants(index)) expect(evalPermPattern(octoAi, "read", file)).toBe("allow")
        for (const file of variants(path.join(topics, "pkg_manager.md"))) {
          expect(evalPermPattern(octoAi, "read", file)).toBe("allow")
        }
        for (const file of variants(askGlob(index))) {
          expect(evalPermPattern(octoAi, "external_directory", file)).toBe("allow")
        }
      },
    })
  })
})

test("defaultAgent returns octo_ai when no default_agent config", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agent = await load(tmp.path, (svc) => svc.defaultAgent())
      expect(agent).toBe("octo_ai")
    },
  })
})

test("defaultAgent rejects hidden agents set as default_agent", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "plan", // plan is hidden
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(load(tmp.path, (svc) => svc.defaultAgent())).rejects.toThrow('default agent "plan" is hidden')
    },
  })
})

test("defaultAgent respects default_agent config set to custom agent with mode all", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "my_custom",
      agent: {
        my_custom: {
          description: "My custom agent",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agent = await load(tmp.path, (svc) => svc.defaultAgent())
      expect(agent).toBe("my_custom")
    },
  })
})

test("defaultAgent throws when default_agent points to subagent", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "explore",
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(load(tmp.path, (svc) => svc.defaultAgent())).rejects.toThrow('default agent "explore" is a subagent')
    },
  })
})

test("defaultAgent throws when default_agent points to hidden agent", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "compaction",
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(load(tmp.path, (svc) => svc.defaultAgent())).rejects.toThrow('default agent "compaction" is hidden')
    },
  })
})

test("defaultAgent throws when default_agent points to non-existent agent", async () => {
  await using tmp = await tmpdir({
    config: {
      default_agent: "does_not_exist",
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(load(tmp.path, (svc) => svc.defaultAgent())).rejects.toThrow(
        'default agent "does_not_exist" not found',
      )
    },
  })
})

test("defaultAgent returns octo_ai when plan is disabled and default_agent not set", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        plan: { disable: true },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agent = await load(tmp.path, (svc) => svc.defaultAgent())
      // plan is disabled, octo_ai is the default
      expect(agent).toBe("octo_ai")
    },
  })
})

test("defaultAgent throws when all primary agents are disabled", async () => {
  // primary agent 清单**动态取**、不写死:本仓陆续加了 octo_make_plan / octo_pattern_* / proto_* 等
  // 一批 primary agent,原先硬编码那 6 个已盖不全 —— 漏掉的那些仍可见,defaultAgent() 照样返回,
  // 用例就此长期失败(陈旧断言)。改成先列一遍再全禁,新增 agent 时自动跟上。
  await using probe = await tmpdir()
  const primaries = await WithInstance.provide({
    directory: probe.path,
    fn: async () => {
      const agents = await load(probe.path, (svc) => svc.list())
      return agents.filter((a) => a.mode === "primary").map((a) => a.name)
    },
  })
  expect(primaries.length).toBeGreaterThan(0)

  await using tmp = await tmpdir({
    config: { agent: Object.fromEntries(primaries.map((name) => [name, { disable: true }])) },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(load(tmp.path, (svc) => svc.defaultAgent())).rejects.toThrow("no primary visible agent found")
    },
  })
})

test("backward compat: config key 'build' maps to octo_ai", async () => {
  await using tmp = await tmpdir({
    config: {
      agent: {
        build: {
          model: "anthropic/claude-3",
        },
      },
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agent = await load(tmp.path, (svc) => svc.get("octo_ai"))
      expect(agent).toBeDefined()
      expect(String(agent?.model?.providerID)).toBe("anthropic")
    },
  })
})

test("backward compat: get('build') returns octo_ai agent", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const agent = await load(tmp.path, (svc) => svc.get("build"))
      expect(agent).toBeDefined()
      expect(agent?.name).toBe("octo_ai")
    },
  })
})

// ── SPEC-INS-032:子代理分治 ────────────────────────────────────────────────

// §3.3:extract_document 的可见性从 registry 的 agent 名硬编码搬到权限层声明。
// defaults 默认 deny,需要的 agent 显式 allow —— 这条用例就是那个 gate 的新家。
test("SPEC-INS-032: extract_document is opt-in via permission, not registry agent name", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const insight = await load(tmp.path, (svc) => svc.get("octo_insight"))
      const reader = await load(tmp.path, (svc) => svc.get("insight_reader"))
      const general = await load(tmp.path, (svc) => svc.get("general"))
      const make = await load(tmp.path, (svc) => svc.get("octo_make"))
      expect(evalPerm(insight, "extract_document")).toBe("allow")
      expect(evalPerm(reader, "extract_document")).toBe("allow")
      // 默认不给:pattern "*" 的 deny → Permission.disabled 既隐藏也阻断
      expect(evalPerm(general, "extract_document")).toBe("deny")
      expect(evalPerm(make, "extract_document")).toBe("deny")
      expect(Permission.disabled(["extract_document"], general!.permission).has("extract_document")).toBe(true)
      expect(Permission.disabled(["extract_document"], insight!.permission).has("extract_document")).toBe(false)
    },
  })
})

// §4.1:子代理只读 —— 不给 write/edit(EDIT_TOOLS 共键,用 edit 一把关)、bash、task(防套娃)、skill。
test("SPEC-INS-032: insight_reader is a read-only subagent", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const reader = await load(tmp.path, (svc) => svc.get("insight_reader"))
      expect(reader).toBeDefined()
      expect(reader?.mode).toBe("subagent")
      expect(reader?.description).toBeTruthy()
      expect(evalPerm(reader, "read")).toBe("allow")
      expect(evalPerm(reader, "grep")).toBe("allow")
      expect(evalPerm(reader, "glob")).toBe("allow")
      expect(evalPerm(reader, "edit")).toBe("deny")
      expect(evalPerm(reader, "bash")).toBe("deny")
      expect(evalPerm(reader, "task")).toBe("deny")
      expect(evalPerm(reader, "skill")).toBe("deny")
      // 写盘三件套共用 "edit" 权限键,一条 deny 应当把它们全部隐藏
      const off = Permission.disabled(["write", "edit", "apply_patch", "task"], reader!.permission)
      expect(off.has("write")).toBe(true)
      expect(off.has("edit")).toBe(true)
      expect(off.has("apply_patch")).toBe(true)
      expect(off.has("task")).toBe(true)
      // 子代理不绑 MCP(prompt.ts 只给显式声明 mcp 的 agent 发内置 MCP 工具)
      expect(reader?.mcp).toBeUndefined()
    },
  })
})

// §5.2:insight_reader 只出现在 insight 的 task 候选里(describeTask 按 evaluate("task", <名>) 过滤),
// 且这条 pattern 级 deny **不得**把其他 agent 的 task 工具本身关掉 —— 两个函数语义不同,一起钉住。
test("SPEC-INS-032: insight_reader is only a task candidate for octo_insight", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const insight = await load(tmp.path, (svc) => svc.get("octo_insight"))
      const make = await load(tmp.path, (svc) => svc.get("octo_make"))
      const ai = await load(tmp.path, (svc) => svc.get("octo_ai"))

      expect(evalPermPattern(insight, "task", "insight_reader")).toBe("allow")
      expect(evalPermPattern(make, "task", "insight_reader")).toBe("deny")
      // octo_make 路由化后 task 候选已收敛到 octo_design/octo_code(见下方路由用例),
      // general 不再是它的候选 —— 与 insight 同款收敛模式
      expect(evalPermPattern(make, "task", "general")).toBe("deny")

      // v2(2026-08-21 评审补):insight 的候选**真收敛** —— describeTask 列的是「所有未被 deny 的
      // subagent」,此前 insight 只 allow 了 insight_reader、没有 deny 其余,于是 general(bash /
      // write / webfetch 全开)和 explore 照样在候选里。这两条断言就是那次回归的锁。
      expect(evalPermPattern(insight, "task", "general")).toBe("deny")
      expect(evalPermPattern(insight, "task", "explore")).toBe("deny")

      // 关键回归:pattern 级 deny 不等于关掉 task 工具(Permission.disabled 只认**最后一条**匹配
      // 规则的 pattern === "*" 且 deny)。insight 现在同时有 `"*": deny` 和 `insight_reader: allow`,
      // 顺序保证最后一条是 insight_reader → task 工具仍可用。写反了这条会红。
      expect(Permission.disabled(["task"], make!.permission).has("task")).toBe(false)
      expect(Permission.disabled(["task"], insight!.permission).has("task")).toBe(false)
      // octo_ai 自己整体 deny 了 task,仍应被隐藏(不受本次改动影响)
      expect(Permission.disabled(["task"], ai!.permission).has("task")).toBe(true)
    },
  })
})

// ── octo_make 路由化(feat/make-router)──────────────────────────────────────

// 路由的 task 候选收敛:只允许 octo_design / octo_code / plan 三个派发目标,general/explore/
// make_component 挡在候选外;但 task 工具本身保持可用(Permission.disabled 只认最后一条
// 匹配规则,allow 必须排在 "*": "deny" 之后 —— 与 SPEC-INS-032 §5.2 同款语义)。
test("octo_make router: task candidates converge to octo_design/octo_code/plan", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const make = await load(tmp.path, (svc) => svc.get("octo_make"))
      expect(make).toBeDefined()
      expect(make?.mode).toBe("primary")
      expect(evalPermPattern(make, "task", "octo_design")).toBe("allow")
      expect(evalPermPattern(make, "task", "octo_code")).toBe("allow")
      expect(evalPermPattern(make, "task", "plan")).toBe("allow")
      expect(evalPermPattern(make, "task", "general")).toBe("deny")
      expect(evalPermPattern(make, "task", "explore")).toBe("deny")
      expect(evalPermPattern(make, "task", "make_component")).toBe("deny")
      // 路由不产文件:EDIT_TOOLS 共键,edit deny 连坐隐藏 write/apply_patch
      expect(evalPerm(make, "edit")).toBe("deny")
      expect(Permission.disabled(["write", "edit", "apply_patch"], make!.permission).has("write")).toBe(true)
      // task 工具本身仍可用
      expect(Permission.disabled(["task"], make!.permission).has("task")).toBe(false)
      // skill 不能 deny:@skill 的 session.command 模板注入链路依赖(prompt.ts command() 守卫)
      expect(evalPerm(make, "skill")).toBe("allow")
      // pixso MCP 与 skills 声明随设计职责移交 octo_design;octo-d2c 自 0fdfe9606 起
      // 绑定给设计页全链(含路由 agent octo_make,见 builtin-mcp.ts 注释)
      expect(make?.mcp).toEqual(["octo-d2c"])
    },
  })
})

test("octo_design/octo_code subagents carry design/code toolset", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const design = await load(tmp.path, (svc) => svc.get("octo_design"))
      const code = await load(tmp.path, (svc) => svc.get("octo_code"))
      expect(design).toBeDefined()
      expect(code).toBeDefined()
      expect(design?.mode).toBe("subagent")
      expect(code?.mode).toBe("subagent")
      // hidden 只挡用户 agent 列表,不影响 task 候选(describeTask 只按 mode 过滤)
      expect(design?.hidden).toBe(true)
      expect(code?.hidden).toBe(true)
      // 产物落盘可用(write allow / edit ask)
      expect(evalPerm(design, "write")).toBe("allow")
      expect(evalPerm(design, "edit")).toBe("ask")
      expect(evalPerm(code, "write")).toBe("allow")
      expect(evalPerm(code, "edit")).toBe("ask")
      // 防套娃 + 子代理默认不与用户交互(DMG 评审已移交 octo_critic,见 SPEC-DES-013 用例)
      expect(evalPerm(design, "task")).toBe("deny")
      expect(evalPerm(code, "task")).toBe("deny")
      expect(Permission.disabled(["task"], design!.permission).has("task")).toBe(true)
      expect(Permission.disabled(["task"], code!.permission).has("task")).toBe(true)
      // question 唯一例外:skill 在子会话内加载执行,需要用户确认的 skill(fastui 等)
      // 必须能在子会话里问——应答走前端树感知 dock,使用范围由提示词收窄
      expect(evalPerm(design, "question")).toBe("allow")
      expect(evalPerm(code, "question")).toBe("allow")
      // 路由转发 skill 名后由子代理自行加载,skill 必须可用
      expect(evalPerm(design, "skill")).toBe("allow")
      // pixso MCP 绑定随设计职责移交 design;octo-d2c 自 0fdfe9606 起随设计页全链绑定
      expect(design?.mcp).toEqual(["pixso", "octo-d2c"])
      expect(code?.mcp).toEqual(["octo-d2c"])
    },
  })
})

// ── SPEC-DES-012:DMG 深评按批次派子代理 ─────────────────────────────────────

// SPEC-DES-013 起只有 octo_critic 能派 critic_batch;octo_design / octo_code 恢复 deny,
// critic_batch 不进其他 agent 的候选。
test("SPEC-DES-013: critic_batch is only a task candidate for octo_critic", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const critic = await load(tmp.path, (svc) => svc.get("octo_critic"))
      expect(evalPermPattern(critic, "task", "critic_batch")).toBe("allow")
      for (const other of ["general", "explore", "octo_design", "octo_code", "insight_reader", "octo_critic"]) {
        expect(evalPermPattern(critic, "task", other)).toBe("deny")
      }
      // 顺序锁:allow 排在 "*": "deny" 之后,task 工具本身可见
      expect(Permission.disabled(["task"], critic!.permission).has("task")).toBe(false)
      for (const name of ["octo_design", "octo_code", "octo_make", "general", "octo_insight"]) {
        const agent = await load(tmp.path, (svc) => svc.get(name))
        expect(evalPermPattern(agent, "task", "critic_batch")).toBe("deny")
        // octo_critic 只由 make 页直接建会话执行,不能被派发
        expect(evalPermPattern(agent, "task", "octo_critic")).toBe("deny")
        expect(evalPermPattern(agent, "task", "octo_critic_fix")).toBe("deny")
      }
    },
  })
})

// 黑名单写法:skill 命令注入、bash 跑脚本、派深评;文件工具只能写评审目录(.critic/),原页面不可写。
test("SPEC-DES-013: octo_critic runs the skill and writes only under .critic/", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const critic = await load(tmp.path, (svc) => svc.get("octo_critic"))
      expect(critic).toBeDefined()
      // primary:前端对其会话执行 session.command,subagent 会被转成 subtask
      expect(critic?.mode).toBe("primary")
      expect(critic?.hidden).toBe(true)
      for (const p of ["read", "glob", "grep", "bash", "skill"]) {
        expect(evalPerm(critic, p)).toBe("allow")
      }
      // skill 不能被关:prompt.ts command() 注入 skill 模板前检查它
      expect(Permission.disabled(["skill"], critic!.permission).has("skill")).toBe(false)
      for (const p of [
        "question",
        "doom_loop",
        "todowrite",
        "webfetch",
        "websearch",
        "lsp",
        "plan_exit",
        "jimeng_image_generate",
        "internel_image_generate",
        "extract_document",
      ]) {
        expect(evalPerm(critic, p)).toBe("deny")
      }
      // 回归锁:黑名单写法,基础设施工具不能被连带关掉(同 critic_batch)
      expect(Permission.disabled(["search_tools", "execute_tool", "invalid"], critic!.permission).size).toBe(0)
      for (const ok of [
        ".critic/首页-20261217-103000/report.md",
        "outputs/.critic/首页-20261217-103000/quick/tasks.json",
        "private/tmp/ws/.octo/ses_1/outputs/.critic/p-20261217-103000/quick/judgments.json",
        "../../ws/pages/.critic/p-20261217-103000/visual_answers.json",
        "outputs\\.critic\\p-20261217-103000\\tasks.json",
      ]) {
        expect(evalPermPattern(critic, "edit", ok)).toBe("allow")
      }
      for (const bad of [
        "outputs/首页.html",
        "private/tmp/ws/.octo/ses_1/outputs/approval.html",
        "outputs/.history/首页.20261217-103000.agent/self.html",
        "src/app.tsx",
        // 与原页面同目录的快照副本:前端拷贝,评审只读
        "outputs/.critic-20261217-103000-首页.html",
        ".critic-20261217-103000-index.html",
      ]) {
        expect(evalPermPattern(critic, "edit", bad)).toBe("deny")
      }
      expect(evalPerm(critic, "external_directory")).toBe("ask")
    },
  })
})

// SPEC-DES-014:修改代理只能写修改稿;会话创建时带的 permission 再收窄到这一次的修改稿
test("SPEC-DES-014: octo_critic_fix writes only the draft of its own session", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const fix = await load(tmp.path, (svc) => svc.get("octo_critic_fix"))
      expect(fix?.mode).toBe("primary")
      expect(fix?.hidden).toBe(true)
      for (const p of ["read", "glob", "grep"]) expect(evalPerm(fix, p)).toBe("allow")
      for (const p of [
        "bash",
        "task",
        "skill",
        "question",
        "doom_loop",
        "todowrite",
        "webfetch",
        "websearch",
        "lsp",
        "plan_exit",
        "jimeng_image_generate",
        "internel_image_generate",
      ]) {
        expect(evalPerm(fix, p)).toBe("deny")
      }
      expect(Permission.disabled(["edit", "search_tools", "execute_tool", "invalid"], fix!.permission).size).toBe(0)

      const draft = ".critic-fix-20261224-103000-出库(审批).html"
      const pages = ["outputs/出库(审批).html", "outputs/.critic-20261224-103000-出库(审批).html", "src/app.tsx"]
      for (const page of pages) expect(evalPermPattern(fix, "edit", page)).toBe("deny")
      expect(evalPermPattern(fix, "edit", `outputs/${draft}`)).toBe("allow")

      // 与 make/utils/critic-fix.ts 的 fixPermission 同形:会话规则排在代理规则之后
      const ruleset = Permission.merge(fix!.permission, [
        { permission: "edit", pattern: "*", action: "deny" },
        { permission: "edit", pattern: `*/${draft}`, action: "allow" },
        { permission: "edit", pattern: draft, action: "allow" },
      ])
      const action = (pattern: string) => Permission.evaluate("edit", pattern, ruleset).action
      for (const ok of [draft, `outputs/${draft}`, `private/tmp/ws/${draft}`, `D:\\ws\\outputs\\${draft}`]) {
        expect(action(ok)).toBe("allow")
      }
      for (const bad of [...pages, "outputs/.critic-fix-20261224-110000-其他.html"]) expect(action(bad)).toBe("deny")
      expect(Permission.disabled(["edit", "write"], ruleset).size).toBe(0)
    },
  })
})

// 黑名单写法:关掉不该用的工具,写权限只放行唯一结果文件;基础设施工具不能被连带关掉。
test("SPEC-DES-012: critic_batch reads freely and writes only deep/deep-N.json", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const batch = await load(tmp.path, (svc) => svc.get("critic_batch"))
      expect(batch).toBeDefined()
      expect(batch?.mode).toBe("subagent")
      expect(batch?.hidden).toBe(true)
      expect(batch?.description).toContain("批次文件")
      expect(evalPerm(batch, "read")).toBe("allow")
      expect(evalPerm(batch, "glob")).toBe("allow")
      expect(evalPerm(batch, "grep")).toBe("allow")
      // 显式关掉的工具(生图工具同样关掉,与其他 agent 一致)
      for (const p of [
        "bash",
        "task",
        "skill",
        "question",
        "todowrite",
        "webfetch",
        "websearch",
        "lsp",
        "jimeng_image_generate",
        "internel_image_generate",
        "extract_document",
      ]) {
        expect(evalPerm(batch, p)).toBe("deny")
      }
      const off = Permission.disabled(
        ["read", "glob", "grep", "write", "bash", "task", "skill", "question", "webfetch"],
        batch!.permission,
      )
      expect([...off].sort()).toEqual(["bash", "question", "skill", "task", "webfetch"])
      // 回归锁:llm.ts resolveTools 按权限过滤全部工具名。工具渐进式披露(OCTO_TOOL_SEARCH)下业务/MCP
      // 工具只能经 search_tools/execute_tool 调用,基础工具直传;invalid 负责调错工具时兜底纠错 —— 都不能被连带关掉
      // (曾用 "*": "deny" 白名单,会导致内网子代理一个工具都用不了)
      expect(Permission.disabled(["search_tools", "execute_tool", "invalid"], batch!.permission).size).toBe(0)
      // edit 权限的 pattern 是相对 worktree 的路径;worktree 外/非 git 时为长相对路径,Windows 反斜杠由 Wildcard 归一
      for (const ok of [
        "review/quick/deep/deep-1.json",
        "deep/deep-4.json",
        "private/tmp/ws/.octo/ses_1/outputs/quick/deep/deep-2.json",
        "../../ws/pages/p1/quick/deep/deep-3.json",
        "review\\quick\\deep\\deep-1.json",
      ]) {
        expect(evalPermPattern(batch, "edit", ok)).toBe("allow")
      }
      for (const bad of [
        "approval.html",
        "review/quick/findings.json",
        "review/quick/deep-batches/batch-1.md",
        "review/quick/cross-deep.json",
      ]) {
        expect(evalPermPattern(batch, "edit", bad)).toBe("deny")
      }
      // 外部目录沿用 defaults 口径(ask + 白名单)
      expect(evalPerm(batch, "external_directory")).toBe("ask")
    },
  })
})

// 原生 plan agent 接入 octo_make 路由:mode 改 "all" 让 describeTask 候选清单可见(hidden 不变,
// 不进用户 agent 列表);只读规划者只许派只读 explore,question 保持 allow(树感知应答由前端处理)。
// defaults 的 task: { plan: "deny" } 防 plan 泄漏进其他 agent(general)的候选清单。
test("plan agent is task-dispatchable by octo_make and explores read-only", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const plan = await load(tmp.path, (svc) => svc.get("plan"))
      const general = await load(tmp.path, (svc) => svc.get("general"))
      expect(plan).toBeDefined()
      // "all":既是 CLI 主会话身份,又进 describeTask 候选(describeTask 按 mode !== "primary" 过滤)
      expect(plan?.mode).toBe("all")
      // hidden 不变:不进 switch_agent/autocomplete 用户列表,也不能当 defaultAgent(另有用例)
      expect(plan?.hidden).toBe(true)
      // 只读规划:只许派 explore,general(有写能力)挡在外面
      expect(evalPermPattern(plan, "task", "explore")).toBe("allow")
      expect(evalPermPattern(plan, "task", "general")).toBe("deny")
      // task 工具本身可用(pattern 级 deny 不等于整体 deny)
      expect(Permission.disabled(["task"], plan!.permission).has("task")).toBe(false)
      // question allow:子会话提问走前端树感知 dock,路由不代答
      expect(evalPerm(plan, "question")).toBe("allow")
      // edit 仍只读(例外 plans 路径不变)
      expect(evalPerm(plan, "edit")).toBe("deny")
      // defaults 守卫:plan 不出现在 general 的 task 候选清单里(SPEC-INS-032 §5.2 同款 pattern 形态)
      expect(evalPermPattern(general, "task", "plan")).toBe("deny")
      expect(Permission.disabled(["task"], general!.permission).has("task")).toBe(false)
    },
  })
})

// octo_make 与两个子代理放开 question 给 skill 用(fastui 等在已有工程/新建之间让用户选)。
// skill 由子代理在子会话内加载执行(路由提示词「skill 由子代理加载」),子代理不放开的话
// skill 的确认流程直接断——question 被 deny 时工具从模型工具列表整个摘掉,模型面对
// 不存在的工具行为不可控。应答走前端树感知 dock(sessionTreeRequest 连子会话一起扫),
// 断连重播见 question/pending-registry;使用范围由三份提示词收窄为「仅 skill 明确要求时」。
// 全局 defaults 仍是 deny,general 等别的 agent 不跟着变。
test("octo_make allows question for skill-driven confirmation; defaults stay deny", async () => {
  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const make = await load(tmp.path, (svc) => svc.get("octo_make"))
      const general = await load(tmp.path, (svc) => svc.get("general"))
      expect(evalPerm(make, "question")).toBe("allow")
      expect(Permission.disabled(["question"], make!.permission).has("question")).toBe(false)
      expect(evalPerm(general, "question")).toBe("deny")
    },
  })
})
