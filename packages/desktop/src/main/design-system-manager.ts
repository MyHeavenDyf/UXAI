// alpha 扩展：设计系统管理（第三期最小集验证）
//
// 管理员：Octo「设计系统」页 → 打开设计系统网站（管理模式）→ 编辑 → 关联 Pixso 设计组件 → 完成 → 发布。
// W7 起数据在设计系统仓库 ds-store（工具包 octo-ds-kit）：关联写进组件定义的 design.pixso，网站读草稿的试构建，
// 发布走工具包的发布流程并把当前版本装到 skill 目录。实现见 design-system-store.ts；界面和接口不变。
// 用户：Make 页生成的原型保留 data-pixso-*；「导入到 Pixso」把 HTML 转成设计稿，并把带关联的元素替换成真实组件实例。
//
// 网站由本模块的本机 HTTP 服务提供（只监听 127.0.0.1），写操作必须带本次启动生成的随机令牌。
import { app, ipcMain, net, shell } from "electron"
import * as http from "node:http"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { basename, extname, join, resolve, sep } from "node:path"
import log from "electron-log/main.js"
import { registerDesignSystems } from "./migrate"
import { DesignSystemStore, DsHttpError, installKit, loadKit } from "./design-system-store"
import { RemoteError, remoteConfig, remoteFetch, remoteJson, setDsDefaultCredentialProvider, setDsFetch, syncMirror } from "./design-system-remote"
import { designSystemCredential, onAuthTokenChange } from "./auth-login"
import { createRenderBrowser } from "./design-system-render"
import { octoConfigDir } from "./storage"

type PixsoMapping = {
  url: string
  fileKey: string
  nodeId: string
  componentKey?: string
  designName: string
  library?: string
  nodeType?: string
  width?: number
  height?: number
  variantCount?: number
  variants?: Array<{ id: string; name: string; key?: string }>
  previewUrl?: string
  readAt?: string
}
type Mappings = Record<string, PixsoMapping>
const PREFERRED_PORT = 5291
const token = randomBytes(16).toString("hex")
let server: http.Server | undefined
let origin = ""
let starting: Promise<string> | undefined

const wsRoot = () => join(octoConfigDir(), "ds-workspace")
const pixsoRoot = () => join(wsRoot(), "_pixso")
const kitDir = () =>
  app.isPackaged ? join(process.resourcesPath, "design-system-kit") : join(app.getAppPath(), "resources", "design-system-kit")

class HttpError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  return readFile(file, "utf8")
    .then((text) => JSON.parse(text) as T)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return fallback
      throw error
    })
}
async function writeJson(file: string, value: unknown, mode?: number) {
  await mkdir(resolve(file, ".."), { recursive: true })
  const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", mode ? { mode } : undefined)
  await rename(temporary, file)
}
const validId = (id: string) => /^[\w-]{1,64}$/.test(id)
// ---------------------------------------------------------------- 连后台模式（内网迁移，见 design-system-remote.ts）
const remote = () => remoteConfig(octoConfigDir())
let lastSync = 0
let syncing: Promise<void> | undefined
/** 把后台已发布的版本同步到本机镜像，再装 Agent 包、刷新 Make 的技能下拉。force=false 时 30 秒内只同步一次。 */
function syncFromRemote(force = false) {
  const cfg = remote()
  if (!cfg) return Promise.resolve()
  if (!force && Date.now() - lastSync < 30_000) return syncing ?? Promise.resolve()
  lastSync = Date.now()
  syncing = (async () => {
    await syncMirror(cfg, octoConfigDir(), log)
    await (await designSystems()).syncSkills()
    // 每次都登记：下拉里只留后台已发布的（停用、下架、内置的都移除），没有变化时不写文件
    registerDesignSystems()
  })()
    .catch((error: Error) => log.warn("[dsm] 同步设计系统失败，继续用本机已有版本", error.message))
    .finally(() => (syncing = undefined))
  return syncing
}
// ---------------------------------------------------------------- 设计系统仓库（W7）
let dss: Promise<DesignSystemStore> | undefined
/** 安装并加载工具包，安装各设计系统的当前版本到 skill 目录（只在变化时）。 */
function designSystems() {
  dss ??= (async () => {
    // Agent 工具（MCP）用 Octo 自带的 Electron 当 Node 运行工具包，用户机器上不需要另装 Node
    // DS_DSM_*：管理工具里的 ds_link_pixso 通过本服务读取 Pixso 组件（用这里已有的 Pixso 授权）
    // 连后台模式：DS_ADMIN_REMOTE=1，管理工具的读来源 / 校验 / 提案都经本服务转发给后台，由后台按工号判断权限
    const home = await installKit(octoConfigDir(), kitDir(), log, { command: [process.execPath], environment: { ELECTRON_RUN_AS_NODE: "1", DS_DSM_URL: origin, DS_DSM_TOKEN: token, ...(remote() ? { DS_ADMIN_REMOTE: "1" } : {}) } })
    const kit = await loadKit(home)
    const store = new DesignSystemStore(kit, octoConfigDir(), kitDir(), log, async (source) => {
      const browser = createRenderBrowser()
      try { return await kit.renderChecks(source, source.components.map((c) => c.data), browser) }
      finally { await browser.close() }
    })
    if (!remote() && (await store.syncSkills()).length) registerDesignSystems()
    return store
  })().catch((error: Error) => {
    dss = undefined
    log.error("[dsm] 设计系统仓库初始化失败", error)
    throw new HttpError(`设计系统仓库初始化失败：${error.message}`, 500)
  })
  return dss
}
async function state(id: string) {
  return (await designSystems()).state(id)
}
async function saveDraft(id: string, body: { mappings?: Mappings; expectedRevision?: number }) {
  return (await designSystems()).saveDraft(id, { mappings: cleanMappings(body.mappings), expectedRevision: body.expectedRevision })
}
function cleanMappings(input: unknown): Mappings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError("关联数据格式无效")
  return Object.fromEntries(
    Object.entries(input as Record<string, PixsoMapping>).map(([key, value]) => {
      if (!/^[^/.][^]*$/.test(key) || key.includes("..") || !value || typeof value !== "object") throw new HttpError("关联数据格式无效")
      const link = parsePixsoLink(value.url)
      if (link.fileKey !== value.fileKey || link.nodeId !== value.nodeId) throw new HttpError(`「${key}」的关联与链接不一致`)
      const pick = (({ url, fileKey, nodeId, componentKey, designName, library, nodeType, width, height, variantCount, variants, previewUrl, readAt }) => ({
        url, fileKey, nodeId, componentKey, designName: String(designName || nodeId), library, nodeType, width, height, variantCount, variants, previewUrl, readAt,
      }))(value)
      return [key, pick]
    }),
  )
}

async function publish(id: string, body: { note?: string; expectedRevision?: number }) {
  if (remote()) throw new HttpError("连后台模式下发布由后台处理", 500)
  const result = await (await designSystems()).publish(id, body)
  registerDesignSystems()
  return result
}

// ---------------------------------------------------------------- Pixso 云端（OAuth + MCP）
// 内网私有部署的 Pixso：设环境变量 OCTO_PIXSO_URL（例如 https://pixso.example.intra），默认公网 pixso.cn
const PIXSO = (process.env.OCTO_PIXSO_URL ?? "https://pixso.cn").replace(/\/+$/, "")
const PIXSO_HOST = new URL(PIXSO).hostname
const PIXSO_MCP = `${PIXSO}/mcp`
type PixsoAuth = {
  client?: { client_id: string; redirect_uri: string }
  tokens?: { access_token: string; refresh_token?: string; expires_at?: number }
  pending?: { state: string; verifier: string; createdAt: number }
}
const authPath = () => join(pixsoRoot(), "auth.json")
const b64url = (buffer: Buffer) => buffer.toString("base64url")
let metadata: { authorization_endpoint: string; token_endpoint: string; registration_endpoint: string } | undefined

async function pixsoFetch(url: string, init: RequestInit = {}) {
  const target = new URL(url)
  if (target.protocol !== "https:" || target.hostname !== PIXSO_HOST) throw new Error("Pixso 请求地址不在官方范围内")
  return fetch(target, { ...init, redirect: "error", signal: init.signal ?? AbortSignal.timeout(40_000) })
}
async function oauthMetadata() {
  metadata ??= await pixsoFetch(`${PIXSO}/.well-known/oauth-authorization-server`).then((r) => r.json())
  return metadata!
}
const redirectUri = () => `${origin}/pixso/oauth/callback`

async function pixsoStatus() {
  const auth = await readJson<PixsoAuth>(authPath(), {})
  if (auth.tokens?.access_token) return "connected"
  if (auth.pending && Date.now() - auth.pending.createdAt < 600_000) return "authorizing"
  return "disconnected"
}
async function pixsoConnect() {
  await ensureServer()
  const meta = await oauthMetadata()
  const auth = await readJson<PixsoAuth>(authPath(), {})
  if (!auth.client || auth.client.redirect_uri !== redirectUri()) {
    const response = await pixsoFetch(meta.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Octo 设计系统管理（alpha）",
        redirect_uris: [redirectUri()],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: "mcp:connect",
      }),
    })
    const client = (await response.json()) as { client_id?: string }
    if (!response.ok || !client.client_id) throw new Error("Pixso 未能登记本机客户端，请稍后重试")
    auth.client = { client_id: client.client_id, redirect_uri: redirectUri() }
  }
  const verifier = b64url(randomBytes(32))
  auth.pending = { state: b64url(randomBytes(24)), verifier, createdAt: Date.now() }
  await writeJson(authPath(), auth, 0o600)
  const url = new URL(meta.authorization_endpoint)
  Object.entries({
    response_type: "code",
    client_id: auth.client.client_id,
    redirect_uri: redirectUri(),
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    state: auth.pending.state,
    scope: "mcp:connect",
    resource: PIXSO_MCP,
  }).forEach(([key, value]) => url.searchParams.set(key, value))
  await shell.openExternal(url.href)
  return { status: "authorizing" }
}
async function tokenRequest(params: Record<string, string>) {
  const meta = await oauthMetadata()
  const response = await pixsoFetch(meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ ...params, resource: PIXSO_MCP }).toString(),
  })
  const body = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number }
  if (!response.ok || !body.access_token) throw new Error("Pixso 授权未完成，请重新连接")
  return { access_token: body.access_token, refresh_token: body.refresh_token, expires_at: body.expires_in ? Date.now() + body.expires_in * 1000 : undefined }
}
async function pixsoFinish(code: string, stateValue: string) {
  const auth = await readJson<PixsoAuth>(authPath(), {})
  const pending = auth.pending
  const equal =
    !!pending &&
    timingSafeEqual(createHash("sha256").update(stateValue).digest(), createHash("sha256").update(pending.state).digest())
  if (!code || !equal || !auth.client || Date.now() - pending!.createdAt > 600_000) throw new Error("授权校验失败或已过期")
  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: auth.client.redirect_uri,
    client_id: auth.client.client_id,
    code_verifier: pending!.verifier,
  })
  await writeJson(authPath(), { client: auth.client, tokens }, 0o600)
  mcpSession = undefined
}
async function accessToken(forceRefresh = false) {
  const auth = await readJson<PixsoAuth>(authPath(), {})
  if (!auth.tokens?.access_token) throw new HttpError("尚未连接 Pixso 账号，请先点「连接 Pixso」完成授权", 401)
  const expiring = auth.tokens.expires_at && auth.tokens.expires_at - 60_000 < Date.now()
  if (!forceRefresh && !expiring) return auth.tokens.access_token
  if (!auth.tokens.refresh_token || !auth.client) {
    await writeJson(authPath(), { client: auth.client }, 0o600)
    throw new HttpError("Pixso 授权已过期，请重新连接", 401)
  }
  const tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: auth.tokens.refresh_token, client_id: auth.client.client_id }).catch(
    async (error: Error) => {
      await writeJson(authPath(), { client: auth.client }, 0o600)
      throw new HttpError(`${error.message}`, 401)
    },
  )
  await writeJson(authPath(), { ...auth, tokens: { ...tokens, refresh_token: tokens.refresh_token ?? auth.tokens.refresh_token } }, 0o600)
  return tokens.access_token
}

type Rpc = { id?: number; result?: unknown; error?: { message?: string } }
let mcpSession: string | undefined
let rpcId = 0
async function readRpc(response: Response, id: number): Promise<Rpc> {
  if (response.headers.get("content-type")?.includes("application/json")) return (await response.json()) as Rpc
  const text = await response.text()
  const found = text
    .replace(/\r\n/g, "\n")
    .split("\n\n")
    .map((event) => event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n"))
    .filter(Boolean)
    .map((data) => JSON.parse(data) as Rpc)
    .find((message) => message.id === id)
  if (!found) throw new Error("Pixso 返回内容不完整")
  return found
}
async function rpc(method: string, params?: unknown, notify = false, retried = false): Promise<unknown> {
  const id = ++rpcId
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${await accessToken()}`,
  }
  if (mcpSession) headers["mcp-session-id"] = mcpSession
  const response = await pixsoFetch(PIXSO_MCP, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id }), method, ...(params === undefined ? {} : { params }) }),
  })
  if (response.status === 401 && !retried) {
    await accessToken(true)
    return rpc(method, params, notify, true)
  }
  if (response.status === 404 && mcpSession && !retried) {
    mcpSession = undefined
    await initialize()
    return rpc(method, params, notify, true)
  }
  if (!response.ok) throw new Error(`Pixso 云端请求失败（${response.status}）`)
  const session = response.headers.get("mcp-session-id")
  if (session) mcpSession = session
  if (notify) return
  const message = await readRpc(response, id)
  if (message.error) throw new Error(message.error.message || "Pixso 云端处理失败")
  return message.result
}
async function initialize() {
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "octo-design-system-alpha", version: "0.1.0" } })
  await rpc("notifications/initialized", undefined, true)
}
let pixsoQueue: Promise<unknown> = Promise.resolve()
function callTool(name: string, args: Record<string, unknown>) {
  const task = pixsoQueue.then(async () => {
    if (!mcpSession) await initialize()
    const result = (await rpc("tools/call", { name, arguments: args })) as { content?: Array<{ type: string; text?: string }>; isError?: boolean }
    const text = result.content?.filter((item) => item.type === "text").map((item) => item.text).join("\n") ?? ""
    if (result.isError) throw new Error(text || `Pixso ${name} 调用失败`)
    return text
  })
  pixsoQueue = task.catch(() => {})
  return task
}

export function parsePixsoLink(value: unknown) {
  const url = (() => {
    try {
      return new URL(String(value ?? "").trim())
    } catch {
      throw new HttpError("请输入完整的 HTTPS Pixso 链接")
    }
  })()
  if (url.protocol !== "https:" || url.username || url.password || !(/^(?:[a-z0-9-]+\.)*pixso\.(cn|net)$/.test(url.hostname) || url.hostname === PIXSO_HOST))
    throw new HttpError("仅接受 HTTPS Pixso 链接")
  const fileKey = url.pathname.match(/\/(?:app\/)?(?:design|editor)\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]
  const nodeId = decodeURIComponent(url.searchParams.get("item-id") || url.searchParams.get("node-id") || "")
  if (!fileKey) throw new HttpError("链接里没有 Pixso 文件信息")
  return { url: url.toString(), fileKey, nodeId }
}

const readScript = (fileKey: string, nodeId: string) => `const fileKey=pixso.fileKey;const documentName=pixso.root.name;if(fileKey!==${JSON.stringify(fileKey)})return {fileKey,documentName,node:null};
const n=await pixso.getNodeByIdAsync(${JSON.stringify(nodeId)});
function describe(n){return n?{id:n.id,name:n.name,type:n.type,key:n.key,width:n.width,height:n.height,mainComponent:n.type==='INSTANCE'&&n.mainComponent?{id:n.mainComponent.id,key:n.mainComponent.key,name:n.mainComponent.name}:undefined,children:(n.children||[]).filter(c=>c.type==='COMPONENT').map(c=>({id:c.id,name:c.name,key:c.key}))}:null}
const node=describe(n);if(!n||!['COMPONENT_SET','COMPONENT','INSTANCE'].includes(n.type))return {fileKey,documentName,node};
const bytes=await n.exportAsync({format:'PNG'});return {fileKey,documentName,node,image:pixso.base64Encode(bytes)}`

async function resolvePixso(value: unknown): Promise<PixsoMapping> {
  const link = parsePixsoLink(value)
  if (!/^\d+:\d+$/.test(link.nodeId)) throw new HttpError("需要包含具体组件节点的链接：在 Pixso 里选中组件后再复制链接")
  const text = await callTool("eval_script", { file_key: link.fileKey, script: readScript(link.fileKey, link.nodeId) })
  const data = (() => {
    try {
      return JSON.parse(text) as {
        fileKey: string
        documentName: string
        node: { id: string; name: string; type: string; key?: string; width?: number; height?: number; mainComponent?: { key?: string }; children?: Array<{ id: string; name: string; key?: string }> } | null
        image?: string
      }
    } catch {
      throw new HttpError(`Pixso 返回的组件信息无法识别：${text.slice(0, 200)}`)
    }
  })()
  if (data.fileKey !== link.fileKey) throw new HttpError("Pixso 返回的文件与链接不一致，已停止关联")
  const node = data.node
  if (!node || node.id !== link.nodeId) throw new HttpError(`找不到节点 ${link.nodeId}，请确认链接和账号的文件权限`)
  if (!["COMPONENT_SET", "COMPONENT", "INSTANCE"].includes(node.type))
    throw new HttpError(`「${node.name}」是 ${node.type}，请复制组件、组件集或组件实例的链接`)
  const bytes = Buffer.from(data.image ?? "", "base64")
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new HttpError("没有拿到组件预览图，请重试")
  const file = createHash("sha256").update(bytes).digest("hex") + ".png"
  await mkdir(join(pixsoRoot(), "previews"), { recursive: true })
  await writeFile(join(pixsoRoot(), "previews", file), bytes)
  // 连后台模式：预览图传到后台，别人打开网站也能看到（按内容寻址，重复上传无副作用）
  const cfg = remote()
  if (cfg)
    await remoteFetch(cfg, `/pixso/previews/${file}`, { method: "PUT", headers: { "content-type": "image/png" }, body: bytes })
      .then((r) => (r.ok ? undefined : log.warn("[dsm] 预览图上传失败", r.status)))
      .catch((e: Error) => log.warn("[dsm] 预览图上传失败", e.message))
  const variants = (node.children ?? []).map((child) => ({ id: child.id, name: child.name, ...(child.key ? { key: child.key } : {}) }))
  return {
    url: link.url,
    fileKey: link.fileKey,
    nodeId: node.id,
    componentKey: node.key || node.mainComponent?.key,
    designName: node.name,
    library: data.documentName,
    nodeType: node.type,
    width: node.width,
    height: node.height,
    variantCount: node.type === "COMPONENT_SET" ? variants.length : undefined,
    variants,
    previewUrl: `/pixso/previews/${file}`,
    readAt: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------- 导入到 Pixso（用户视角）
/** 把原型 HTML（及其引用的 css）内联成单文件，并给带 data-pixso-* 的元素编号，便于转成设计稿后定位。 */
async function inlineHtml(htmlPath: string) {
  const dir = resolve(htmlPath, "..")
  const source = await readFile(htmlPath, "utf8")
  const inlined = await replaceAsync(source, /<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, async (tag) => {
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1]
    if (!href || /^(?:https?:)?\/\//i.test(href)) return tag
    const file = resolve(dir, href.split(/[?#]/)[0])
    const css = await readFile(file, "utf8").catch(() => "")
    return css ? `<style>${css}</style>` : tag
  })
  const slots: Array<{ slot: string; fileKey: string; nodeId: string; componentKey?: string; name?: string; component?: string; hints: string[] }> = []
  const html = inlined.replace(/<([a-zA-Z][\w-]*)(\s[^>]*?data-pixso-node-id=[^>]*)>/g, (whole, tag: string, attrs: string) => {
    const attr = (name: string) => attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
    const slot = `dsm-slot-${slots.length + 1}`
    // 变体线索：类名去掉前缀后的词（gts-secondary → secondary），用来在组件集里挑对应变体
    const hints = (attr("class") ?? "").split(/\s+/).map((c) => c.replace(/^[a-z]+-/, "").toLowerCase()).filter((c) => c.length > 1)
    slots.push({ slot, fileKey: attr("data-pixso-file-key") ?? "", nodeId: attr("data-pixso-node-id") ?? "", componentKey: attr("data-pixso-component-key"), name: attr("data-pixso-name"), component: attr("data-ds-component"), hints })
    return `<${tag}${attrs} id="${slot}" data-name="${slot}">`
  })
  return { html, slots }
}
async function replaceAsync(text: string, pattern: RegExp, fn: (match: string) => Promise<string>) {
  const parts = await Promise.all([...text.matchAll(pattern)].map((match) => fn(match[0])))
  let index = 0
  return text.replace(pattern, () => parts[index++])
}

/**
 * 离屏渲染原型（1440 宽），取两样东西：
 * - 页面实际需要的高度：文档高度，以及内部滚动区域（如 100vh 外壳里的主区域）完整展开所需的高度；
 * - 每个带关联元素的文字（按文档顺序，与 inlineHtml 的编号一致）：多项组件（页签）取每一项自身的文字，不含数字角标；单项组件取整体文字。
 */
async function inspectPage(htmlPath: string) {
  const { BrowserWindow } = await import("electron")
  const win = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { offscreen: true, sandbox: true } })
  try {
    await win.loadFile(htmlPath)
    return (await win.webContents.executeJavaScript(`(() => {
      const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").trim()
      const labels = [...document.querySelectorAll("[data-pixso-node-id]")].map((el) => {
        const items = [...el.children].filter((c) => (c.innerText || "").trim())
        if (items.length >= 2) return items.map((c) => own(c) || (c.innerText || "").trim()).filter(Boolean)
        const text = (el.innerText || "").trim()
        return text ? [text] : []
      })
      const vh = window.innerHeight
      const inner = [...document.querySelectorAll("*")]
        .filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll|hidden/.test(getComputedStyle(e).overflowY))
        .map((e) => e.scrollHeight - e.clientHeight)
      const height = Math.max(document.documentElement.scrollHeight, vh + (inner.length ? Math.max(...inner) : 0))
      return { height: Math.min(Math.ceil(height), 8000), labels }
    })()`)) as { height: number; labels: string[][] }
  } finally {
    win.destroy()
  }
}

export async function importToPixso(input: { htmlPath: string; targetUrl: string }) {
  const target = parsePixsoLink(input.targetUrl)
  const { html, slots: found } = await inlineHtml(input.htmlPath)
  const page = await inspectPage(input.htmlPath)
  const slots = found.map((slot, index) => ({ ...slot, labels: page.labels[index] ?? [] }))
  const steps: string[] = [`原型中带组件关联的元素：${slots.length} 个；页面高度 ${page.height}px`]
  const created = await callTool("code_to_design", { file_key: target.fileKey, htmlStr: html, width: 1440, height: page.height })
  steps.push("✓ 已把 HTML 转成 Pixso 设计稿")
  log.log("[dsm] code_to_design result", created.slice(0, 2000))
  const rootIds = [...new Set(created.match(/\b\d+:\d+\b/g) ?? [])].slice(0, 20)
  const replaceScript = `const slots=${JSON.stringify(slots)};const page=pixso.currentPage;const rootIds=${JSON.stringify(rootIds)};
const found=(await Promise.all(rootIds.map(id=>pixso.getNodeByIdAsync(id)))).filter(Boolean);
const roots=found.length?found:page.children.slice(-1);const all=roots.flatMap(r=>[r,...(r.findAll?r.findAll(()=>true):[])]);
const out=[];for(const s of slots){const holder=all.find(n=>n.name===s.slot||n.name.includes(s.slot));
 if(!holder){out.push({slot:s.slot,status:'not-found'});continue}
 const parts=v=>v.name.toLowerCase().split(/,\\s*/);
 // 变体打分：类名线索命中数 > 数量类属性（取不小于项数的最小值）> 与默认变体相同的属性数
 const n=s.labels.length;
 const pick=set=>{const vs=set.children||[],def=set.defaultVariant||vs[0];if(!def)return null;const base=parts(def);
  const num=v=>{const x=parts(v).map(p=>Number(p.split('=')[1])).filter(x=>Number.isFinite(x));return x.length?x[0]:null};
  const score=v=>{const k=num(v);return [s.hints.filter(h=>parts(v).some(p=>p.endsWith('='+h))).length,k===null||n<2?0:k>=n?-k:-1000,parts(v).filter(p=>base.includes(p)).length]};
  return vs.map(v=>({v,sc:score(v)})).sort((a,b)=>b.sc[0]-a.sc[0]||b.sc[1]-a.sc[1]||b.sc[2]-a.sc[2])[0].v};
 let main=null;try{if(s.fileKey===pixso.fileKey){const n=await pixso.getNodeByIdAsync(s.nodeId);main=n&&n.type==='COMPONENT_SET'?pick(n):n&&n.type==='INSTANCE'?n.mainComponent:n}
  if(!main&&s.componentKey){try{main=await pixso.importComponentByKeyAsync(s.componentKey)}catch(e){const set=await pixso.importComponentSetByKeyAsync(s.componentKey);main=set&&pick(set)}}}catch(e){out.push({slot:s.slot,status:'import-failed',error:String(e&&e.message||e).split('\\n')[0]});continue}
 if(!main||main.type!=='COMPONENT'){out.push({slot:s.slot,status:'no-component'});continue}
 // 原型元素没有文字（纯图标按钮），而组件变体都带文字：替换会把图标变成带默认文字的按钮，保留原型渲染
 if(!n&&main.findAll(t=>t.type==='TEXT'&&t.visible).length){holder.name=s.slot+'（纯图标，组件库无对应变体，保留原型渲染）';out.push({slot:s.slot,status:'kept-icon-only',variant:main.name});continue}
 const inst=main.createInstance();const parent=holder.parent;const index=parent.children.indexOf(holder);parent.insertChild(index,inst);inst.x=holder.x;inst.y=holder.y;
 try{if('layoutPositioning' in holder)inst.layoutPositioning=holder.layoutPositioning}catch(e){}
 // 文字：原型每一项的文字按顺序填进实例的文字图层；实例项数多于原型时，隐藏多出来的项
 let texts=0,hidden=0;try{const dst=inst.findAll(t=>t.type==='TEXT'&&t.visible);
  for(let i=0;i<Math.min(n,dst.length);i++){const f=dst[i].fontName;if(f&&f!==pixso.mixed){await pixso.loadFontAsync(f);dst[i].characters=s.labels[i];texts++}}
  if(n>=2)for(let i=n;i<dst.length;i++){const item=dst[i].parent&&dst[i].parent!==inst?dst[i].parent:dst[i];item.visible=false;hidden++}}catch(e){}
 inst.name=(s.name||main.name);holder.visible=false;holder.name=s.slot+'（原 HTML 渲染，已由组件实例替换）';
 out.push({slot:s.slot,status:'instance',instanceId:inst.id,mainKey:main.key,mainName:main.name,variant:main.name,texts,hidden})}
return {created:roots.map(r=>({id:r.id,name:r.name})),results:out}`
  const replaced = slots.length ? JSON.parse(await callTool("eval_script", { file_key: target.fileKey, script: replaceScript })) : { results: [] }
  const ok = (replaced.results as Array<{ status: string }>).filter((r) => r.status === "instance").length
  const kept = (replaced.results as Array<{ status: string }>).filter((r) => r.status === "kept-icon-only").length
  steps.push(`✓ 已替换为组件实例：${ok} / ${slots.length}${kept ? `；${kept} 个纯图标按钮组件库没有对应变体，保留原型渲染` : ""}`)
  return { steps, created, slots, results: replaced.results, fileUrl: `${PIXSO}/app/design/${target.fileKey}` }
}

// ---------------------------------------------------------------- 列表
async function listDesignSystems() {
  await ensureServer()
  const cfg = remote()
  if (cfg) {
    await designSystems()
    await syncFromRemote()
    type Row = { id: string; siteUrl: string; coverUrl?: string } & Record<string, unknown>
    const rows = (await remoteJson<{ systems: Row[] }>(cfg, "/api/list")).systems
    // 网站和封面都走本机服务转发（带上当前用户的凭证），和单机版一样用 #token 授权写操作
    return rows.map((r) => ({ ...r, siteUrl: `${origin}${r.siteUrl}#token=${token}`, coverUrl: r.coverUrl ? `${origin}${r.coverUrl}` : undefined }))
  }
  const ds = await designSystems()
  // 后台改了启用状态时，这里装上 / 卸下 Agent 包（W13）
  if ((await ds.syncSkills()).length) registerDesignSystems()
  const managed = ds.list(origin, token)
  const inStore = new Set(ds.ids())
  const registry = await readJson<{ default?: string | null; items?: Record<string, { name: string; author?: string; usage?: number; cover?: string }>; order?: string[] }>(
    join(octoConfigDir(), "design-systems", "registry.json"),
    {},
  )
  const others = (registry.order ?? Object.keys(registry.items ?? {}))
    .filter((id) => registry.items?.[id] && !managed.some((m) => m.id === id) && !inStore.has(id))
    .map((id) => ({ id, name: registry.items![id].name, author: registry.items![id].author ?? "", cover: registry.items![id].cover ?? "cover-blue.jpg", usage: registry.items![id].usage ?? 0, managed: false, isDefault: registry.default === id }))
  return [...managed, ...others]
}

// ---------------------------------------------------------------- 本机服务
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
}
async function body(req: http.IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 4 * 1024 * 1024) throw new HttpError("请求内容过大", 413)
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
  } catch {
    throw new HttpError("请求内容不是有效 JSON")
  }
}
function send(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
  res.end(JSON.stringify(value))
}
async function serveFile(res: http.ServerResponse, root: string, relative: string) {
  const file = resolve(root, relative)
  if (file !== root && !file.startsWith(root + sep)) throw new HttpError("无效路径", 400)
  const data = await readFile(file).catch(() => {
    throw new HttpError("文件不存在", 404)
  })
  res.writeHead(200, { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" })
  res.end(data)
}
const callbackPage = (ok: boolean, message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Pixso 连接</title><style>body{font:15px/1.8 -apple-system,system-ui;padding:56px;color:#191919}</style><h2>${ok ? "Pixso 已连接" : "Pixso 授权未完成"}</h2><p>${message}</p>`

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const path = decodeURIComponent(url.pathname)
  const method = req.method ?? "GET"
  if (method === "GET" && path === "/pixso/oauth/callback") {
    const ok = await pixsoFinish(url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "")
      .then(() => true)
      .catch((error: Error) => (log.warn("[dsm] pixso oauth", error.message), false))
    res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" })
    return res.end(callbackPage(ok, ok ? "回到 Octo 继续关联设计组件即可，这个页面可以关闭。" : "请回到 Octo 重新点击「连接 Pixso」。"))
  }
  const preview = path.match(/^\/pixso\/previews\/([a-f0-9]{64}\.png)$/)
  const cfg = remote()
  if (method === "GET" && preview && cfg && !existsSync(join(pixsoRoot(), "previews", preview[1]))) return proxy(req, res, path)
  if (method === "GET" && preview) return serveFile(res, join(pixsoRoot(), "previews"), preview[1])
  const site = path.match(/^\/ws\/([\w-]+)\/(.*)$/)
  if (method === "GET" && site && cfg) return proxy(req, res, url.pathname + url.search)
  if (method === "GET" && site) {
    const ds = await designSystems()
    if (!ds.has(site[1])) throw new HttpError("找不到这个设计系统", 404)
    if (site[2] === "cover") {
      const f = ds.coverFile(site[1])
      if (!f) throw new HttpError("还没有封面", 404)
      return serveFile(res, resolve(f, ".."), basename(f))
    }
    if (!site[2] || site[2] === "index.html") return serveFile(res, resolve(await ds.siteShell(site[1]), ".."), "index.html")
    if (site[2].startsWith("data/")) return serveFile(res, await ds.siteData(site[1]), site[2].slice(5))
    throw new HttpError("文件不存在", 404)
  }
  if (!path.startsWith("/api/")) throw new HttpError("接口不存在", 404)

  const given = String(req.headers["x-dsm-token"] ?? "")
  if (given.length !== token.length || !timingSafeEqual(Buffer.from(given), Buffer.from(token))) throw new HttpError("未授权的请求", 403)
  if (req.headers.origin && req.headers.origin !== origin) throw new HttpError("不接受其他来源的请求", 403)
  if (method === "GET" && path === "/api/pixso/status") return send(res, 200, { status: await pixsoStatus() })
  if (method === "POST" && path === "/api/pixso/connect") return send(res, 200, await pixsoConnect())
  if (method === "POST" && path === "/api/pixso/resolve") return send(res, 200, { mapping: await resolvePixso((await body(req)).url) })
  // 连后台模式：设计系统页的管理接口、管理 Agent 的工具接口都转发给后台；发布 / 回滚成功后立刻同步本机镜像
  if (cfg && path.startsWith("/api/ws/")) {
    const r = await forward(req, url.pathname + url.search)
    // 先把新版本同步到本机再回复页面：页面提示「已发布」时，本机的 Make 会话就已经能用上新版本
    if (r.status < 300 && method === "POST" && /^\/api\/ws\/[\w-]+\/(publish|rollback)$/.test(path)) await syncFromRemote(true)
    return reply(res, r)
  }
  // W10：表单编辑的数据和保存、回滚
  // W11：改名、停用、删除
  const w11 = path.match(/^\/api\/ws\/([\w-]+)\/structure$/)
  if (w11 && method === "POST") return send(res, 200, await (await designSystems()).structural(w11[1], await body(req)))
  const w10 = path.match(/^\/api\/ws\/([\w-]+)\/(draft|edits|rollback)$/)
  if (w10) {
    const ds = await designSystems()
    if (method === "GET" && w10[2] === "draft") return send(res, 200, ds.draftData(w10[1]))
    if (method === "PUT" && w10[2] === "edits") return send(res, 200, await ds.saveEdits(w10[1], await body(req)))
    if (method === "POST" && w10[2] === "rollback") {
      const r = await ds.rollback(w10[1], String((await body(req)).releaseId))
      registerDesignSystems()
      return send(res, 200, r)
    }
  }
  // 待确认修改的设计师视图：改前 / 改后预览、组合对比、改动清单
  const pview = path.match(/^\/api\/ws\/([\w-]+)\/pending\/([\w-]+)\/preview$/)
  if (pview && method === "GET") return send(res, 200, (await designSystems()).pendingPreview(pview[1], pview[2]))
  const pend = path.match(/^\/api\/ws\/([\w-]+)\/pending\/([\w-]+)\/(accept|reject)$/)
  if (pend && method === "POST") {
    const ds = await designSystems()
    return send(res, 200, pend[3] === "accept" ? await ds.acceptPending(pend[1], pend[2]) : await ds.rejectPending(pend[1], pend[2]))
  }
  const ws = path.match(/^\/api\/ws\/([\w-]+)\/(state|publish)$/)
  if (ws && method === "GET" && ws[2] === "state") return send(res, 200, await state(ws[1]))
  if (ws && method === "PUT" && ws[2] === "state") return send(res, 200, await saveDraft(ws[1], await body(req)))
  if (ws && method === "POST" && ws[2] === "publish") return send(res, 200, await publish(ws[1], await body(req)))
  throw new HttpError("接口不存在", 404)
}

/** 把请求原样转给后台（带上当前用户的凭证），把后台的状态码和内容原样返回。 */
async function proxy(req: http.IncomingMessage, res: http.ServerResponse, target: string) {
  return reply(res, await forward(req, target))
}
function reply(res: http.ServerResponse, r: { status: number; type: string; data: Buffer }) {
  res.writeHead(r.status, { "content-type": r.type, "cache-control": "no-store", "x-content-type-options": "nosniff" })
  res.end(r.data)
}
async function forward(req: http.IncomingMessage, target: string) {
  const cfg = remote()!
  const method = req.method ?? "GET"
  const chunks: Buffer[] = []
  let size = 0
  if (method !== "GET" && method !== "HEAD")
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > 8 * 1024 * 1024) throw new HttpError("请求内容过大", 413)
      chunks.push(chunk as Buffer)
    }
  const type = req.headers["content-type"]
  const r = await remoteFetch(cfg, target, { method, headers: type ? { "content-type": String(type) } : {}, body: chunks.length ? Buffer.concat(chunks) : undefined })
  return { status: r.status, type: r.headers.get("content-type") ?? "application/octet-stream", data: Buffer.from(await r.arrayBuffer()) }
}

function listen(port: number) {
  return new Promise<http.Server>((done, fail) => {
    const instance = http.createServer((req, res) =>
      handle(req, res).catch((error: Error) => {
        const known = error instanceof HttpError || error instanceof DsHttpError || error instanceof RemoteError
        if (!known) log.error("[dsm]", error)
        if (!res.headersSent) send(res, known ? (error as HttpError).status : 500, { error: error.message })
      }),
    )
    instance.once("error", fail)
    instance.listen(port, "127.0.0.1", () => done(instance))
  })
}
async function ensureServer() {
  starting ??= (async () => {
    server = await listen(PREFERRED_PORT).catch(() => listen(0))
    const address = server.address()
    origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : PREFERRED_PORT}`
    log.log("[dsm] design system server", origin)
    // 设计系统仓库：安装工具包、把各设计系统的当前版本装到 skill 目录（工具包更新后网站外壳会重新生成）
    designSystems().catch(() => {})
    // 连后台模式：启动时同步一次，之后每 5 分钟同步一次（别人发布的新版本会自动到本机）
    if (remote()) {
      // 走 Chromium 网络栈（认系统里装的内网 CA 证书、走系统代理）；身份用 Octo 自己的登录令牌
      setDsFetch((input, init) => net.fetch(input, init))
      // 默认用 Octo 的登录令牌；内网另外调过 setDsCredentialProvider 的，以那个为准
      setDsDefaultCredentialProvider(designSystemCredential)
      // 登录成功、启动时登录校验通过、令牌刷新后，立刻用新身份同步（启动那一次多半还没登录完）
      onAuthTokenChange((t) => {
        if (t) void syncFromRemote(true)
      })
      syncFromRemote(true)
      setInterval(() => syncFromRemote(true), 5 * 60_000).unref()
    }
    return origin
  })()
  return starting
}

/**
 * 启动 opencode 之前调用：先起本机服务、装好工具包、写好 ds-kit/mcp.json。
 * opencode 启动时按 mcp.json 拉起设计系统 MCP；要是工具包还没装（或 mcp.json 里还是上次启动的令牌），
 * 这一次运行的就是旧工具包，ds_link_pixso 回调本机服务也会被拒。出错或超时不挡启动。
 */
export async function prepareDesignSystems(timeoutMs = 20000) {
  const t0 = Date.now()
  const work = (async () => { await ensureServer(); await designSystems(); await syncFromRemote() })()
  const done = await Promise.race([work.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), timeoutMs))]).catch((e: Error) => { log.warn("[dsm] 启动前准备失败", e.message); return false })
  log.log("[dsm] 启动前准备", done ? "完成" : "未完成（不挡启动）", `${Date.now() - t0}ms`)
}

export function registerDesignSystemManagerIpc() {
  ipcMain.handle("dsm:list", () => listDesignSystems())
  ipcMain.handle("dsm:pixso-status", () => pixsoStatus())
  ipcMain.handle("dsm:pixso-connect", () => pixsoConnect())
  ipcMain.handle("dsm:pixso-import", (_event, input: { htmlPath: string; targetUrl: string }) => importToPixso(input))
}
