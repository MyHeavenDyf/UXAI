// 内网迁移：桌面端「连后台」模式。
//
// 设计系统的数据只在后台服务（ds-server）上；桌面端做两件事：
// 1. 镜像：把后台「已发布」的版本（Agent 包、详情页数据、release.json）同步到本机 <config>/ds-store，
//    Make 的钩子插件、设计系统 MCP 的读工具、技能下拉都照旧读这个本机目录，不用改。
//    本机镜像只读，从不在本机编辑或发布。会话绑定（bindings.json）是每个人自己的，留在本机。
// 2. 转发：设计系统页 / 网站 / 管理 Agent 的工具请求，由本机服务带上「当前登录用户的凭证」转发给后台，
//    后台按工号判断能不能管理。
//
// 开关：<config>/ds-remote.json 存在且有 url 时启用：
//   { "url": "https://ds.example.intra", "token": "…(可选，仅联调用)" }
// 也可用环境变量 OCTO_DS_REMOTE_URL / OCTO_DS_REMOTE_TOKEN（联调用）。
// 凭证：默认用 Octo 自己的登录令牌（auth-login.ts 的 uiplusToken，design-system-manager.ts 启动时接上）；
// ds-remote.json 里的 token 只在 Octo 没有登录（未开启登录的版本）时兜底，仅限联调。
// 网络：桌面端运行时用 Electron 的 net.fetch（Chromium 网络栈：认操作系统里装的内网 CA 证书、走系统代理），
// 由 design-system-manager.ts 调 setDsFetch(net.fetch) 接上；单元测试里没有 Electron，用 Node 自带的 fetch。
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"

export type RemoteConfig = { url: string; token?: string }
type Logger = { log: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void }

let provider: (() => Promise<string | null | undefined> | string | null | undefined) | undefined
/**
 * 登录模块接入点：返回当前用户访问后台用的凭证（发到后台的 Authorization: Bearer <凭证>）。
 * 返回 null 表示「开启了登录但还没登录」：不用 ds-remote.json 里的联调令牌兜底，直接报未登录；
 * 返回 undefined 表示「这个版本没有登录」：用联调令牌兜底。
 */
export function setDsCredentialProvider(fn: typeof provider) {
  provider = fn
}
let defaultProvider: typeof provider
/** 默认凭证来源（桌面端启动时接上 Octo 自己的登录令牌）。内网调过 setDsCredentialProvider 的，以那个为准。 */
export function setDsDefaultCredentialProvider(fn: typeof provider) {
  defaultProvider = fn
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>
let fetcher: Fetch = (input, init) => fetch(input, init)
/** 换成 Electron 的 net.fetch：内网 HTTPS 用内部 CA 签发的证书、要走代理时，Node 自带的 fetch 连不上。 */
export function setDsFetch(fn: Fetch) {
  fetcher = fn
}

export function remoteConfig(configDir: string): RemoteConfig | undefined {
  const env = process.env.OCTO_DS_REMOTE_URL
  if (env) return { url: env.replace(/\/+$/, ""), token: process.env.OCTO_DS_REMOTE_TOKEN }
  const file = join(configDir, "ds-remote.json")
  if (!existsSync(file)) return undefined
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as RemoteConfig
    return c.url ? { url: String(c.url).replace(/\/+$/, ""), token: c.token } : undefined
  } catch {
    return undefined
  }
}

export class RemoteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function credential(cfg: RemoteConfig) {
  const p = await (provider ?? defaultProvider)?.()
  const c = p === null ? undefined : (p ?? cfg.token)
  if (!c) throw new RemoteError("还没有登录，无法连接设计系统服务", 401)
  return c
}

/** 带当前用户凭证访问后台；返回原始 Response（调用方决定怎么用）。 */
export async function remoteFetch(cfg: RemoteConfig, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set("authorization", `Bearer ${await credential(cfg)}`)
  return fetcher(cfg.url + path, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(60_000) }).catch((e: Error) => {
    throw new RemoteError(`连不上设计系统服务：${e.message}`, 502)
  })
}

export async function remoteJson<T>(cfg: RemoteConfig, path: string, init: RequestInit = {}) {
  const r = await remoteFetch(cfg, path, init)
  const text = await r.text()
  const data = (() => {
    try {
      return JSON.parse(text)
    } catch {
      return { error: text.slice(0, 200) }
    }
  })()
  if (!r.ok) throw new RemoteError(data?.error ?? `设计系统服务返回 ${r.status}`, r.status)
  return data as T
}

// ---------------------------------------------------------------- 镜像
type MirrorSystem = { id: string; name: string; skillName: string; status: "published" | "disabled"; current: string; version: string; note: string; author?: string; description?: string }
type Manifest = { files: Array<{ path: string; size: number; sha256: string }> }

const MARK = ".mirror-complete"
const validId = (s: string) => /^[a-z][a-z0-9-]*$/.test(s)
const validRid = (s: string) => /^r\d+$/.test(s)

/** 把一个版本下载到本机（先下到临时目录、逐个校验 sha256，再整体换上）。已经完整的版本跳过。 */
async function pullRelease(cfg: RemoteConfig, root: string, id: string, rid: string) {
  const dir = join(root, id, "releases", rid)
  if (existsSync(join(dir, MARK))) return false
  const manifest = await remoteJson<Manifest>(cfg, `/api/ws/${id}/releases/${rid}/manifest`)
  const staged = `${dir}.pulling`
  await rm(staged, { recursive: true, force: true })
  for (const f of manifest.files) {
    const out = resolve(staged, f.path)
    if (!out.startsWith(staged + sep)) throw new Error(`镜像文件路径无效：${f.path}`)
    const r = await remoteFetch(cfg, `/api/ws/${id}/releases/${rid}/file?path=${encodeURIComponent(f.path)}`)
    if (!r.ok) throw new RemoteError(`下载 ${id}/${rid}/${f.path} 失败（${r.status}）`, r.status)
    const bytes = Buffer.from(await r.arrayBuffer())
    if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) throw new Error(`${id}/${rid}/${f.path} 校验不一致，已停止同步`)
    await mkdir(resolve(out, ".."), { recursive: true })
    await writeFile(out, bytes)
  }
  await writeFile(join(staged, MARK), new Date().toISOString() + "\n")
  await rm(dir, { recursive: true, force: true })
  await mkdir(resolve(dir, ".."), { recursive: true })
  await rename(staged, dir)
  return true
}

async function writeJson(file: string, value: unknown) {
  await mkdir(resolve(file, ".."), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n")
  await rename(tmp, file)
}

/**
 * 同步后台已发布的设计系统到本机镜像 <configDir>/ds-store。
 * 返回有变化的设计系统 id（新版本、停用、移除）；调用方随后装 Agent 包、刷新技能下拉。
 * 旧版本留在本机：进行中的会话可能还绑着它（插件会在下一轮把会话升到最新版本）。
 */
export async function syncMirror(cfg: RemoteConfig, configDir: string, log: Logger) {
  const root = join(configDir, "ds-store")
  const remote = await remoteJson<{ default: string | null; systems: MirrorSystem[] }>(cfg, "/api/mirror")
  type Entry = Record<string, unknown> & { status?: string; current?: string }
  const before: { systems: Record<string, Entry> } = await readFile(join(root, "registry.json"), "utf8").then(
    (t) => ({ systems: (JSON.parse(t) as { systems?: Record<string, Entry> }).systems ?? {} }),
    () => ({ systems: {} }),
  )
  const systems = remote.systems.filter((s) => validId(s.id) && validRid(s.current))
  const changed: string[] = []
  const ok: MirrorSystem[] = []
  for (const s of systems) {
    try {
      if (await pullRelease(cfg, root, s.id, s.current)) log.log("[dsm] 已同步", s.id, s.current, s.version)
      const ptr = join(root, s.id, "pointer.json")
      const cur = await readFile(ptr, "utf8").then((t) => (JSON.parse(t) as { current?: string }).current, () => undefined)
      if (cur !== s.current) await writeJson(ptr, { $schema: "octo-ds-pointer/1", current: s.current, movedAt: new Date().toISOString(), movedBy: "mirror", history: [] })
      if (cur !== s.current || before.systems[s.id]?.status !== s.status) changed.push(s.id)
      ok.push(s)
    } catch (e) {
      // 一个设计系统同步失败不影响其他的；本机已有的旧版本照常可用
      log.warn("[dsm] 同步失败，继续用本机已有版本", s.id, (e as Error).message)
      if (before.systems[s.id]) ok.push({ ...s, current: before.systems[s.id].current ?? s.current })
    }
  }
  // 后台下架 / 停用 / 不再给这个人看的：在本机标成停用，Agent 包会被卸下，Make 里就选不到了
  const removed = Object.entries(before.systems).filter(([id, e]) => !ok.some((s) => s.id === id) && e.status !== "disabled")
  changed.push(...removed.map(([id]) => id))
  await writeJson(join(root, "registry.json"), {
    $schema: "octo-ds-registry/1",
    default: remote.default && ok.some((s) => s.id === remote.default) ? remote.default : null,
    mirror: { from: cfg.url, at: new Date().toISOString() },
    systems: Object.fromEntries([
      ...Object.entries(before.systems).filter(([id]) => !ok.some((s) => s.id === id)).map(([id, e]) => [id, { ...e, status: "disabled" }]),
      ...ok.map((s) => [s.id, { name: s.name, status: s.status, current: s.current, skillName: s.skillName, author: s.author ?? "", description: s.description ?? "" }]),
    ]),
  })
  return changed
}
