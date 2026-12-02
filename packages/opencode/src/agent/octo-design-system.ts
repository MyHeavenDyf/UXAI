import type { Plugin } from "@opencode-ai/plugin"
import fs from "node:fs/promises"
import path from "node:path"
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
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

type Msg = { info?: { role?: string; agent?: string }; parts?: Array<{ type?: string; text?: string; metadata?: Record<string, unknown> }> }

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
  /** 意图规则（工具包发布时生成，和 SKILL.md「第一步」同一来源）；旧的包没有，用下面的内置规则 */
  routing?: { text?: string }
}

/**
 * 平台只给出「选中了谁、包在哪」；意图规则优先用登记文件里的 routing.text（工具包生成，和 SKILL.md 一致），
 * 这样改规则只需改工具包、重新发布设计系统，不用改这里、也不用等 Octo 发版。旧的包没有 routing.text 时用内置规则。
 */
function render(root: string, reg: Registration) {
  const k = { entry: "SKILL.md", guide: "README.md", tokensRef: "tokens/tokens.md", components: "components/index.md", check: "scripts/check.mjs", ...reg.knowledge }
  const name = reg.name ?? path.basename(root)
  const flows = (reg.workflows ?? []).filter((w) => w.by === "source-skill" && w.skill && !w.skill.startsWith("<"))
  const flowLines = flows.length
    ? flows.map((w) => `  - ${w.when}：用 skill 工具加载 \`${w.skill}\`，按它的流程做，并告诉它本设计系统的路径`).join("\n")
    : "  - 本设计系统没有登记专项工作流。遇到设计稿还原、PRD 等任务，告诉用户当前不支持，不要用本包硬做"
  const head = [
    `<design-system id="${reg.id ?? path.basename(root)}" name="${name}" root="${root}">`,
    `用户在本次对话中选中了「${name}」。${reg.summary ?? ""}`,
    "",
    "先判断用户这句话要做什么，再决定读多少文件。不要因为选中了设计系统就每次都读。",
    "",
  ]
  if (typeof reg.routing?.text === "string" && reg.routing.text.trim())
    return [...head, reg.routing.text.trim(), "", "以上路径都相对于 root。", "</design-system>"].join("\n")
  return [
    ...head,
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

// ---- 会话绑定版本（第三期最小验证 step3）----
// 设计系统有版本目录时：skill/.ds-releases/<设计系统名>/{pointer.json, <releaseId>/（Agent 包）}
//   pointer.json = { current, notes?: { <releaseId>: 发布说明 } }
// 会话第一次用到某个设计系统时绑定当时的 current，之后一直用这个版本（策略 A），
// 管理员发布新版本只影响新会话；旧会话收到提示，用户说“升级设计系统”后改绑到最新版本。
// 绑定记录：skill/.ds-releases/bindings.json = { <sessionID>: { <设计系统名>: <releaseId> } }
// 没有版本目录的设计系统保持原行为：读 skill/<设计系统名>/。
const RELEASES = ".ds-releases"
const UPGRADE = "升级设计系统"

const readJson = async <T,>(file: string) =>
  fs.readFile(file, "utf8").then((s) => JSON.parse(s) as T, () => undefined)

// 同一轮对话里插件会被并发调用多次（正文、标题等），绑定记录的读改写必须排队，临时文件名必须唯一。
let seq = 0
async function writeJsonAtomic(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.${++seq}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + "\n")
  await fs.rename(tmp, file)
}

let bindingQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(work: () => Promise<T>) {
  const run = bindingQueue.then(work, work)
  bindingQueue = run.catch(() => undefined)
  return run
}

type Pointer = { current: string; notes?: Record<string, string> }
type Bindings = Record<string, Record<string, string>>

/** 解析本会话应使用的设计系统目录；upgrade=true 时改绑到最新版本。记录绑定失败只记日志，不影响本轮生成。 */
export function resolveRelease(skillDir: string, name: string, sessionID: string, upgrade = false) {
  return serialized(async () => {
    const base = path.join(skillDir, RELEASES, name)
    const pointer = await readJson<Pointer>(path.join(base, "pointer.json"))
    if (!pointer) return { root: path.join(skillDir, name) }
    const bindPath = path.join(skillDir, RELEASES, "bindings.json")
    const bindings = (await readJson<Bindings>(bindPath)) ?? {}
    const bound = bindings[sessionID]?.[name]
    const usable = bound && (await fs.stat(path.join(base, bound)).then(() => true, () => false))
    const release = usable && !upgrade ? bound : pointer.current
    if (release !== bound) {
      bindings[sessionID] = { ...bindings[sessionID], [name]: release }
      await writeJsonAtomic(bindPath, bindings).catch((err) =>
        console.error(`${LOG} 记录会话版本绑定失败，本轮按 ${release} 继续`, { sessionID, name, err }),
      )
    }
    return { root: path.join(base, release), release, latest: pointer.current, latestNote: pointer.notes?.[pointer.current] }
  })
}

// ---- 设计系统仓库 ds-store（W7）----
// 设计系统在仓库里登记过（registry.json 里 skillName 等于选中的名称）时：每个会话都用当前发布的最新版本，包括进行中的旧会话
// （2026-11-26 决定：设计系统一刷新，旧会话里接着生成的页面就按最新的 Token、组件和样式来）。
// 仓库仍记录每个会话上次用的版本（ds-store/bindings.json），用来发现「本会话刚切到新版本」，
// 那一轮额外提醒模型先重新复制样式文件；平时靠 SKILL.md 第 2 步比对样式文件第一行的版本号自动刷新。
// 工具包由桌面端安装在 <octo 配置目录>/ds-kit/，加载失败或设计系统不在仓库里时，回到上面的旧逻辑。
type KitStore = {
  registry: () => { systems: Record<string, { skillName: string; status: string }> }
  pointer: (id: string) => { current: string } | undefined
  release: (id: string, rid: string) => { version: string; note: string }
  resolve: (session: string, system: string) => Promise<{ releaseId: string; root: string; latest: string; latestNote: string }>
  upgrade: (session: string, system: string) => Promise<unknown>
}
export type DsKit = { Store: new (root: string, role: "octo", by?: string) => KitStore }

let kitLoad: Promise<DsKit | undefined> | undefined
export function loadDsKit(configDir: string) {
  kitLoad ??= (async () => {
    const lib = path.join(configDir, "ds-kit", "ds-kit-lib.mjs")
    if (!existsSync(lib)) return undefined
    return (await import(pathToFileURL(lib).href)) as DsKit
  })().catch((err) => {
    console.error(`${LOG} 加载设计系统工具包失败，按旧方式解析版本`, err)
    kitLoad = undefined
    return undefined
  })
  return kitLoad
}

/**
 * 从仓库解析本会话的版本：总是最新版本。switchedFrom = 本会话上次用的版本（刚切换时才有）。
 * 设计系统不在仓库里时返回 undefined。
 */
export async function resolveFromStore(kit: DsKit, configDir: string, name: string, sessionID: string) {
  const root = path.join(configDir, "ds-store")
  if (!existsSync(path.join(root, "registry.json"))) return undefined
  const store = new kit.Store(root, "octo", "octo-plugin")
  const id = Object.entries(store.registry().systems).find(([, e]) => e.skillName === name && e.status !== "disabled")?.[0]
  if (!id || !store.pointer(id)) return undefined
  const label = (rid: string) => store.release(id, rid).version
  // 上次用的版本：仓库里的绑定；进入仓库之前的会话看旧的 .ds-releases 绑定
  const storeBindings = await readJson<{ sessions?: Record<string, Record<string, { releaseId: string }>> }>(path.join(root, "bindings.json"))
  const before = storeBindings?.sessions?.[sessionID]?.[id]?.releaseId
  const legacy = before ? undefined : (await readJson<Bindings>(path.join(configDir, "skill", RELEASES, "bindings.json")))?.[sessionID]?.[name]
  let r = await store.resolve(sessionID, id)
  if (r.releaseId !== r.latest) {
    await store.upgrade(sessionID, id)
    r = await store.resolve(sessionID, id)
  }
  const switchedFrom = before && before !== r.releaseId ? label(before) : legacy ? `${legacy}（旧版）` : undefined
  return { id, root: r.root, release: label(r.releaseId), latestNote: r.latestNote, switchedFrom }
}

/** 仓库里的设计系统有 MCP 工具时的说明（工具不可用时模型照旧读 root 下的文件）。 */
function toolsNote(id: string) {
  return [
    `<design-system-tools>`,
    `如果可以调用 ds_ 开头的设计系统工具，优先用它们代替读文件（system 参数填 ${id}）：`,
    `ds_get_guide 设计手册（可只取一节）；ds_search_tokens 查 Token；ds_list_components / ds_get_component 挑组件、取指定组合的片段；ds_list_patterns / ds_get_pattern 取页面骨架；ds_install_assets 把样式复制到产物目录；ds_check_page 自检页面。`,
    `工具和 root 下的文件内容一致，都是当前发布版本。`,
    `</design-system-tools>`,
  ].join("\n")
}

/** 管理会话的用户消息里记录的设计系统 id（metadata.dsAdmin） */
function dsAdminOf(m: Msg): string | undefined {
  for (const p of m.parts ?? []) {
    const v = p.type === "text" ? p.metadata?.dsAdmin : undefined
    if (typeof v === "string" && /^[a-z][a-z0-9-]*$/.test(v)) return v
  }
  return undefined
}

/** 管理会话的说明：设计系统、当前版本、草稿修订号、待确认数量；工具参数 system 填这个 id。 */
export async function adminPrompt(configDir: string, id: string) {
  const root = path.join(configDir, "ds-store")
  const reg = await readJson<{ systems?: Record<string, { name: string }> }>(path.join(root, "registry.json"))
  const name = reg?.systems?.[id]?.name ?? id
  const pointer = await readJson<{ current?: string }>(path.join(root, id, "pointer.json"))
  const release = pointer?.current ? await readJson<{ version?: string }>(path.join(root, id, "releases", pointer.current, "release.json")) : undefined
  const draft = await readJson<{ revision?: number; pending?: unknown[] }>(path.join(root, id, "draft.json"))
  return [
    `<design-system-admin id="${id}" name="${name}">`,
    `本会话管理「${name}」（id：${id}）。调用 ds_ 工具时 system 参数填 ${id}。`,
    `本轮可以调用设计系统管理工具（名字带前缀，如 octo-design-system-admin_ds_get_source、octo-design-system-admin_ds_validate、octo-design-system-admin_ds_propose）。之前的回复里如果说过工具不可用，那是旧情况，现在直接调用。`,
    `当前发布版本：${release?.version ? `V${release.version}` : "尚未发布"}；草稿修订号 ${draft?.revision ?? 0}；待确认 ${draft?.pending?.length ?? 0} 项。`,
    `右侧是这个设计系统的网站（草稿预览）。你提交的修改会出现在网站头部的「待确认」里，管理员接受后网站自动刷新。`,
    `</design-system-admin>`,
  ].join("\n")
}

/** 本会话刚切到新版本的那一轮：提醒先刷新样式文件，之后按新版本生成。 */
function switchedNote(name: string, from: string, to: string, note?: string) {
  return [
    `<design-system-update>`,
    `「${name}」已发布新版本 ${to}${note ? `（${note}）` : ""}，本会话从 ${from} 切换到 ${to}。`,
    `接下来生成或修改页面前，先按 SKILL.md 第 2 步重新复制 tokens.css 和组件样式到产物目录（覆盖旧文件），再按 ${to} 的 Token、组件和样式生成；不要沿用历史消息里旧版本的写法。本会话已有的页面引用同一份样式文件，会一起更新。`,
    `用户问起时，告诉他设计系统已更新到 ${to}。`,
    `</design-system-update>`,
  ].join("\n")
}

function updateNote(name: string, release: string, latest: string, note?: string) {
  return [
    `<design-system-update>`,
    `本会话使用「${name}」的 ${release} 版本。管理员已发布新版本 ${latest}${note ? `：${note}` : ""}。`,
    `继续按 ${release} 生成，不要自行切换。用户问到或想用新版本时，告诉他发送“${UPGRADE}”即可在本会话改用 ${latest}。`,
    `</design-system-update>`,
  ].join("\n")
}

export const OctoDesignSystemPlugin: Plugin = async ({ client }) => {
  // 设计系统目录 → 拼入系统提示的文本。按目录缓存：版本目录发布后不可变，换版本就是换目录，不需要清缓存。
  const prompts = new Map<string, string>()

  const promptOf = async (name: string, root: string, release?: string) => {
    const hit = prompts.get(root)
    if (hit) return hit
    const reg = await readJson<Registration>(path.join(root, "OCTO_DESIGN_SYSTEM.json"))
    const text = reg ? render(root, release ? { ...reg, summary: `（版本 ${release}）${reg.summary ?? ""}` } : reg) : fallbackPrompt(name)
    prompts.set(root, text)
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

      const agent = users[users.length - 1]?.info?.agent
      // 设计系统管理会话（octo_ds_admin）：注入管理的是哪个设计系统和它的现状，不注入生成用的说明
      if (agent === "octo_ds_admin") {
        const id = [...users].reverse().map(dsAdminOf).find(Boolean)
        if (id) output.system.push(await adminPrompt(Global.Path.octoConfig, id))
        return
      }
      // 只作用于 Make 主会话（octo_make）。规划子会话 octo_make_plan 禁用了 skill、read 需授权，注入反而干扰。
      if (agent && agent !== "octo_make") return

      // 按时间顺序收集每条用户消息的选择；当前选择 = 最后一条有记录的
      const history = users.map(choiceOf).filter((c): c is string | null => c !== undefined)
      if (history.length === 0) return
      const current = history[history.length - 1]
      const earlier = [...new Set(history.filter((c): c is string => c !== null && c !== current))]

      if (current) {
        const last = users[users.length - 1]
        const upgrade = (last?.parts ?? []).some((p) => p.type === "text" && p.text?.includes(UPGRADE))
        const skillDir = path.join(Global.Path.octoConfig, "skill")
        const kit = await loadDsKit(Global.Path.octoConfig)
        const fromStore = kit
          ? await resolveFromStore(kit, Global.Path.octoConfig, current, sessionID).catch((err) => {
              console.error(`${LOG} 从设计系统仓库解析版本失败，按旧方式处理`, { sessionID, current, err })
              return undefined
            })
          : undefined
        const r: { root: string; release?: string; latest?: string; latestNote?: string } =
          fromStore ??
          (await resolveRelease(skillDir, current, sessionID, upgrade).catch((err) => {
            console.error(`${LOG} 解析设计系统版本失败，本轮按未分版本处理`, { sessionID, current, err })
            return { root: path.join(skillDir, current) }
          }))
        output.system.push(await promptOf(current, r.root, r.release))
        if (fromStore) output.system.push(toolsNote(fromStore.id))
        if (fromStore?.switchedFrom) output.system.push(switchedNote(current, fromStore.switchedFrom, fromStore.release, fromStore.latestNote))
        if (r.release && r.latest && r.release !== r.latest) output.system.push(updateNote(current, r.release, r.latest, r.latestNote))
      }
      if (earlier.length > 0) output.system.push(switchNote(current, earlier))
    },
  }
}
