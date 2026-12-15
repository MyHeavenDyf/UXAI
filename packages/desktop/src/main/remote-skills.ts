// 通用能力：按配置的列表接口同步远程 Skill（下载 zip、装进本机 skill 目录、登记到 skill_config.json）。
// 不含业务逻辑：设计系统平台只是其中一个来源（列表里每项带 Skill 名和 zip 下载地址，见 ds-server /api/list）。
//
// 配置：<配置目录>/remote-skills.json，或环境变量 OCTO_REMOTE_SKILLS（同样的 JSON，优先）：
//   { "sources": [ {
//       "id": "design-system",                       来源名（记在本机，用来认出哪些 Skill 是它装的）
//       "listUrl": "https://ds.intra/api/list",      列表接口（GET；查询串带当前登录用户的 account、name，统一登录门户方案）
//       "items": "systems",                          列表在返回 JSON 的哪个字段（缺省就是返回值本身）
//       "name": "skillName", "zip": "skillZipUrl",   每项里 Skill 名、zip 地址（可相对 listUrl）的字段名
//       "title": "name", "description": "description",  展示名、说明的字段名（可选）
//       "agent": "octo_make",                        登记给哪个 Agent 用（skill_config.json 的 agent.<名>）
//       "registerAs": "designSystemSkills"           另外登记到 skill_config.json 的哪个下拉（可选，如 Make 的设计系统下拉）
//   } ] }
// 行为：启动时、登录身份变化时、每 10 分钟同步一次。zip 地址变了才重新下载（地址里带版本号）；
// 列表里没有了的（停用、删除）从登记里去掉，目录移到 <配置目录>/remote-skills/removed/。zip 解开后是 <Skill 名>/SKILL.md…（也接受直接是 SKILL.md…）。
import log from "electron-log/main.js"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, normalize, sep } from "node:path"
import { currentUserFields, onAuthTokenChange } from "./auth-login"
import { octoConfigDir } from "./storage"
import { unzip } from "./unzip"

export type RemoteSkillSource = {
  id: string
  listUrl: string
  items?: string
  name?: string
  zip?: string
  title?: string
  description?: string
  agent?: string
  registerAs?: string
}
type State = { sources: Record<string, Record<string, { zipUrl: string; installedAt: string }>> }
type SkillConfig = {
  skill?: Record<string, Record<string, unknown>>
  agent?: Record<string, string[]>
  [key: string]: unknown
}

// Skill 名就是本机目录名：字母（含中文等）、数字开头，后面可以有 _ -；不能有路径分隔符、点和空格
const SKILL_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,127}$/u

export function remoteSkillSources(configDir = octoConfigDir()): RemoteSkillSource[] {
  try {
    const raw = process.env.OCTO_REMOTE_SKILLS ?? (existsSync(join(configDir, "remote-skills.json")) ? readFileSync(join(configDir, "remote-skills.json"), "utf8") : "")
    if (!raw.trim()) return []
    const sources = (JSON.parse(raw) as { sources?: RemoteSkillSource[] }).sources ?? []
    return sources.filter((s) => s && typeof s.id === "string" && /^https?:\/\//.test(s.listUrl ?? ""))
  } catch (err) {
    log.warn("remote skills: bad config", err)
    return []
  }
}

const pick = (obj: unknown, field: string | undefined) => {
  if (!field) return obj
  return field.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj)
}

/** 解出 zip 到 dest（只写 dest 里面；去掉一层与 Skill 同名的顶层目录） */
function extractSkill(zip: Buffer, name: string, dest: string) {
  const entries = unzip(zip)
  const top = `${name}/`
  const strip = entries.length > 0 && entries.every((e) => e.name.startsWith(top))
  for (const e of entries) {
    const rel = normalize(strip ? e.name.slice(top.length) : e.name)
    if (!rel || rel.startsWith("..") || rel.startsWith(sep) || /^[a-z]:/i.test(rel)) throw new Error(`zip 里有不安全的路径：${e.name}`)
    const file = join(dest, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, e.data)
  }
  if (!existsSync(join(dest, "SKILL.md"))) throw new Error("zip 里没有 SKILL.md")
}

export type UserFields = { account: string; name?: string }
/** 地址后面拼上用户字段 account / name；没有身份时原样返回（匿名：列表照常能拉，只是不含管理员专用的 Skill） */
export function withUserFields(url: string, user: UserFields | null | undefined) {
  if (!user?.account) return url
  const u = new URL(url)
  u.searchParams.set("account", user.account)
  if (user.name) u.searchParams.set("name", user.name)
  return u.toString()
}

async function fetchOk(url: string, user: UserFields | null | undefined) {
  const res = await fetch(withUserFields(url, user), { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`)
  return res
}

export async function syncRemoteSkills(options: { configDir?: string; user?: UserFields | null; fetchImpl?: typeof fetchOk } = {}) {
  const configDir = options.configDir ?? octoConfigDir()
  const sources = remoteSkillSources(configDir)
  if (!sources.length) return { changed: false }
  const user = options.user !== undefined ? options.user : await currentUserFields()
  if (user === null) return { changed: false } // 开启了登录但还没登录：等登录后再同步
  const get = options.fetchImpl ?? fetchOk
  const skillDir = join(configDir, "skill")
  const stateFile = join(configDir, "remote-skills", "state.json")
  const cfgFile = join(configDir, "skill_config.json")
  const state: State = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { sources: {} }
  const cfg: SkillConfig = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, "utf8")) : {}
  let changed = false

  for (const src of sources) {
    let items: Record<string, unknown>[]
    try {
      const body = await (await get(src.listUrl, user)).json()
      const list = pick(body, src.items)
      if (!Array.isArray(list)) throw new Error("列表格式不对")
      items = list.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    } catch (err) {
      // 拉不到列表时什么也不动（离线时已装好的照常可用）
      log.warn("remote skills: list failed", src.id, (err as Error).message)
      continue
    }
    const had = state.sources[src.id] ?? {}
    const now: State["sources"][string] = {}
    const agent = src.agent ?? "octo_make"
    cfg.skill ??= {}
    cfg.agent ??= {}
    const agentList = (cfg.agent[agent] ??= [])
    const dropdown = src.registerAs ? ((cfg[src.registerAs] ??= {}) as { selectedSkillName?: string; skillList?: Array<{ label: string }> }) : undefined
    if (dropdown) dropdown.skillList ??= []

    for (const item of items) {
      const name = String(pick(item, src.name ?? "skillName") ?? "")
      const zipRel = pick(item, src.zip ?? "skillZipUrl")
      if (!SKILL_NAME.test(name) || typeof zipRel !== "string" || !zipRel) continue
      const zipUrl = new URL(zipRel, src.listUrl).toString()
      const dest = join(skillDir, name)
      if (had[name]?.zipUrl !== zipUrl || !existsSync(join(dest, "SKILL.md"))) {
        const tmp = join(configDir, "remote-skills", "tmp", `${name}-${Date.now()}`)
        try {
          const zip = Buffer.from(await (await get(zipUrl, user)).arrayBuffer())
          extractSkill(zip, name, tmp)
          const old = join(configDir, "remote-skills", "tmp", `${name}-old-${Date.now()}`)
          if (existsSync(dest)) renameSync(dest, old)
          mkdirSync(skillDir, { recursive: true })
          renameSync(tmp, dest)
          rmSync(old, { recursive: true, force: true })
          log.log("remote skills: installed", src.id, name, zipUrl)
          changed = true
        } catch (err) {
          rmSync(tmp, { recursive: true, force: true })
          log.warn("remote skills: install failed", src.id, name, (err as Error).message)
          if (!had[name]) continue
          now[name] = had[name] // 装新版失败：留着旧版
          continue
        }
      }
      now[name] = had[name]?.zipUrl === zipUrl ? had[name] : { zipUrl, installedAt: new Date().toISOString() }
      const title = src.title ? pick(item, src.title) : undefined
      const description = src.description ? pick(item, src.description) : undefined
      const entry = { ...(cfg.skill[name] ?? { import: true, type: agent }), ...(typeof title === "string" ? { name: title } : {}), ...(typeof description === "string" ? { description } : {}) }
      if (JSON.stringify(entry) !== JSON.stringify(cfg.skill[name])) { cfg.skill[name] = entry; changed = true }
      if (!agentList.includes(name)) { agentList.push(name); changed = true }
      if (dropdown && !dropdown.skillList!.some((s) => s.label === name)) { dropdown.skillList!.push({ label: name }); changed = true }
    }

    // 这个来源以前装过、现在列表里没有了：卸下
    for (const name of Object.keys(had).filter((n) => !now[n])) {
      const dir = join(skillDir, name)
      if (existsSync(dir)) {
        const removed = join(configDir, "remote-skills", "removed")
        mkdirSync(removed, { recursive: true })
        renameSync(dir, join(removed, `${name}-${Date.now()}`))
      }
      delete cfg.skill[name]
      cfg.agent[agent] = agentList.filter((n) => n !== name)
      if (dropdown) {
        dropdown.skillList = dropdown.skillList!.filter((s) => s.label !== name)
        if (dropdown.selectedSkillName === name) delete dropdown.selectedSkillName
      }
      log.log("remote skills: removed", src.id, name)
      changed = true
    }
    state.sources[src.id] = now
  }

  mkdirSync(dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, JSON.stringify(state, null, 2))
  if (changed) writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), "utf-8")
  return { changed }
}

let timer: ReturnType<typeof setInterval> | undefined
let running: Promise<unknown> | undefined
/** 启动后台同步：马上一次、登录身份变化时一次、之后每 10 分钟一次。onChanged 用来通知页面重新读 skill_config.json。 */
export function startRemoteSkillSync(onChanged?: () => void) {
  if (!remoteSkillSources().length) return
  const run = () => {
    if (running) return
    running = syncRemoteSkills()
      .then((r) => { if (r.changed) onChanged?.() })
      .catch((err) => log.warn("remote skills: sync failed", err))
      .finally(() => { running = undefined })
  }
  run()
  onAuthTokenChange(() => run())
  timer ??= setInterval(run, 10 * 60_000)
}
