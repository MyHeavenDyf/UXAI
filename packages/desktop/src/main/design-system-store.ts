// alpha 扩展（第三期 W7）：设计系统管理页改接设计系统仓库 ds-store。
//
// 管理页（v6 网站的管理模式）界面和接口都不变：GET/PUT /api/ws/<id>/state、POST /api/ws/<id>/publish。
// 背后从「工作区 + s9 导出」换成工具包 octo-ds-kit：
//   · 关联 Pixso：写进对应组件 component.json 的 design.pixso（带修订号、整体校验）
//   · 网站数据：草稿的试构建 <ds-store>/<id>/preview/site/（v6 网站外壳读它，和发布产物同一个构建器）
//   · 发布：工具包按「锁定 → 快照 → 构建 → 自检 → 改名 → 改指针」发布，再把当前版本的 Agent 包装到 skill/<skillName>/，
//     这样 Make 页的设计系统选择照旧；会话用哪个版本由插件 octo-design-system 从仓库解析。
// 本模块不依赖 electron，便于单独测试；工具包在运行时从 <octo 配置目录>/ds-kit/ 加载（插件也从那里加载）。
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export type Logger = { log: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void }
export type PixsoMapping = Record<string, unknown> & { url: string; fileKey: string; nodeId: string; designName?: string }
export type Mappings = Record<string, PixsoMapping>
export type RenderIssue = { code: string; level: "error" | "warning"; file: string; path: string; message: string; hint?: string }
export type RenderBrowser = {
  newPage: (opts?: object) => Promise<{ setContent: (html: string) => Promise<void>; evaluate: <T>(fn: () => T) => Promise<T>; close: () => Promise<void> }>
  close: () => Promise<void>
}
export type RenderSource = ReturnType<Kit["loadSource"]>

/** The subset of octo-ds-kit this module uses (see 09_设计系统工具包/src/lib.ts). */
export type Kit = {
  KIT_VERSION: string
  REJECT_CODES?: Set<string>
  Store: new (root: string, role: "octo" | "admin", by?: string, opts?: { render?: (source: RenderSource) => Promise<RenderIssue[]> }) => KitStore
  renderChecks: (source: RenderSource, components: KitComponent[], browser: RenderBrowser) => Promise<RenderIssue[]>
  loadSource: (dir: string) => { system?: { name: string; id: string }; tokens?: { tokens: Record<string, { $value: unknown }> }; componentIndex?: { categories: { label: string; order: number }[] }; components: { file: string; data: KitComponent }[] }
  DsError: new (...a: never[]) => Error & { code: string; detail?: unknown }
  resolveToken: (tokens: Record<string, unknown>, name: string) => unknown
  canManage: (storeRoot: string, systemId?: string) => boolean
  componentPreviewHtml: (c: KitComponent, src: RenderSource, opts?: { bare?: boolean }) => string
  patternPreviewHtml: (p: unknown, src: RenderSource) => string
  renderCombos: (c: KitComponent, opts?: { attrs?: boolean }) => Array<{ key: string; labels: string[]; html: string }>
  componentGalleryHtml: (c: KitComponent, src: RenderSource, keys: string[]) => string
}
type KitComponent = { id: string; name: string; enName: string; category: string; design?: { pixso?: PixsoMapping & { identityClass?: string } } } & Record<string, unknown>
type KitStore = {
  root: string
  registry: () => { systems: Record<string, { name: string; status: string; skillName: string; current?: string | null; author?: string; description?: string; cover?: string; admins?: string[]; updatedAt?: string }> }
  listSystems: () => Array<{ id: string; name: string; status: string; skillName: string; current: string | null; revision: number; unpublished: boolean }>
  draft: (id: string) => { revision: number }
  pointer: (id: string) => { current: string } | undefined
  releaseIds: (id: string) => string[]
  release: (id: string, rid: string) => { version: string; note: string; publishedAt: string; stats?: { components?: number; pixsoLinked?: number }; changes?: KitChange[] }
  putBatch: (id: string, edits: { kind: string; key?: string; content: unknown; summary?: string }[], rev: number) => Promise<{ written: boolean; revision: number; errors: Array<{ code: string; message: string; file: string }> }>
  changesSince: (id: string) => KitChange[]
  rollback: (id: string, releaseId: string) => Promise<{ ok: boolean; releaseId: string }>
  renameToken: (id: string, from: string, to: string, rev: number) => Promise<KitWrite>
  renameComponentClass: (id: string, component: string, from: string, to: string, rev: number) => Promise<KitWrite>
  setComponentStatus: (id: string, component: string, status: "deprecated" | "stable", rev: number) => Promise<KitWrite>
  deleteComponent: (id: string, component: string, rev: number) => Promise<KitWrite>
  deprecationPublished: (id: string, component: string) => boolean
  sourceDir: (id: string) => string
  putSource: (id: string, kind: "component", key: string, content: unknown, rev: number, summary?: string) => Promise<{ written: boolean; revision: number; errors: Array<{ code: string; message: string; file: string }> }>
  preview: (id: string) => Promise<{ built: boolean; buildError?: string; errors?: { code: string; message: string }[] }>
  publish: (id: string, o: { note: string; version?: string; allowUnchanged?: boolean }) => Promise<{ releaseId: string; version: string }>
  nextVersion: (id: string) => string
  getSource: (id: string, kind: string, key?: string) => { content: any; revision: number }
  pendingList: (id: string) => Pending[]
  acceptPending: (id: string, pid: string) => Promise<{ written: boolean; errors: Array<{ message: string }> }>
  rejectPending: (id: string, pid: string) => Promise<unknown>
}
type KitWrite = { written: boolean; revision: number; errors: Array<{ code: string; message: string; file: string }> }
type KitChange = { rev: number; at: string; by: string; kind: string; target?: { type: string; id?: string; uid?: string }; summary?: string }
type Pending = { id: string; by: string; at: string; kind: "token" | "component" | "pattern" | "guide"; key: string; summary: string; content: unknown; baseRevision: number }

const changeView = (c: KitChange) => ({ rev: c.rev, at: Date.parse(c.at), by: c.by, kind: c.kind, target: c.target?.id ?? c.target?.type ?? "", type: c.target?.type ?? "", summary: c.summary ?? "" })

/** Field-level differences between two values (paths like styles.rules.1.declarations.0.value), at most `max`. */
export function diffPaths(a: unknown, b: unknown, max = 30, base = ""): Array<{ path: string; before: unknown; after: unknown }> {
  const out: Array<{ path: string; before: unknown; after: unknown }> = []
  const walk = (x: unknown, y: unknown, p: string) => {
    if (out.length >= max || JSON.stringify(x) === JSON.stringify(y)) return
    if (x && y && typeof x === "object" && typeof y === "object" && Array.isArray(x) === Array.isArray(y)) {
      for (const k of [...new Set([...Object.keys(x as object), ...Object.keys(y as object)])])
        walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], p ? `${p}.${k}` : k)
      return
    }
    const clip = (v: unknown) => (v === undefined ? undefined : typeof v === "string" ? (v.length > 300 ? v.slice(0, 300) + "…" : v) : JSON.stringify(v).length > 300 ? JSON.stringify(v).slice(0, 300) + "…" : v)
    out.push({ path: p || "（整体）", before: clip(x), after: clip(y) })
  }
  walk(a, b, base)
  return out
}

export class DsHttpError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

/** Fields of a Pixso link the management page knows (same set as alpha's cleanMappings). */
const PIXSO_FIELDS = ["url", "fileKey", "nodeId", "componentKey", "designName", "library", "nodeType", "width", "height", "variantCount", "variants", "previewUrl", "readAt"] as const
export const pickPixso = (m: Record<string, unknown>): PixsoMapping =>
  Object.fromEntries(PIXSO_FIELDS.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])) as PixsoMapping
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function run(command: string, args: string[]) {
  return new Promise<string>((done, fail) =>
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, timeout: 300_000 }, (error, stdout, stderr) =>
      error ? fail(new Error(`${stderr || stdout || error.message}`.trim().slice(-2000))) : done(stdout),
    ),
  )
}
const fileHash = (p: string) => (existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16) : "")

// ---------------------------------------------------------------- toolkit install / load
/** Copy the bundled toolkit (resources/design-system-kit/v2) to <config>/ds-kit/ when it changed; the plugin loads it from there. */
/** How to run the toolkit CLI (Octo's Electron as Node), written to <config>/ds-kit/mcp.json for the agent side (builtin MCP). */
export type KitRuntime = { command: string[]; environment?: Record<string, string> }

export async function installKit(configDir: string, resourcesKit: string, log: Logger, runtime?: KitRuntime) {
  const from = join(resourcesKit, "v2")
  const to = join(configDir, "ds-kit")
  if (!existsSync(join(from, "ds-kit-lib.mjs"))) throw new Error(`缺少工具包：${from}`)
  const writeRuntime = async () => {
    if (!runtime) return
    await writeFile(join(to, "mcp.json"), JSON.stringify({ command: [...runtime.command, join(to, "ds-kit.mjs")], environment: runtime.environment ?? {}, store: join(configDir, "ds-store") }, null, 2) + "\n")
  }
  const same = (f: string) => fileHash(join(from, f)) === fileHash(join(to, f))
  if (same("ds-kit-lib.mjs") && same("ds-kit.mjs")) { await writeRuntime(); return to }
  const staged = `${to}.installing`
  await rm(staged, { recursive: true, force: true })
  await cp(from, staged, { recursive: true })
  for (const keep of ["site-shell", "replaced"]) if (existsSync(join(to, keep))) await cp(join(to, keep), join(staged, keep), { recursive: true })
  await rm(join(staged, "site-shell"), { recursive: true, force: true }) // shells are rebuilt with the new kit
  await rm(to, { recursive: true, force: true })
  await rename(staged, to)
  await writeRuntime()
  log.log("[dsm] 工具包已安装", to)
  return to
}
export async function loadKit(kitHome: string): Promise<Kit> {
  return (await import(/* @vite-ignore */ pathToFileURL(join(kitHome, "ds-kit-lib.mjs")).href)) as Kit
}

// ---------------------------------------------------------------- the adapter
export class DesignSystemStore {
  readonly store: KitStore
  constructor(
    readonly kit: Kit,
    readonly configDir: string,
    readonly resourcesKit: string,
    readonly log: Logger,
    render?: (source: RenderSource) => Promise<RenderIssue[]>,
    // 内网迁移：后台服务按请求建实例——by 记操作人工号，canManage 按工号判断，不往本机 skill 目录装包
    readonly opts: { by?: string; canManage?: (id?: string) => boolean; installSkills?: boolean } = {},
  ) {
    this.store = new kit.Store(join(configDir, "ds-store"), "octo", opts.by ?? "octo-desktop", { render })
  }

  private kitHome = () => join(this.configDir, "ds-kit")
  private legacyWork = (id: string) => join(this.configDir, "ds-workspace", id, "work")
  private legacyMeta = (id: string) => {
    try { return JSON.parse(readFileSync(join(this.configDir, "ds-workspace", id, "workspace.json"), "utf8")) as { author?: string; cover?: string } } catch { return {} }
  }
  /** Same rule as the toolkit (ds-kit/permissions.json; missing = current user is a super admin). */
  /** Same rule as the toolkit (permissions.json + the back office's per-system admins). */
  canManage(id?: string) {
    return this.opts.canManage ? this.opts.canManage(id) : this.kit.canManage(this.store.root, id)
  }
  private needManage(id: string) {
    if (!this.canManage(id)) throw new DsHttpError("只有设计系统管理员能编辑、确认和发布", 403)
  }
  ids() {
    return Object.keys(this.store.registry().systems)
  }
  has(id: string) {
    return /^[a-z][a-z0-9-]*$/.test(id) && !!this.store.registry().systems[id]
  }
  private need(id: string) {
    if (!this.has(id)) throw new DsHttpError("找不到这个设计系统", 404)
  }
  private components(id: string) {
    return this.kit.loadSource(this.store.sourceDir(id)).components.map((c) => c.data)
  }

  /** Draft links keyed like the site (`<分类>/<组件 id>`, the folder of its spec.json). */
  private draftMappings(id: string): Mappings {
    return Object.fromEntries(this.components(id).filter((c) => c.design?.pixso).map((c) => [`${c.category}/${c.id}`, pickPixso(c.design!.pixso!)]))
  }
  private releaseMappings(id: string, rid: string): Mappings {
    const dir = join(this.store.root, id, "releases", rid)
    try {
      const raw = JSON.parse(readFileSync(join(dir, "agent", "mappings.json"), "utf8")) as Record<string, Record<string, unknown>>
      const index = JSON.parse(readFileSync(join(dir, "site", "components", "index.json"), "utf8")) as { items: string[] }
      const catOf = new Map(index.items.map((p) => { const [cat, cid] = p.split("/"); return [cid, cat] }))
      return Object.fromEntries(Object.entries(raw).map(([cid, m]) => [`${catOf.get(cid) ?? ""}/${cid}`, pickPixso(m)]))
    } catch {
      return {}
    }
  }

  async state(id: string) {
    this.need(id)
    const reg = this.store.registry().systems[id]
    const cur = this.store.pointer(id)?.current
    const meta = this.legacyMeta(id)
    return {
      id,
      name: reg.name,
      author: meta.author,
      revision: this.store.draft(id).revision,
      version: cur ? this.store.release(id, cur).version : undefined,
      nextVersion: this.store.nextVersion(id),
      releases: this.store.releaseIds(id).map((rid) => {
        const r = this.store.release(id, rid)
        return { releaseId: rid, current: rid === cur, version: r.version, note: r.note, at: Date.parse(r.publishedAt), by: (r as { publishedBy?: string }).publishedBy, mappings: Object.keys(this.releaseMappings(id, rid)).length, changes: (r.changes ?? []).map(changeView) }
      }),
      changes: this.store.changesSince(id).map(changeView),
      // 草稿与当前版本的内容不同（包括回滚到旧版本之后）
      unpublished: this.store.listSystems().find((x) => x.id === id)?.unpublished ?? false,
      mappings: this.draftMappings(id),
      publishedMappings: cur ? this.releaseMappings(id, cur) : {},
      canManage: this.canManage(id),
      pending: this.canManage(id) ? this.pendingView(id) : [],
    }
  }

  /** Pending proposals with what they would change (field paths, before / after). */
  private pendingView(id: string) {
    return this.store.pendingList(id).map((p) => {
      let before: unknown
      try {
        before = p.kind === "token" ? this.store.getSource(id, "tokens").content.tokens[p.key] : this.store.getSource(id, p.kind, p.key).content
      } catch { before = undefined }
      const c = p.content as { name?: string; enName?: string } | null
      const name = p.kind === "component" || p.kind === "pattern" ? [c?.name, c?.enName].filter(Boolean).join(" ") || p.key : p.key
      return { id: p.id, by: p.by, at: p.at, kind: p.kind, key: p.key, name, summary: p.summary, isNew: before === undefined, changes: typeof p.content === "string" || typeof before === "string" ? [{ path: "文本", before, after: p.content }] : diffPaths(before, p.content) }
    })
  }

  // ---------------------------------------------------------------- W10 form editing
  /**
   * 组件实际用到的样式（只读展示）：组件自己的规则 + 公共样式里、选择器的类名在它某个组合里都出现的规则。
   * 每条声明给出引用的 Token 和最终值；公共规则另列出还有哪些组件也用到。
   */
  private componentStyles(src: RenderSource, resolve: (token: string) => string) {
    type Rule = { selector: string; declarations: { prop: string; value: string }[] }
    const base = ((src as unknown as { styles?: { rules?: Rule[] } }).styles?.rules ?? []).filter((r) => r.declarations.length)
    const clsOf = (sel: string) => [...new Set([...sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]))]
    const comps = src.components.map((x) => x.data as KitComponent & { styles?: { rules: Rule[] } })
    const classes = new Map(comps.map((c) => [c.id, (() => { try { return this.kit.renderCombos(c, { attrs: false }).map((x) => new Set([...x.html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)))) } catch { return [] } })()]))
    const usesRule = (cid: string, r: Rule) => { const sels = r.selector.split(",").map(clsOf).filter((x) => x.length); return sels.length > 0 && (classes.get(cid) ?? []).some((have) => sels.some((cl) => cl.every((k) => have.has(k)))) }
    const decls = (r: Rule) => r.declarations.map((d) => {
      const tok = /^var\(--([\w-]+)\)$/.exec(d.value.trim())?.[1]
      let resolved = d.value
      try { resolved = d.value.replace(/var\(--([\w-]+)\)/g, (_m, n: string) => resolve(n) || `var(--${n})`) } catch {}
      return { prop: d.prop, value: d.value, token: tok ?? null, tokens: [...new Set([...d.value.matchAll(/var\(--([\w-]+)\)/g)].map((m) => m[1]))], resolved }
    })
    const usersOf = new Map(base.map((r) => [r, comps.filter((c) => usesRule(c.id, r)).map((c) => c.name)]))
    return new Map(comps.map((c) => [c.id, {
      own: (c.styles?.rules ?? []).filter((r) => r.declarations.length).map((r) => ({ selector: r.selector, declarations: decls(r) })),
      // 越专属这个组件的越靠前（.btn.primary 在 svg.i 这类通用规则前面）
      shared: base.filter((r) => usesRule(c.id, r)).map((r) => ({ selector: r.selector, declarations: decls(r), alsoUsedBy: usersOf.get(r)!.filter((n) => n !== c.name) })).sort((a, b) => a.alsoUsedBy.length - b.alsoUsedBy.length),
    }]))
  }

  /** Draft data for the site's forms: tokens (value, reference, resolved, usage) and components (style declarations, docs, Pixso). */
  draftData(id: string) {
    this.need(id)
    const src = this.kit.loadSource(this.store.sourceDir(id)) as unknown as {
      tokens: { groups: { id: string; label: string; category: string; order: number }[]; tokens: Record<string, { $type: string; $value: unknown; description?: string; group: string; tier: string }> }
      components: { data: KitComponent & { styles: { rules: { selector: string; declarations: { prop: string; value: string }[] }[] }; docs: { summary: string; use: string[]; dont?: string[] }; props: { key: string; label: string; values: { value: string; label: string }[] }[] } }[]
    }
    const usage = new Map<string, { components: Set<string>; tokens: Set<string> }>()
    const use = (n: string) => usage.get(n) ?? (usage.set(n, { components: new Set(), tokens: new Set() }), usage.get(n)!)
    for (const c of src.components) for (const r of c.data.styles.rules) for (const d of r.declarations) for (const m of d.value.matchAll(/var\(--([\w-]+)\)/g)) use(m[1]).components.add(c.data.id)
    for (const [n, t] of Object.entries(src.tokens.tokens)) for (const m of JSON.stringify(t.$value).matchAll(/\{([a-z][a-z0-9-]*)\}/g)) use(m[1]).tokens.add(n)
    const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v))
    const styles = this.componentStyles(src as unknown as RenderSource, (n) => show(this.kit.resolveToken(src.tokens.tokens, n)))
    return {
      revision: this.store.draft(id).revision,
      aliases: (src.tokens as { aliases?: Record<string, { to: string; until: string }> }).aliases ?? {},
      groups: [...src.tokens.groups].sort((a, b) => a.order - b.order),
      tokens: Object.fromEntries(Object.entries(src.tokens.tokens).map(([n, t]) => {
        const ref = typeof t.$value === "string" ? /^\{([a-z][a-z0-9-]*)\}$/.exec(t.$value)?.[1] : undefined
        const u = usage.get(n)
        return [n, { type: t.$type, value: show(t.$value), ref: ref ?? null, resolved: show(this.kit.resolveToken(src.tokens.tokens, n)), description: t.description ?? "", group: t.group, tier: t.tier, usedBy: { components: u?.components.size ?? 0, tokens: u?.tokens.size ?? 0 } }]
      })),
      components: Object.fromEntries(src.components.map(({ data: c }) => [`${c.category}/${c.id}`, {
        id: c.id, name: c.name, enName: c.enName,
        declarations: c.styles.rules.flatMap((r, ri) => r.declarations.map((d, di) => ({ ri, di, selector: r.selector, prop: d.prop, value: d.value, token: /^var\(--([\w-]+)\)$/.exec(d.value)?.[1] ?? null }))),
        docs: { summary: c.docs.summary, use: c.docs.use, dont: c.docs.dont ?? [] },
        status: (c as { status?: string }).status ?? "stable",
        rootClass: /^\.([A-Za-z_][\w-]*)/.exec(c.styles.rules[0]?.selector.trim() ?? "")?.[1] ?? null,
        styles: styles.get(c.id) ?? { own: [], shared: [] },
        aliases: (c as { aliases?: unknown[] }).aliases ?? [],
        deprecationPublished: (c as { status?: string }).status === "deprecated" && this.store.deprecationPublished(id, c.id),
      }])),
    }
  }

  /**
   * Save the site's form edits as one batch: token edits, component style values and docs, Pixso links.
   * tokens: { name: { value?: string; ref?: string; description?: string } }; components: { key: { decls?: [{ ri, di, value }], docs?: {...} } }
   */
  async saveEdits(id: string, input: { expectedRevision?: number; mappings?: Mappings; tokens?: Record<string, { value?: string; ref?: string; description?: string }>; components?: Record<string, { decls?: { ri: number; di: number; value: string }[]; docs?: { summary?: string; use?: string[]; dont?: string[] } }> }) {
    this.need(id)
    this.needManage(id)
    const rev = this.store.draft(id).revision
    if (input.expectedRevision !== rev) throw new DsHttpError("设计系统已在别处修改，请刷新后再编辑", 409)
    const edits: { kind: string; key?: string; content: unknown; summary?: string }[] = []
    const tokenNames = Object.keys(input.tokens ?? {})
    if (tokenNames.length) {
      const doc = this.store.getSource(id, "tokens").content
      for (const n of tokenNames) {
        const e = input.tokens![n]
        if (!doc.tokens[n]) throw new DsHttpError(`没有 Token ${n}`, 404)
        if (e.ref) doc.tokens[n].$value = `{${e.ref}}`
        else if (e.value !== undefined) {
          // 复合值（阴影、字体等）在表单里写成 JSON
          const v = e.value.trim()
          if (/^[[{]/.test(v)) {
            try { doc.tokens[n].$value = JSON.parse(v) } catch { throw new DsHttpError(`Token ${n} 的值不是有效的 JSON`, 400) }
          } else doc.tokens[n].$value = v
        }
        if (e.description !== undefined) doc.tokens[n].description = e.description
      }
      edits.push({ kind: "tokens", content: doc, summary: `修改 Token：${tokenNames.join("、")}` })
    }
    const byKey = new Map(this.components(id).map((c) => [`${c.category}/${c.id}`, c]))
    const before = this.draftMappings(id)
    const keys = new Set([...Object.keys(input.components ?? {}), ...[...new Set([...Object.keys(before), ...Object.keys(input.mappings ?? before)])].filter((k) => input.mappings && !same(before[k], input.mappings[k]))])
    for (const key of [...keys].sort()) {
      const comp = byKey.get(key)
      if (!comp) throw new DsHttpError(`没有组件 ${key}`, 404)
      const content = structuredClone(comp) as KitComponent & { styles: { rules: { declarations: { value: string }[] }[] }; docs: Record<string, unknown> }
      const what: string[] = []
      const e = input.components?.[key]
      for (const d of e?.decls ?? []) {
        const decl = content.styles.rules[d.ri]?.declarations[d.di]
        if (!decl) throw new DsHttpError(`${comp.name}：样式参数位置不存在`, 400)
        decl.value = d.value
      }
      if (e?.decls?.length) what.push(`${e.decls.length} 处样式`)
      if (e?.docs) { content.docs = { ...content.docs, ...e.docs }; what.push("文案") }
      if (input.mappings && !same(before[key], input.mappings[key])) {
        const next = input.mappings[key]
        const keepIdentity = comp.design?.pixso?.identityClass
        if (next) content.design = { ...(content.design ?? {}), pixso: { ...pickPixso(next), ...(keepIdentity ? { identityClass: keepIdentity } : {}), linkedAt: new Date().toISOString() } }
        else if (content.design) { const { pixso: _drop, ...rest } = content.design; content.design = rest }
        what.push(next ? "Pixso 关联" : "解除 Pixso 关联")
      }
      edits.push({ kind: "component", key: comp.id, content, summary: `修改组件 ${comp.name} ${comp.enName}：${what.join("、")}` })
    }
    if (!edits.length) return this.state(id)
    const r = await this.store.putBatch(id, edits, rev).catch((err: Error & { code?: string }) => {
      if (err.code === "REVISION_CONFLICT") throw new DsHttpError(err.message, 409)
      throw err
    })
    if (!r.written) throw new DsHttpError(`没有保存，以下问题需要先改：${r.errors.slice(0, 5).map((x) => x.message).join("；")}`, 422)
    await this.store.preview(id).catch((err: Error) => this.log.warn("[dsm] 试构建失败", id, err.message))
    return this.state(id)
  }

  /** W11 rename / deprecate / delete: structural changes, written right away (one revision each), then the preview is rebuilt. */
  async structural(id: string, input: { op: "rename-token" | "rename-class" | "status" | "delete"; expectedRevision: number; from?: string; to?: string; component?: string; status?: "deprecated" | "stable" }) {
    this.need(id)
    this.needManage(id)
    const rev = input.expectedRevision
    const need = (v: string | undefined, what: string) => { if (!v?.trim()) throw new DsHttpError(`缺少${what}`, 400); return v.trim() }
    const run = () => {
      if (input.op === "rename-token") return this.store.renameToken(id, need(input.from, "旧名"), need(input.to, "新名"), rev)
      if (input.op === "rename-class") return this.store.renameComponentClass(id, need(input.component, "组件"), need(input.from, "旧类名"), need(input.to, "新类名"), rev)
      if (input.op === "status") return this.store.setComponentStatus(id, need(input.component, "组件"), input.status === "stable" ? "stable" : "deprecated", rev)
      if (input.op === "delete") return this.store.deleteComponent(id, need(input.component, "组件"), rev)
      throw new DsHttpError("不支持的操作", 400)
    }
    const r = await run().catch((err: Error & { code?: string; status?: number }) => {
      if (err.code === "REVISION_CONFLICT") throw new DsHttpError("设计系统已在别处修改，请刷新后再改", 409)
      if (err.code === "NOT_FOUND") throw new DsHttpError(err.message, 404)
      if (err.code && ["ID_DUPLICATE", "ID_FORMAT", "DELETE_NEEDS_DEPRECATE", "DELETE_IN_USE"].includes(err.code)) throw new DsHttpError(err.message, err.code === "ID_FORMAT" ? 400 : 409)
      throw err
    })
    if (!r.written && r.errors?.length) throw new DsHttpError(`没有保存，以下问题需要先改：${r.errors.slice(0, 5).map((x) => x.message).join("；")}`, 422)
    await this.store.preview(id).catch((err: Error) => this.log.warn("[dsm] 试构建失败", id, err.message))
    return this.state(id)
  }

  async rollback(id: string, releaseId: string) {
    this.need(id)
    this.needManage(id)
    await this.store.rollback(id, releaseId)
    await this.syncSkill(id)
    return this.state(id)
  }

  /**
   * 待确认修改的设计师视图：改前 / 改后的预览页（不带切换条，由网站统一切换）、逐个组合对比出的「新增 / 外观变化 / 不变」、
   * 用大白话写的改动清单、说明文字前后、技术细节（逐字段）。
   */
  pendingPreview(id: string, pid: string) {
    this.need(id)
    this.needManage(id)
    const p = this.store.pendingList(id).find((x) => x.id === pid)
    if (!p) throw new DsHttpError("这条待确认的修改已经不在了，刷新后再看", 404)
    type Comp = KitComponent & { props: { key: string; label: string; values: { value: string; label: string }[] }[]; states: { key: string; label: string; values: { value: string; label: string }[] }; docs?: { summary?: string; use?: string[]; dont?: string[] }; styles?: { rules: { selector: string; declarations: { prop: string; value: string }[] }[] }; template?: string; status?: string }
    type Src = RenderSource & { tokens: { tokens: Record<string, { $type?: string; $value: unknown; description?: string }> }; patterns?: { data: { id: string; name: string } }[] }
    const src = this.kit.loadSource(this.store.sourceDir(id)) as Src
    const view = this.pendingView(id).find((x) => x.id === pid)!
    const head = { id: p.id, kind: p.kind, key: p.key, summary: p.summary, by: p.by, at: Date.parse(p.at), isNew: view.isNew, changes: view.changes, method: /agent/i.test(p.by) ? "Agent 编辑（管理会话）" : p.by }
    const show = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v))

    if (p.kind === "component") {
      const before = src.components.find((c) => c.data.id === p.key)?.data as Comp | undefined
      const after = p.content as Comp
      const srcAfter = { ...src, components: before ? src.components.map((c) => (c.data.id === p.key ? { ...c, data: after } : c)) : [...src.components, { file: "", data: after }] } as Src
      const html = (c: Comp | undefined) => new Map(c ? this.kit.renderCombos(c, { attrs: false }).map((x) => [x.key, x]) : [])
      const a = html(before), b = html(after)
      const combos = [...b.values()].map((x) => ({ key: x.key, labels: x.labels, status: !a.has(x.key) ? "new" : a.get(x.key)!.html === x.html ? "same" : "changed" }))
      const removed = [...a.values()].filter((x) => !b.has(x.key)).map((x) => ({ key: x.key, labels: x.labels }))
      const count = (k: string) => combos.filter((c) => c.status === k).length
      const notes: string[] = []
      if (!before) notes.push(`新增组件「${after.name} ${after.enName}」`)
      else {
        if (before.name !== after.name || before.enName !== after.enName) notes.push(`名称：${before.name} ${before.enName} → ${after.name} ${after.enName}`)
        for (const ax of after.props) {
          const old = before.props.find((x) => x.key === ax.key)
          if (!old) { notes.push(`新增维度「${ax.label}」：${ax.values.map((v) => v.label).join("、")}`); continue }
          const add = ax.values.filter((v) => !old.values.some((o) => o.value === v.value))
          const del = old.values.filter((v) => !ax.values.some((o) => o.value === v.value))
          if (add.length) notes.push(`${ax.label}新增：${add.map((v) => v.label).join("、")}`)
          if (del.length) notes.push(`${ax.label}删除：${del.map((v) => v.label).join("、")}`)
        }
        for (const ax of before.props) if (!after.props.some((x) => x.key === ax.key)) notes.push(`删除维度「${ax.label}」`)
        const sAdd = after.states.values.filter((v) => !before.states.values.some((o) => o.value === v.value))
        const sDel = before.states.values.filter((v) => !after.states.values.some((o) => o.value === v.value))
        if (sAdd.length) notes.push(`${after.states.label}新增：${sAdd.map((v) => v.label).join("、")}`)
        if (sDel.length) notes.push(`${before.states.label}删除：${sDel.map((v) => v.label).join("、")}`)
        const decl = (c: Comp) => (c.styles?.rules ?? []).flatMap((r) => r.declarations.map((d) => `${r.selector}|${d.prop}|${d.value}`))
        const da = new Set(decl(before)), db = new Set(decl(after))
        const styleDiff = [...db].filter((x) => !da.has(x)).length + [...da].filter((x) => !db.has(x)).length
        if (styleDiff) notes.push(`样式参数有 ${styleDiff} 处调整`)
        if (before.template !== after.template) notes.push("组件结构（模板）有调整")
        const docField = { summary: "简介", use: "适用场景", dont: "禁止用法" } as const
        const docsChanged = (Object.keys(docField) as (keyof typeof docField)[]).filter((k) => JSON.stringify(before.docs?.[k] ?? "") !== JSON.stringify(after.docs?.[k] ?? "")).map((k) => docField[k])
        if (docsChanged.length) notes.push(`用法说明修改：${docsChanged.join("、")}`)
        if (JSON.stringify(before.design?.pixso ?? null) !== JSON.stringify(after.design?.pixso ?? null)) notes.push(after.design?.pixso ? "Pixso 设计组件关联有变化" : "解除 Pixso 设计组件关联")
        if (before.status !== after.status) notes.push(after.status === "deprecated" ? "停用组件" : "恢复使用")
      }
      if (count("new")) notes.push(`新增 ${count("new")} 个组合`)
      if (removed.length) notes.push(`删除 ${removed.length} 个组合`)
      const axes = [...after.props.map((x) => ({ key: x.key, label: x.label, values: x.values })), { key: after.states.key, label: after.states.label, values: after.states.values }]
      const first = combos.find((c) => c.status !== "same") ?? combos[0]
      // 一句话总结：新增 / 删除了什么 + 现有组合外观是否变化
      const parts: string[] = []
      if (!before) parts.push(`新增组件「${after.name}」，共 ${b.size} 个组合`)
      else {
        const quote = (xs: { label: string }[]) => xs.map((v) => `「${v.label}」`).join("")
        for (const ax of after.props) {
          const old = before.props.find((x) => x.key === ax.key)
          const add = old ? ax.values.filter((v) => !old.values.some((o) => o.value === v.value)) : ax.values
          const del = old ? old.values.filter((v) => !ax.values.some((o) => o.value === v.value)) : []
          if (add.length) parts.push(`新增${ax.label}${quote(add)}`)
          if (del.length) parts.push(`删除${ax.label}${quote(del)}`)
        }
        const sAdd = after.states.values.filter((v) => !before.states.values.some((o) => o.value === v.value))
        if (sAdd.length) parts.push(`新增${after.states.label}${quote(sAdd)}`)
        if (count("new") && parts.length) parts[parts.length - 1] += `（${count("new")} 个组合）`
        else if (count("new")) parts.push(`新增 ${count("new")} 个组合`)
        if (notes.some((n) => n.startsWith("用法说明"))) parts.push("更新用法说明")
        if (notes.some((n) => n.startsWith("Pixso") || n.startsWith("解除 Pixso"))) parts.push("更新 Pixso 关联")
        if (!parts.length && notes.some((n) => n.startsWith("样式") || n.startsWith("组件结构"))) parts.push("调整样式")
      }
      const v = { total: a.size, changed: count("changed"), removed: removed.length }
      const tail = !a.size ? "" : v.changed || v.removed ? `${v.changed ? `${v.changed} 个现有组合外观变化` : ""}${v.changed && v.removed ? "，" : ""}${v.removed ? `删除 ${v.removed} 个组合` : ""}` : `现有 ${a.size} 个组合外观不变`
      const headline = [parts.join("，"), tail].filter(Boolean).join("；")
      const keysOf = (st: string) => combos.filter((c) => c.status === st).map((c) => c.key)
      const added = keysOf("new"), changed = keysOf("changed")
      return {
        ...head,
        name: after.name, enName: after.enName, category: after.category, headline,
        verdict: { total: a.size, same: count("same"), changed: count("changed"), added: count("new"), removed: removed.length },
        notes, combos, removed,
        gallery: {
          added: added.length ? this.kit.componentGalleryHtml(after, srcAfter, added) : null,
          changedBefore: changed.length && before ? this.kit.componentGalleryHtml(before, src, changed) : null,
          changedAfter: changed.length ? this.kit.componentGalleryHtml(after, srcAfter, changed) : null,
          removed: removed.length && before ? this.kit.componentGalleryHtml(before, src, removed.map((x) => x.key)) : null,
          // 外观没有变化（只改了说明、关联等）时，展示组件默认的样子
          plain: !added.length && !changed.length && !removed.length ? this.kit.componentGalleryHtml(after, srcAfter, [first?.key ?? ""]) : null,
        },
        docs: { before: before?.docs ?? null, after: after.docs ?? null },
        json: JSON.stringify(after, null, 2),
      }
    }

    if (p.kind === "token") {
      const tokens = src.tokens.tokens
      const before = tokens[p.key]
      const afterTokens = structuredClone(tokens)
      if (p.content === null) delete afterTokens[p.key]
      else afterTokens[p.key] = p.content as (typeof tokens)[string]
      const srcAfter = { ...src, tokens: { ...src.tokens, tokens: afterTokens } } as Src
      const resolved = (t: Record<string, unknown>, n: string) => { try { return show(this.kit.resolveToken(t, n)) } catch { return "" } }
      // 直接或经由其他 Token 引用它的，都算受影响
      const names = new Set([p.key])
      for (let grew = true; grew; ) { grew = false; for (const [n, t] of Object.entries(afterTokens)) if (!names.has(n) && [...JSON.stringify(t.$value).matchAll(/\{([a-z][a-z0-9-]*)\}/g)].some((m) => names.has(m[1]))) { names.add(n); grew = true } }
      // 哪些组件、哪个组合真的用到它：组件自己的样式 + 公共样式里引用它的规则，按选择器里的类名对照每个组合渲染出的类名
      const refs = (v: string) => [...v.matchAll(/var\(--([\w-]+)\)/g)].some((m) => names.has(m[1]))
      type Rule = { selector: string; declarations: { prop: string; value: string }[] }
      const baseRules = ((src as unknown as { styles?: { rules?: Rule[] } }).styles?.rules ?? []).filter((r) => r.declarations.some((d) => refs(d.value)))
      const clsOf = (sel: string) => [...new Set([...sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]))]
      const scored = src.components.map((x) => {
        const c = x.data as Comp
        const rules = [...baseRules, ...(c.styles?.rules ?? []).filter((r) => r.declarations.some((d) => refs(d.value)))].map((r) => r.selector.split(",").map(clsOf))
        let best = { key: "", score: 0 }
        for (const combo of this.kit.renderCombos(c, { attrs: false })) {
          const have = new Set([...combo.html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)))
          const score = rules.filter((sels) => sels.some((cl) => cl.length > 0 && cl.every((k) => have.has(k)))).length + (refs(combo.html) ? 1 : 0)
          if (score > best.score) best = { key: combo.key, score }
        }
        return { c, ...best }
      }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
      const used = scored.map((x) => x.c)
      const notes = [p.content === null ? `删除 Token ${p.key}` : before ? `${p.key}：${resolved(tokens, p.key)} → ${resolved(afterTokens, p.key)}` : `新增 Token ${p.key}：${resolved(afterTokens, p.key)}`]
      if (before && p.content && (before.description ?? "") !== ((p.content as { description?: string }).description ?? "")) notes.push("说明文字有修改")
      notes.push(used.length ? `影响 ${used.length} 个组件：${used.slice(0, 8).map((c) => c.name).join("、")}${used.length > 8 ? " 等" : ""}` : "目前没有组件用到它")
      const groupLabel = (src.tokens as unknown as { groups?: { id: string; label: string }[] }).groups?.find((g) => g.id === ((p.content as { group?: string } | null)?.group ?? (before as { group?: string } | undefined)?.group))?.label
      return {
        ...head,
        name: p.key,
        category: groupLabel ?? "",
        headline: `${notes[0]}；${used.length ? `影响 ${used.length} 个组件` : "目前没有组件用到它"}`,
        json: JSON.stringify(p.content, null, 2),
        token: { type: (p.content as { $type?: string } | null)?.$type ?? before?.$type ?? "", before: before ? { value: show(before.$value), resolved: resolved(tokens, p.key) } : null, after: p.content === null ? null : { value: show((p.content as { $value: unknown }).$value), resolved: resolved(afterTokens, p.key) }, description: (p.content as { description?: string } | null)?.description ?? before?.description ?? "" },
        notes,
        affected: scored.slice(0, 6).map(({ c, key }) => ({ id: c.id, name: c.name, enName: c.enName, show: key, before: this.kit.componentPreviewHtml(c, src, { bare: true }), after: this.kit.componentPreviewHtml(c, srcAfter, { bare: true }) })),
        affectedTotal: used.length,
      }
    }

    if (p.kind === "pattern") {
      const before = src.patterns?.find((x) => x.data.id === p.key)?.data
      const srcAfter = { ...src, patterns: before ? src.patterns!.map((x) => (x.data.id === p.key ? { ...x, data: p.content } : x)) : [...(src.patterns ?? []), { data: p.content }] } as Src
      return { ...head, name: (p.content as { name?: string }).name ?? p.key, headline: before ? "页面骨架有调整" : "新增页面骨架", json: JSON.stringify(p.content, null, 2), notes: [before ? "页面骨架有调整" : "新增页面骨架"], before: before ? this.kit.patternPreviewHtml(before, src) : null, after: this.kit.patternPreviewHtml(p.content, srcAfter) }
    }

    // 文字规范：Markdown 前后
    let before = ""
    try { before = show(this.store.getSource(id, "guide", p.key).content) } catch {}
    return { ...head, name: p.key, headline: before ? "规范文字有修改" : "新增规范文字", json: show(p.content), notes: [before ? "规范文字有修改" : "新增规范文字"], text: { before, after: show(p.content) } }
  }

  async acceptPending(id: string, pid: string) {
    this.need(id)
    this.needManage(id)
    const r = await this.store.acceptPending(id, pid).catch((e: Error & { code?: string }) => {
      if (e.code === "REVISION_CONFLICT") throw new DsHttpError(e.message, 409)
      throw e
    })
    if (!r.written) throw new DsHttpError(`没有写入：${r.errors.map((e) => e.message).join("；")}`, 422)
    await this.store.preview(id).catch((e: Error) => this.log.warn("[dsm] 试构建失败", id, e.message))
    return this.state(id)
  }
  async rejectPending(id: string, pid: string) {
    this.need(id)
    this.needManage(id)
    await this.store.rejectPending(id, pid)
    return this.state(id)
  }

  /** Write changed Pixso links into the components (one validated write each), then rebuild the draft preview. */
  async saveDraft(id: string, input: { mappings: Mappings; expectedRevision?: number }) {
    this.need(id)
    this.needManage(id)
    let rev = this.store.draft(id).revision
    if (input.expectedRevision !== rev) throw new DsHttpError("设计系统已在别处修改，请刷新后再编辑", 409)
    const before = this.draftMappings(id)
    const byKey = new Map(this.components(id).map((c) => [`${c.category}/${c.id}`, c]))
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(input.mappings)])].sort()) {
      const next = input.mappings[key]
      if (same(before[key], next)) continue
      const comp = byKey.get(key)
      if (!comp) throw new DsHttpError(`没有组件 ${key}`, 404)
      const content = structuredClone(comp)
      const keepIdentity = comp.design?.pixso?.identityClass
      if (next) content.design = { ...(content.design ?? {}), pixso: { ...pickPixso(next), ...(keepIdentity ? { identityClass: keepIdentity } : {}), linkedAt: new Date().toISOString() } }
      else if (content.design) { const { pixso: _drop, ...rest } = content.design; content.design = rest }
      const r = await this.store.putSource(id, "component", comp.id, content, rev, `${next ? (before[key] ? "更换" : "新增") : "解除"} Pixso 关联：${comp.name} ${comp.enName}`)
      if (!r.written) throw new DsHttpError(`「${comp.name}」没有保存：${r.errors.map((e) => e.message).join("；")}`, 422)
      rev = r.revision
    }
    await this.store.preview(id).catch((e: Error) => this.log.warn("[dsm] 试构建失败", id, e.message))
    return this.state(id)
  }

  async publish(id: string, input: { note?: string; expectedRevision?: number }) {
    this.need(id)
    this.needManage(id)
    if (input.expectedRevision !== this.store.draft(id).revision) throw new DsHttpError("草稿已在别处修改，请刷新后再发布", 409)
    const steps: string[] = []
    try {
      // 管理页没有修改时也允许「重新发布」（用当前工具包重新生成 Agent 包），和改接前一致
      const r = await this.store.publish(id, { note: input.note?.trim().slice(0, 200) || "管理员发布", allowUnchanged: true })
      const m = this.store.release(id, r.releaseId)
      steps.push(`✓ 已从草稿构建 Agent 包和详情页数据（${m.stats?.components ?? "?"} 个组件，${m.stats?.pixsoLinked ?? 0} 个带 Pixso 关联）`)
      steps.push("✓ Agent 包自检通过（组件片段、页面骨架）")
      const dir = await this.syncSkill(id)
      if (dir) steps.push(`✓ 已安装到 Octo：${dir}`)
      steps.push(`✓ 已发布 V${String(r.version).replace(/^(\d+\.\d+)\.0$/, "$1")}。所有选择该设计系统的 Make 会话（包括进行中的）下一次生成页面起使用新版本。`)
      return { steps, state: await this.state(id) }
    } catch (error) {
      const e = error as Error & { code?: string }
      const why =
        e.code === "PUBLISH_UNCHANGED" ? "草稿和当前版本完全相同，不需要发布"
        : e.code === "PUBLISH_INVALID" ? `草稿还有待修复的问题：${e.message}`
        : e.code === "LOCKED" ? "设计系统正被其他进程写入，请稍后再试"
        : e.message
      throw new DsHttpError(`${steps.join("\n")}${steps.length ? "\n" : ""}✗ 发布失败：${why}`, e.code === "PUBLISH_UNCHANGED" ? 409 : e.code?.startsWith("PUBLISH_RENDER_") ? 422 : 500)
    }
  }

  /** Install the current release's Agent package as skill/<skillName>/ (only when it changed). Returns the folder when installed. */
  /** Cover uploaded in the back office (registry cover), or undefined. */
  coverFile(id: string) {
    const c = this.store.registry().systems[id]?.cover
    const f = c && /^cover\.(png|jpg|webp)$/.test(c) ? join(this.store.root, id, c) : ""
    return f && existsSync(f) ? f : undefined
  }

  async syncSkill(id: string) {
    if (this.opts.installSkills === false) return undefined
    const reg = this.store.registry().systems[id]
    const cur = this.store.pointer(id)?.current
    if (!reg || !cur) return undefined
    const skillDir = join(this.configDir, "skill", reg.skillName)
    // 后台停用：卸下 Agent 包（移到 replaced/，内容保留），Make 里就选不到了；重新启用后下一次同步再装回
    if (reg.status === "disabled") {
      if (!existsSync(skillDir)) return undefined
      const keep = join(this.kitHome(), "replaced")
      await mkdir(keep, { recursive: true })
      await rename(skillDir, join(keep, `${reg.skillName}-disabled-${Date.now()}`))
      this.log.log("[dsm] 已停用，卸下", reg.skillName)
      return skillDir
    }
    const marker = join(skillDir, ".ds-release")
    const want = `${id}/${cur}`
    if (existsSync(marker) && readFileSync(marker, "utf8").trim() === want) return undefined
    const staged = `${skillDir}.publishing`
    await rm(staged, { recursive: true, force: true })
    await cp(join(this.store.root, id, "releases", cur, "agent"), staged, { recursive: true })
    await writeFile(join(staged, ".ds-release"), want + "\n")
    if (existsSync(skillDir)) {
      const keep = join(this.kitHome(), "replaced")
      await mkdir(keep, { recursive: true })
      await rename(skillDir, join(keep, `${reg.skillName}-${Date.now()}`))
    }
    await rename(staged, skillDir)
    this.log.log("[dsm] 已安装", reg.skillName, want)
    return skillDir
  }
  async syncSkills() {
    const done: string[] = []
    for (const s of this.store.listSystems()) {
      try { if (await this.syncSkill(s.id)) done.push(s.id) } catch (e) { this.log.warn("[dsm] 安装 Agent 包失败", s.id, (e as Error).message) }
    }
    return done
  }

  // ---------------------------------------------------------------- website (v6 shell + draft preview data)
  /** Folder whose data/… the site reads: the draft preview (built on demand). */
  async siteData(id: string) {
    this.need(id)
    const dir = join(this.store.root, id, "preview", "site")
    // 草稿预览是工具包生成的（组件预览页、切换条等）；工具包更新后要重新生成，不然要等下一次改草稿才会换成新样子
    const mark = join(this.store.root, id, "preview", ".kit")
    const kit = fileHash(join(this.kitHome(), "ds-kit-lib.mjs"))
    if (!existsSync(join(dir, "token.json")) || (existsSync(mark) ? readFileSync(mark, "utf8") : "") !== kit) {
      const r = await this.store.preview(id)
      if (r.built) writeFileSync(mark, kit)
      // 试构建失败时把原因告诉页面（否则页面只看到 data/token.json 404，查不到原因）
      else {
        const why = r.buildError ?? (r.errors ?? []).filter((i) => this.kit.REJECT_CODES?.has(i.code)).slice(0, 3).map((i) => `${i.code} ${i.message}`).join("；")
        this.log.warn("[dsm] 草稿试构建失败", id, why)
        if (!existsSync(join(dir, "token.json"))) throw new DsHttpError(`设计系统预览生成失败：${why || "原因未知"}`, 500)
      }
    }
    return dir
  }
  /** v6 site shell (index.html with management mode), generated by s7_site.py for this design system. */
  async siteShell(id: string) {
    this.need(id)
    const assets = ["s7_site.py", "site/site.js", "site/manage.css", "site/extra.css"].map((f) => fileHash(join(this.resourcesKit, f))).join("")
    const out = join(this.kitHome(), "site-shell", id, createHash("sha256").update(assets).digest("hex").slice(0, 12), "index.html")
    if (existsSync(out)) return out
    const src = this.kit.loadSource(this.store.sourceDir(id))
    const legacy = (f: string) => { try { return JSON.parse(readFileSync(join(this.legacyWork(id), "_trace", f), "utf8")) } catch { return {} } }
    const brand = src.tokens?.tokens["color-brand"]?.$value
    const resolveColor = (v: unknown, n = 0): string | undefined => (typeof v === "string" && v.startsWith("{") && n < 5 ? resolveColor(src.tokens?.tokens[v.slice(1, -1)]?.$value, n + 1) : typeof v === "string" ? v : undefined)
    const work = await mkdtemp(join(tmpdir(), "dsm-shell-"))
    try {
      await mkdir(join(work, "_trace"), { recursive: true })
      await mkdir(join(work, "data"), { recursive: true })
      const plan = legacy("plan.json")
      await writeFile(join(work, "_trace", "plan.json"), JSON.stringify({
        name: src.system?.name ?? id,
        componentGroups: [...(src.componentIndex?.categories ?? [])].sort((a, b) => a.order - b.order).map((c) => c.label),
        logoColor: plan.logoColor ?? resolveColor(brand) ?? "#0A59F7",
        typeSample: plan.typeSample ?? `${src.system?.name ?? id} Aa 123`,
      }))
      await writeFile(join(work, "_trace", "inventory.json"), JSON.stringify({ source: legacy("inventory.json").source ?? {} }))
      await run("python3", ["-I", join(this.resourcesKit, "s7_site.py"), work])
      await mkdir(join(out, ".."), { recursive: true })
      await cp(join(work, "index.html"), out)
      return out
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }

  /** Rows for the 设计系统 page list. */
  list(origin: string, token: string) {
    // 后台停用的设计系统在 Octo 里不出现（W13）
    return this.store.listSystems().filter((s) => s.status !== "disabled").map((s) => {
      const meta = this.legacyMeta(s.id)
      const reg = this.store.registry().systems[s.id]
      return {
        id: s.id,
        name: s.name,
        author: reg?.author || meta.author || "",
        description: reg?.description ?? "",
        cover: meta.cover ?? "cover-blue.jpg",
        // 后台上传的封面优先
        coverUrl: reg?.cover && existsSync(join(this.store.root, s.id, reg.cover)) ? `${origin}/ws/${encodeURIComponent(s.id)}/cover?v=${encodeURIComponent(reg.updatedAt ?? "")}` : undefined,
        managed: true,
        version: s.current ? this.store.release(s.id, s.current).version : undefined,
        dirty: s.unpublished,
        linked: this.components(s.id).filter((c) => c.design?.pixso).length,
        siteUrl: `${origin}/ws/${encodeURIComponent(s.id)}/index.html#token=${token}`,
        canManage: this.canManage(s.id),
      }
    })
  }
}

export const readJsonFile = async <T,>(file: string, fallback: T) => readFile(file, "utf8").then((s) => JSON.parse(s) as T, () => fallback)
export const listDir = (dir: string) => (existsSync(dir) ? readdir(dir) : Promise.resolve([] as string[]))
