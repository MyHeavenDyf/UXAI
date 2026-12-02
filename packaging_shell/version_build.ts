import { mkdir, rename, rm } from "node:fs/promises"
import { createWriteStream } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { Readable, Transform } from "node:stream"

const targets = ["win-x64", "mac-x64", "mac-arm64"] as const
type Target = (typeof targets)[number]
type Channel = "prod" | "beta"
type TaskStatus = "pending" | "queued" | "running" | "stopping" | "stopped" | "success" | "failed"
type Task = { target: Target; jobId: string; status: TaskStatus; attempts: number; error?: string }
type ArchiveProgress = {
  stage: "checking" | "downloading" | "archiving" | "finalizing"
  message: string
  target?: Target
  filename?: string
  transferred: number
  total?: number
  completedFiles: number
  updatedAt: string
}
type VersionBuild = {
  id: string
  version: string
  baseBranch: string
  branch: string
  channel: Channel
  status: "building" | "packaging" | "success" | "failed"
  createdAt: string
  finishedAt?: string
  error?: string
  archive?: { name: string; size: number }
  progress?: ArchiveProgress
  tasks: Task[]
}
type WorkerJob = {
  id: string; version: string; channel: Channel; target: Target; status: TaskStatus
  artifacts: { name: string; size: number; filename?: string }[]
}
type WorkerState = { jobs: WorkerJob[]; capabilities?: { versionBuildTasks?: boolean } }
type GitResult = {
  git: { branches: string[] }
  sync?: { remoteCount: number; createdCount: number }
}
type Archive = Transform & {
  file(file: string, options: { name: string }): void
  finalize(): Promise<void>
  abort(): void
}

// 任务默认下载列表和版本 ZIP 共用同一套文件选择逻辑。
export async function selectVersionArtifacts(
  job: Pick<WorkerJob, "target" | "version" | "artifacts">,
  readManifest: (artifact: WorkerJob["artifacts"][number]) => Promise<string>,
) {
  const filename = (artifact: WorkerJob["artifacts"][number]) => artifact.filename || artifact.name
  const manifests = job.artifacts.filter((artifact) => /^latest(?:[-.].*)?\.ya?ml$/i.test(filename(artifact)))
  if (!manifests.length) throw new Error(`${job.target} 缺少 latest 更新 YML 文件`)
  const installers = new Set<string>()
  for (const artifact of manifests) {
    const data = Bun.YAML.parse(await readManifest(artifact)) as {
      version?: unknown; path?: unknown; files?: { url?: unknown }[]
    } | null
    if (!data || String(data.version) !== job.version) throw new Error(`${job.target} 的 ${filename(artifact)} 版本不匹配`)
    const urls = [data.path, ...(Array.isArray(data.files) ? data.files.map((item) => item.url) : [])]
    urls.filter((url): url is string => typeof url === "string").forEach((url) => {
      const name = decodeURIComponent(new URL(url, "https://artifact.invalid/").pathname.split("/").pop() || "")
      if (name.toLowerCase().endsWith(job.target === "win-x64" ? ".exe" : ".dmg")) installers.add(name)
    })
  }
  if (!installers.size) throw new Error(`${job.target} 更新 YML 中未找到匹配的 ${job.target === "win-x64" ? "EXE" : "DMG"} 安装包`)
  return [...manifests, ...[...installers].map((name) => {
    const matches = job.artifacts.filter((artifact) => filename(artifact) === name)
    if (matches.length !== 1) throw new Error(`${job.target} 缺少或重复收集了安装包 ${name}`)
    return matches[0]!
  })]
}

export async function createVersionBuildManager(options: {
  rootDir: string
  artifactsRoot: string
  workers: { target: Target; url: string }[]
  validBranch: (value: unknown) => value is string
  validVersion: (value: unknown) => value is string
}) {
  const root = path.join(options.artifactsRoot, "version-builds")
  const manifest = path.join(root, "records.json")
  const stored: unknown = await Bun.file(manifest).json().catch(() => [])
  const records = (Array.isArray(stored) ? stored : []).filter((record): record is VersionBuild =>
    Boolean(record && typeof record === "object" && /^vb-[a-z0-9-]+$/.test(record.id)
      && options.validVersion(record.version) && options.validBranch(record.baseBranch)
      && options.validBranch(record.branch) && ["beta", "prod"].includes(record.channel)
      && ["building", "packaging", "success", "failed"].includes(record.status)
      && typeof record.createdAt === "string" && Array.isArray(record.tasks) && record.tasks.length === 3
      && targets.every((target) => record.tasks.filter((task: Task) => task.target === target
        && task.jobId === `${record.id}-${target}-${record.channel}`).length === 1)))
  const runtime = {
    busy: false, creating: false, writes: Promise.resolve(),
    assembling: new Set<string>(), progressSavedAt: new Map<string, number>(),
  }
  const seconds = (value: string | undefined, fallback: number) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
  }
  const idleMs = seconds(Bun.env.BUILD_ARCHIVE_IDLE_SECONDS, 120) * 1000
  const archiveMs = seconds(Bun.env.BUILD_ARCHIVE_TIMEOUT_SECONDS, 3600) * 1000
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } })
  const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
  const require = createRequire(path.join(options.rootDir, "packages/desktop/package.json"))
  // 复用桌面项目已有的 archiver 依赖，无需系统安装 zip 或 Python。
  const archiveFactory = () => require("archiver") as (format: string, options: { store: boolean; forceZip64: boolean }) => Archive
  const save = () => {
    const snapshot = JSON.stringify(records, null, 2)
    runtime.writes = runtime.writes.catch(() => {}).then(async () => {
      await mkdir(root, { recursive: true })
      await Bun.write(`${manifest}.tmp`, snapshot)
      await rename(`${manifest}.tmp`, manifest)
    })
    return runtime.writes
  }
  function progress(record: VersionBuild, value: Omit<ArchiveProgress, "updatedAt">, immediate = false) {
    record.progress = { ...value, updatedAt: new Date().toISOString() }
    if (!immediate && Date.now() - (runtime.progressSavedAt.get(record.id) || 0) < 1000) return
    runtime.progressSavedAt.set(record.id, Date.now())
    void save().catch(console.error)
  }
  const worker = (target: Target) => {
    const found = options.workers.find((item) => item.target === target)
    if (!found) throw new Error(`未配置 ${target} 构建机`)
    return found
  }
  const requestWorker = async <T>(target: Target, route: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${worker(target).url}${route}`, {
      ...init, signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { error?: string }
      throw new Error(`${target}: ${detail.error || `HTTP ${response.status}`}`)
    }
    return response.json() as Promise<T>
  }

  async function branches(refresh = false) {
    const results = await Promise.all(targets.map((target) => requestWorker<GitResult>(target, `/api/git${refresh ? "?refresh=1" : ""}`)))
    const common = results[0]!.git.branches.filter((branch) =>
      results.every((result) => result.git.branches.includes(branch)))
    return {
      git: { branches: common, current: common.includes("develop") ? "develop" : common[0] || "", dirty: false, changes: [] },
      ...(refresh ? { sync: {
        remoteCount: results.reduce((sum, result) => sum + (result.sync?.remoteCount || 0), 0),
        createdCount: results.reduce((sum, result) => sum + (result.sync?.createdCount || 0), 0),
      } } : {}),
    }
  }

  async function assemble(record: VersionBuild, jobs: WorkerJob[], signal: AbortSignal) {
    const output = path.join(root, record.id)
    const staging = path.join(output, "staging")
    await mkdir(staging, { recursive: true })
    const filename = (artifact: WorkerJob["artifacts"][number]) => artifact.filename || artifact.name
    const safeName = (name: string) => name && name !== "." && name !== ".."
      && !/[\\/\x00-\x1f]/.test(name) && !/[:*?"<>|]/.test(name)
    const entries: { file: string; name: string; size: number }[] = []
    for (const task of record.tasks) {
      const job = jobs.find((item) => item.id === task.jobId)
      if (!job || job.version !== record.version || job.channel !== record.channel || job.target !== task.target) {
        throw new Error(`${task.target} 任务版本或构建环境不匹配`)
      }
      const prefix = `${task.target === "win-x64" ? "windows" : task.target}/${record.channel}`
      const folder = path.join(staging, prefix)
      await mkdir(folder, { recursive: true })
      const names = new Set<string>()
      const download = async (artifact: WorkerJob["artifacts"][number]) => {
        const name = filename(artifact)
        if (!safeName(name) || names.has(name)) throw new Error(`${task.target} 存在不安全或重复的产物名称: ${name}`)
        names.add(name)
        const file = path.join(folder, name)
        const stalled = new AbortController()
        const downloadSignal = AbortSignal.any([signal, stalled.signal])
        let transferred = 0
        const report = (immediate = false) => progress(record, {
          stage: "downloading", message: `正在从 ${task.target} 收集产物`, target: task.target,
          filename: name, transferred, total: artifact.size, completedFiles: entries.length,
        }, immediate)
        let idleTimer = setTimeout(() => stalled.abort(new Error(`下载 ${name} 超过 ${idleMs / 1000} 秒没有收到数据`)), idleMs)
        report(true)
        try {
          const response = await fetch(`${worker(task.target).url}/api/artifacts/${task.jobId}/${encodeURIComponent(artifact.name)}`, {
            signal: downloadSignal,
          })
          if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
          const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
            transferred += chunk.length
            clearTimeout(idleTimer)
            idleTimer = setTimeout(() => stalled.abort(new Error(`下载 ${name} 超过 ${idleMs / 1000} 秒没有收到数据`)), idleMs)
            report()
            callback(null, chunk)
          } })
          await pipeline(Readable.from(response.body), meter, createWriteStream(file), { signal: downloadSignal })
          if (transferred !== artifact.size || !artifact.size) throw new Error("下载大小与构建机记录不一致")
          entries.push({ file, name: `${prefix}/${name}`, size: transferred })
          report(true)
          return file
        } catch (error) {
          const reason: unknown = downloadSignal.aborted ? downloadSignal.reason : error
          throw new Error(`${task.target} 下载 ${name} 失败：${errorText(reason)}`)
        } finally {
          clearTimeout(idleTimer)
        }
      }
      const selected = await selectVersionArtifacts(job, async (artifact) => {
        const file = await download(artifact)
        return Bun.file(file).text()
      })
      for (const artifact of selected.filter((artifact) => !names.has(filename(artifact)))) await download(artifact)
    }
    const archive = archiveFactory()("zip", { store: true, forceZip64: true })
    const archivePath = path.join(output, `${record.version}.zip`)
    const stream = createWriteStream(`${archivePath}.tmp`)
    const stalled = new AbortController()
    const archiveSignal = AbortSignal.any([signal, stalled.signal])
    const total = entries.reduce((sum, entry) => sum + entry.size, 0)
    let transferred = 0
    let idleTimer = setTimeout(() => stalled.abort(new Error(`生成 ZIP 超过 ${idleMs / 1000} 秒没有写入数据`)), idleMs)
    progress(record, { stage: "archiving", message: "正在生成版本 ZIP", transferred, total, completedFiles: entries.length }, true)
    archive.on("data", (chunk: Buffer) => {
      transferred += chunk.length
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => stalled.abort(new Error(`生成 ZIP 超过 ${idleMs / 1000} 秒没有写入数据`)), idleMs)
      progress(record, { stage: "archiving", message: "正在生成版本 ZIP", transferred, total, completedFiles: entries.length })
    })
    const completion = pipeline(archive, stream, { signal: archiveSignal })
    archive.on("warning", (error: Error) => archive.destroy(error))
    try {
      entries.forEach((entry) => archive.file(entry.file, { name: entry.name }))
      // 以文件写入管道完成为准，避免只等待 archiver.finalize 的内部事件。
      void archive.finalize().catch((error: Error) => archive.destroy(error))
      await completion
      progress(record, { stage: "finalizing", message: "ZIP 已写入，正在保存下载文件", transferred, total, completedFiles: entries.length }, true)
      await rename(`${archivePath}.tmp`, archivePath)
      record.archive = { name: `${record.version}.zip`, size: Bun.file(archivePath).size }
    } catch (error) {
      archive.abort()
      stream.destroy()
      await completion.catch(() => {})
      await rm(`${archivePath}.tmp`, { force: true })
      throw archiveSignal.aborted ? archiveSignal.reason : error
    } finally {
      clearTimeout(idleTimer)
      await rm(staging, { recursive: true, force: true })
    }
  }

  function startAssembly(record: VersionBuild, jobs: WorkerJob[]) {
    if (runtime.assembling.has(record.id)) return
    runtime.assembling.add(record.id)
    record.status = "packaging"
    record.error = undefined
    record.finishedAt = undefined
    progress(record, { stage: "checking", message: "三端构建成功，准备收集安装包", transferred: 0, completedFiles: 0 }, true)
    // 归档独立执行，下载较大安装包时仍继续检查其他版本的构建状态。
    void (async () => {
      try {
        await save()
        await assemble(record, jobs, AbortSignal.timeout(archiveMs))
        record.status = "success"
        record.error = undefined
      } catch (error) {
        record.status = "failed"
        record.error = `产物汇总失败：${errorText(error)}。可点击“重新汇总压缩”，无需重新构建三端。`
        console.error(`[version-build ${record.id}] ${record.error}`)
      } finally {
        record.finishedAt = new Date().toISOString()
        await rm(path.join(root, record.id, "staging"), { recursive: true, force: true }).catch(console.error)
        await save().catch(console.error)
        runtime.progressSavedAt.delete(record.id)
        runtime.assembling.delete(record.id)
      }
    })()
  }

  async function tick() {
    if (runtime.busy || runtime.creating) return
    runtime.busy = true
    try {
      for (const record of records.filter((item) => item.status === "building" || item.status === "packaging"
        || (item.status === "failed" && item.tasks.some((task) => ["pending", "queued", "running", "stopping"].includes(task.status))))) {
        if (runtime.assembling.has(record.id)) continue
        const jobs: WorkerJob[] = []
        await Promise.all(record.tasks.map(async (task) => {
          try {
            const remote = await requestWorker<WorkerState>(task.target, "/api/state")
            const job = remote.jobs.find((item) => item.id === task.jobId)
            if (job) {
              task.status = job.status
              task.error = undefined
              jobs.push(job)
              return
            }
            if (task.status !== "pending") {
              task.status = "failed"
              task.error = "构建节点已无该任务记录"
              return
            }
            if (task.attempts >= 3) {
              task.status = "failed"
              task.error = "任务提交多次失败，请检查构建机"
              return
            }
            task.attempts += 1
            // 固定任务 ID，使网络超时或主控重启后的重复提交不会重复构建。
            const result = await requestWorker<{ job?: WorkerJob }>(task.target, "/api/jobs", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({
                versionBuildId: record.id, target: task.target, channel: record.channel,
                baseBranch: record.baseBranch, branch: record.branch, version: record.version,
              }),
            })
            if (!result.job || result.job.id !== task.jobId) throw new Error("构建节点未返回预期版本任务，请更新后端")
            task.status = result.job.status
            task.error = undefined
            jobs.push(result.job)
          } catch (error) {
            task.error = errorText(error)
          }
        }))
        // 任何节点离线时等待重连，不把旧快照当作已完成产物。
        if (record.tasks.some((task) => task.status === "failed" || task.status === "stopped")) {
          record.status = "failed"
          record.finishedAt = new Date().toISOString()
          record.error = "部分平台失败或已停止，未生成版本压缩包。其余平台任务仍可在任务记录中查看。"
        } else if (jobs.length === 3 && jobs.every((job) => job.status === "success")) {
          startAssembly(record, jobs)
        } else if (record.status === "packaging") {
          progress(record, { stage: "checking", message: "正在重新连接构建机并确认产物状态，请查看各平台提示", transferred: 0, completedFiles: 0 })
        }
        await save()
      }
      const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000
      for (const record of [...records]) {
        if (!["success", "failed"].includes(record.status) || !record.finishedAt || Date.parse(record.finishedAt) >= cutoff) continue
        await rm(path.join(root, record.id), { recursive: true, force: true })
        records.splice(records.indexOf(record), 1)
        await save()
      }
    } finally {
      runtime.busy = false
    }
  }

  async function create(body: Record<string, unknown>) {
    if (runtime.creating) return json({ error: "正在提交版本任务，请稍后重试" }, 409)
    if (!options.validVersion(body.version) || !options.validBranch(body.baseBranch) || !options.validBranch(body.branch)
      || (body.channel !== "prod" && body.channel !== "beta")) return json({ error: "版本号、分支或构建环境无效" }, 400)
    if (records.some((item) => item.version === body.version && item.channel === body.channel
      && ["building", "packaging"].includes(item.status))) return json({ error: "该版本和环境已有进行中的版本打包" }, 409)
    runtime.creating = true
    try {
      archiveFactory()
      await Promise.all(targets.map(async (target) => {
        const remote = await requestWorker<WorkerState>(target, "/api/state")
        if (!remote.capabilities?.versionBuildTasks) throw new Error(`${target} 构建机需要更新后端并重启，才能进行版本打包`)
        if (remote.jobs.filter((job) => ["running", "queued", "stopping"].includes(job.status)).length >= 20) throw new Error(`${target} 构建队列已满`)
        const data = await requestWorker<GitResult>(target, "/api/git")
        if (!data.git.branches.includes(String(body.baseBranch))) throw new Error(`${target} 缺少基础分支 ${body.baseBranch}`)
      }))
      const id = `vb-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
      const record: VersionBuild = {
        id, version: String(body.version), baseBranch: String(body.baseBranch), branch: String(body.branch),
        channel: body.channel as Channel, status: "building", createdAt: new Date().toISOString(),
        tasks: targets.map((target) => ({ target, jobId: `${id}-${target}-${body.channel}`, status: "pending", attempts: 0 })),
      }
      records.unshift(record)
      await save().catch((error: unknown) => {
        records.splice(records.indexOf(record), 1)
        throw error
      })
      void tick().catch(console.error)
      return json({ versionBuild: record }, 202)
    } catch (error) {
      return json({ error: errorText(error) }, 503)
    } finally {
      runtime.creating = false
    }
  }

  async function retry(id: string) {
    const record = records.find((item) => item.id === id)
    if (!record) return json({ error: "版本记录不存在" }, 404)
    if (runtime.assembling.has(id)) return json({ error: "正在结束上一次归档操作，请稍后重试" }, 409)
    if (record.status !== "failed" || !record.tasks.every((task) => task.status === "success")) {
      return json({ error: "仅支持对三端均成功但归档失败的版本重新归档" }, 409)
    }
    record.status = "packaging"
    record.error = undefined
    record.finishedAt = undefined
    record.progress = undefined
    await save()
    void tick().catch(console.error)
    return json({ versionBuild: record }, 202)
  }

  async function archive(request: Request, id: string) {
    const record = records.find((item) => item.id === id)
    if (!record || record.status !== "success" || !record.archive) return json({ error: "版本压缩包尚未生成" }, 404)
    const file = Bun.file(path.join(root, record.id, `${record.version}.zip`))
    if (!(await file.exists())) return json({ error: "压缩包已不存在，请重新打包" }, 404)
    const headers = new Headers({
      "content-type": "application/zip", "content-length": String(file.size),
      "content-disposition": `attachment; filename="${record.version}.zip"`,
      "accept-ranges": "bytes", etag: `"${record.id}-${file.size}"`,
    })
    const range = request.headers.get("range")
    if (!range) return new Response(request.method === "HEAD" ? null : file, { headers })
    const parsed = /^bytes=(\d*)-(\d*)$/.exec(range)
    const start = parsed?.[1] ? Number(parsed[1]) : Math.max(file.size - Number(parsed?.[2] || 0), 0)
    const end = parsed?.[1] && parsed[2] ? Math.min(Number(parsed[2]), file.size - 1) : file.size - 1
    if (!parsed || (!parsed[1] && !parsed[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 0 || start > end || start >= file.size) {
      headers.delete("content-length")
      headers.set("content-range", `bytes */${file.size}`)
      return new Response(null, { status: 416, headers })
    }
    headers.set("content-range", `bytes ${start}-${end}/${file.size}`)
    headers.set("content-length", String(end - start + 1))
    return new Response(request.method === "HEAD" ? null : file.slice(start, end + 1), { status: 206, headers })
  }

  const timer = setInterval(() => void tick().catch(console.error), 2000)
  timer.unref()
  return { list: () => records, branches, create, retry, archive }
}
