import type { Plugin } from "@opencode-ai/plugin"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"

// 设计系统按需加载（方式二），平台通用，支持会话内切换
//
// 背景：Make 页选中设计系统后，前端在首条消息前加 @<skill>，变成 /skill 命令，整个 SKILL.md
// 被强制加载——用户发 "Hi" 也会加载；只有首条消息加载，后续轮次靠历史；会话里不能切换。
//
// 本插件改为：每一轮看「当前选中的设计系统」，拼一段约 700 字的说明进系统提示，读多少文件由模型判断。
//
// 规则写在平台（本文件的 render），对所有设计系统都一样；各设计系统只提供数据：
//   ~/.config/octo/skill/<设计系统名>/OCTO_DESIGN_SYSTEM.json 里的 name、summary、knowledge、workflows。
// 新增一个设计系统（ICT、半导体……）只要转化出包、写好登记文件，不用改平台代码，也不用写提示词。
//   · 有登记文件：按通用规则渲染。
//   · 没有（旧的纯 Skill 设计系统）：拼一句兜底，让模型做界面前自己用 skill 工具加载它。
//
// 当前选中的设计系统从哪来：前端每条用户消息都在 text part 的 metadata.designSystem 里带上当时的选择
// （设计系统名，或 "不使用设计系统"）。插件取最近一条带这个字段的用户消息。见配套前端补丁。
//
// 会话内切换：历史里用过别的设计系统时，再拼一段切换说明，避免模型照着历史里的旧页面沿用旧样式。

const LOG = "[octo:design-system]"
const NONE = "不使用设计系统" // 与前端 DESIGN_SYSTEM_NONE 一致

type Msg = { info?: { role?: string; agent?: string }; parts?: Array<{ type?: string; metadata?: Record<string, unknown> }> }

/** 用户消息里记录的设计系统选择：string = 选了某个；null = 选了「不使用」；undefined = 这条没记录 */
function choiceOf(m: Msg): string | null | undefined {
  for (const p of m.parts ?? []) {
    if (p.type !== "text" || !p.metadata || !("designSystem" in p.metadata)) continue
    const v = p.metadata.designSystem
    if (typeof v !== "string" || !v || v === NONE) return null
    return v
  }
  return undefined
}

type Registration = {
  id?: string
  name?: string
  summary?: string
  knowledge?: Record<string, string>
  workflows?: Array<{ id?: string; by?: string; skill?: string; when?: string }>
}

/** 通用规则：所有设计系统共用，只有名称、摘要、文件位置、专项工作流来自各自的登记文件 */
function render(root: string, reg: Registration) {
  const k = { entry: "SKILL.md", guide: "README.md", tokensRef: "tokens/tokens.md", components: "components/index.md", check: "scripts/check.mjs", ...reg.knowledge }
  const name = reg.name ?? path.basename(root)
  const flows = (reg.workflows ?? []).filter((w) => w.by === "source-skill" && w.skill && !w.skill.startsWith("<"))
  const flowLines = flows.length
    ? flows.map((w) => `  - ${w.when}：用 skill 工具加载 \`${w.skill}\`，按它的流程做，并告诉它本设计系统的路径`).join("\n")
    : "  - 本设计系统没有登记专项工作流。遇到设计稿还原、PRD 等任务，告诉用户当前不支持，不要用本包硬做"
  return [
    `<design-system id="${reg.id ?? path.basename(root)}" name="${name}" root="${root}">`,
    `用户在本次对话中选中了「${name}」。${reg.summary ?? ""}`,
    "",
    "先判断用户这句话要做什么，再决定读多少文件。不要因为选中了设计系统就每次都读。",
    "",
    "- 闲聊、问候、与界面无关的请求（例：Hi、1+1 等于几、帮我写周报）：直接回答，不读本包任何文件。",
    `- 询问规范（例：主色是多少、表格斑马纹用哪个 token、什么时候用抽屉）：读 \`${k.guide}\`，需要时再查 \`${k.tokensRef}\` 或 \`${k.components}\` 里对应组件的说明。只回答，不生成页面。`,
    `- 生成或修改界面（例：做一个列表页、设计一个登录页、把按钮换成红色）：先读 \`${k.entry}\`，严格按它的读取顺序和生成步骤做，最后运行 \`${k.check}\` 自检。`,
    "- 上一轮在生成或修改界面时，紧接着的简短修改（换颜色、加一列、改文案）也按“修改界面”处理。",
    "- 专项任务：",
    flowLines,
    "- 拿不准时：按“询问规范”处理，并用一句话问用户是否要生成页面。",
    "",
    "以上路径都相对于 root。",
    "</design-system>",
  ].join("\n")
}

function fallbackPrompt(name: string) {
  return [
    `<design-system name="${name}">`,
    `用户在本次对话中选中了设计系统「${name}」。`,
    `闲聊或与界面无关的请求：直接回答，不加载它。`,
    `生成或修改界面、询问它的规范时：先用 skill 工具加载 \`${name}\`，按它的要求做。`,
    `</design-system>`,
  ].join("\n")
}

function switchNote(current: string | null, earlier: string[]) {
  const was = earlier.map((n) => `「${n}」`).join("、")
  const now = current ? `「${current}」` : "不使用设计系统"
  return [
    `<design-system-switch>`,
    `本会话早先用过设计系统 ${was}，用户现在切换为 ${now}。`,
    current
      ? `接下来生成或修改界面一律按 ${now} 的规则，不要沿用历史消息里旧页面的颜色、类名、Token 和组件写法。`
      : `接下来按默认方式生成，不要再沿用 ${was} 的类名、Token 和组件写法。`,
    `用户要求修改切换前生成的页面时，先问一句：是按新的设计系统重做，还是只做这处小改动。`,
    `</design-system-switch>`,
  ].join("\n")
}

export const OctoDesignSystemPlugin: Plugin = async ({ client }) => {
  // 设计系统名 → 拼入系统提示的文本。包内文件安装后基本不变，按名缓存；
  // 需要热更新时重启 sidecar 或在 /skill/refresh 里清这个缓存。
  const prompts = new Map<string, string>()

  const promptOf = async (name: string) => {
    const hit = prompts.get(name)
    if (hit) return hit
    const root = path.join(Global.Path.octoConfig, "skill", name)
    let text: string
    try {
      const reg = JSON.parse(await fs.readFile(path.join(root, "OCTO_DESIGN_SYSTEM.json"), "utf8")) as Registration
      text = render(root, reg)
    } catch {
      text = fallbackPrompt(name)
    }
    prompts.set(name, text)
    return text
  }

  return {
    "experimental.chat.system.transform": async (input, output) => {
      const sessionID = input.sessionID
      if (!sessionID) return

      let users: Msg[]
      try {
        const res = await client.session.messages({ path: { id: sessionID } })
        users = ((res as { data?: Msg[] }).data ?? []).filter((m) => m.info?.role === "user")
      } catch (err) {
        console.error(`${LOG} 读取会话消息失败，本轮不注入`, { sessionID, err })
        return
      }

      // 只作用于 Make 主会话（octo_make）。规划子会话 octo_make_plan 禁用了 skill、read 需授权，注入反而干扰。
      const agent = users[users.length - 1]?.info?.agent
      if (agent && agent !== "octo_make") return

      // 按时间顺序收集每条用户消息的选择；当前选择 = 最后一条有记录的
      const history = users.map(choiceOf).filter((c): c is string | null => c !== undefined)
      if (history.length === 0) return
      const current = history[history.length - 1]
      const earlier = [...new Set(history.filter((c): c is string => c !== null && c !== current))]

      if (current) output.system.push(await promptOf(current))
      if (earlier.length > 0) output.system.push(switchNote(current, earlier))
    },
  }
}
