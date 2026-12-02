// octo-design-system 插件：每轮按「当前选中的设计系统」拼说明进系统提示。
// 钉住：未选不注入、通用规则 + 登记文件渲染、旧纯 Skill 兜底、会话内切换说明、只作用于 octo_make。
import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { OctoDesignSystemPlugin } from "../../src/agent/octo-design-system"

const skillRoot = path.join(Global.Path.octoConfig, "skill")
const created: string[] = []

function pack(name: string, reg: unknown) {
  const dir = path.join(skillRoot, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "OCTO_DESIGN_SYSTEM.json"), JSON.stringify(reg))
  created.push(dir)
}

afterAll(() => created.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

const user = (designSystem: string | undefined, agent = "octo_make") => ({
  info: { role: "user", agent },
  parts: [{ type: "text", metadata: designSystem === undefined ? {} : { designSystem } }],
})

async function run(messages: unknown[]) {
  const hooks = await (OctoDesignSystemPlugin as any)({ client: { session: { messages: async () => ({ data: messages }) } } })
  const output = { system: ["BASE"] }
  await hooks["experimental.chat.system.transform"]({ sessionID: "ses_test", model: {} }, output)
  return output.system.slice(1)
}

pack("ds-test-gts", {
  id: "gts",
  name: "GTS 设计系统",
  summary: "中性色为主体。",
  workflows: [{ by: "source-skill", skill: "<源 Skill 名称>", when: "示例" }],
})
pack("ds-test-semi", {
  name: "半导体设计系统",
  workflows: [{ by: "source-skill", skill: "semiconductor-component-skill", when: "带 pixso.cn 链接要求还原组件" }],
})

pack("ds-test-routed", {
  id: "ict",
  name: "ICT 设计系统",
  summary: "企业后台。",
  routing: { text: "- **闲聊、问候、与界面无关**（Hi）：直接回答，不读本包任何文件。\n- **评审已有页面**（这个页面符不符合规范）：对页面运行 `scripts/check.mjs`，列出问题，不重新生成。" },
})

describe("OctoDesignSystemPlugin", () => {
  test("没选设计系统或消息里没有记录时不注入", async () => {
    expect(await run([user("不使用设计系统")])).toEqual([])
    expect(await run([user(undefined)])).toEqual([])
  })

  test("按通用规则 + 登记文件渲染，示意用的源 Skill 占位不当真", async () => {
    const [text] = await run([user("ds-test-gts")])
    expect(text).toContain("用户在本次对话中选中了「GTS 设计系统」。中性色为主体。")
    expect(text).toContain(`root="${path.join(skillRoot, "ds-test-gts")}"`)
    expect(text).toContain("先读 `SKILL.md`")
    expect(text).toContain("本设计系统没有登记专项工作流")
  })

  // 意图规则唯一来源：登记文件带 routing.text（工具包生成，和 SKILL.md「第一步」一致）时直接用它，不再用内置规则
  test("登记文件带 routing.text 时用它代替内置规则", async () => {
    const [text] = await run([user("ds-test-routed")])
    expect(text).toContain("用户在本次对话中选中了「ICT 设计系统」。企业后台。")
    expect(text).toContain("- **评审已有页面**（这个页面符不符合规范）：对页面运行 `scripts/check.mjs`")
    expect(text).not.toContain("本设计系统没有登记专项工作流")
    expect(text).toContain("以上路径都相对于 root。")
  })

  test("登记了源 Skill 时写进专项任务", async () => {
    const [text] = await run([user("ds-test-semi")])
    expect(text).toContain("带 pixso.cn 链接要求还原组件：用 skill 工具加载 `semiconductor-component-skill`")
  })

  test("没有登记文件的旧设计系统走兜底：让模型自己加载 Skill", async () => {
    const [text] = await run([user("ICT3.1-not-installed")])
    expect(text).toContain("先用 skill 工具加载 `ICT3.1-not-installed`")
  })

  test("会话内切换：取最近一次选择，并附切换说明", async () => {
    const out = await run([user("ds-test-gts"), user("ds-test-gts"), user("ds-test-semi")])
    expect(out).toHaveLength(2)
    expect(out[0]).toContain("「半导体设计系统」")
    expect(out[1]).toContain("早先用过设计系统 「ds-test-gts」，用户现在切换为 「ds-test-semi」")
  })

  test("切换为不使用设计系统时只给切换说明", async () => {
    const out = await run([user("ds-test-gts"), user("不使用设计系统")])
    expect(out).toHaveLength(1)
    expect(out[0]).toContain("接下来按默认方式生成")
  })

  test("非 octo_make 会话（如设计规划子会话）不注入", async () => {
    expect(await run([user("ds-test-gts", "octo_make_plan")])).toEqual([])
  })
})
