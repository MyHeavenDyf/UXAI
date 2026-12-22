import path from "path"
import { Effect, Option } from "effect"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "artifact-scan" })

// Shared helpers for the artifact routes, used by both the legacy Hono route
// (`artifact.ts`) and the Effect HttpApi handler (`httpapi/handlers/artifact.ts`).

export const SESSION_BASE_DIR = ".octo"
export const OUTPUTS_DIR = "outputs"
export const UPLOADS_DIR = "uploads"

const KIND_BY_EXT: Record<string, string> = {
  html: "html",
  htm: "html",
  svg: "svg",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  mp4: "video",
  webm: "video",
  mp3: "audio",
  wav: "audio",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  js: "code",
  ts: "code",
  json: "code",
  css: "code",
  pdf: "pdf",
}

const MIME_MAP: Record<string, string> = {
  html: "text/html",
  svg: "image/svg+xml",
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  js: "application/javascript",
  ts: "application/typescript",
  css: "text/css",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
}

export function getKind(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? ""
  return KIND_BY_EXT[ext] ?? "binary"
}

export function getMime(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? ""
  return MIME_MAP[ext] ?? "application/octet-stream"
}

export function sanitizePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "")
  if (normalized.includes("..") || normalized.includes("~") || normalized.length === 0) {
    return ""
  }
  return normalized
}

export type ArtifactFileInfo = {
  name: string
  path: string
  relativePath: string
  sessionId: string
  kind: string
  isFolder: boolean
  size: number
  mtime: number
  mime: string
}

// 递归扫描(如 @ 文件列表的全量索引)默认只跳过明确属于依赖/缓存/版本控制的目录。
// dist/build/out/target 等构建产物目录不默认排除——它们可能包含用户要引用的交付文件;
// 需要排除时通过配置 artifact.recursive_exclude 追加。非递归的目录浏览始终不受影响。
export const RECURSIVE_SCAN_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  "venv",
  "__pycache__",
])

export function isRecursiveScanExcludedDir(name: string, extra?: ReadonlySet<string>): boolean {
  return name.startsWith(".") || RECURSIVE_SCAN_EXCLUDED_DIRS.has(name) || (extra?.has(name) ?? false)
}

// 递归的硬性上限:防止损坏/循环目录结构或超大仓库把单次列表拖死。
export const DEFAULT_MAX_RECURSIVE_DEPTH = 24
export const DEFAULT_MAX_RECURSIVE_FILES = 5000
export const DEFAULT_MAX_RECURSIVE_DIRS = 2000
export const DEFAULT_MAX_RECURSIVE_DURATION_MS = 5000

export type ArtifactScanStats = {
  fileCount: number
  directoryCount: number
  statCount: number
  errorCount: number
  durationMs: number
  truncated: boolean
}

export type ArtifactCollectResult = {
  truncated: boolean
  directoryCount: number
  errorCount: number
  durationMs: number
}

const ARTIFACT_SCAN_CONCURRENCY = 8

type ScanOptions = {
  maxDepth: number
  maxDirs: number
  maxDurationMs: number
  excludeDirs?: ReadonlySet<string>
}
type ScanState = { truncated: boolean; directoryCount: number; errorCount: number; startedAt: number }

function collectArtifactEntry(
  fs: AppFileSystem.Interface,
  dir: string,
  baseRelativePath: string,
  sessionId: string,
  name: string,
  depth: number,
  options: ScanOptions,
  state: ScanState,
): Effect.Effect<ArtifactFileInfo[]> {
  return Effect.gen(function* () {
    const fullPath = path.join(dir, name)
    const relativePath = baseRelativePath ? `${baseRelativePath}/${name}` : name
    const stat = yield* fs.stat(fullPath).pipe(
      Effect.catch(() => {
        // 单条目 stat 失败(权限不足/扫描瞬间被删):跳过并计数,不中断整体扫描。
        state.errorCount++
        return Effect.succeed(null)
      }),
    )
    if (!stat) return []
    if (stat.type === "Directory") {
      if (isRecursiveScanExcludedDir(name, options.excludeDirs)) return []
      // 到达深度上限时已无法继续扫描,标记截断,由调用方透传给客户端。
      if (depth >= options.maxDepth) {
        state.truncated = true
        return []
      }
      const nested: ArtifactFileInfo[] = []
      yield* collectArtifactFilesAt(fs, fullPath, relativePath, sessionId, nested, depth + 1, options, state)
      return nested
    }
    const size = typeof stat.size === "bigint" ? Number(stat.size) : (stat.size ?? 0)
    const mtime = Option.isSome(stat.mtime) ? stat.mtime.value.getTime() : Date.now()
    return [{
      name,
      path: fullPath,
      relativePath,
      sessionId,
      kind: getKind(name),
      isFolder: false,
      size,
      mtime,
      mime: getMime(name),
    }]
  })
}

function collectArtifactFilesAt(
  fs: AppFileSystem.Interface,
  dir: string,
  baseRelativePath: string,
  sessionId: string,
  files: ArtifactFileInfo[],
  depth: number,
  options: ScanOptions,
  state: ScanState,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    // 耗时保护:达到时间预算后停止继续深入,并标记截断。
    if (Date.now() - state.startedAt >= options.maxDurationMs) {
      state.truncated = true
      return
    }
    if (state.directoryCount >= options.maxDirs) {
      state.truncated = true
      return
    }
    state.directoryCount++
    const entries = yield* fs.readDirectory(dir).pipe(
      Effect.catch(() => {
        // 目录读取失败(权限/路径失效):该目录内容无法返回,标记截断而非静默忽略。
        state.errorCount++
        state.truncated = true
        return Effect.succeed([])
      }),
    )
    const collected = yield* Effect.forEach(
      entries.filter((name) => !name.startsWith(".")),
      (name) => collectArtifactEntry(fs, dir, baseRelativePath, sessionId, name, depth, options, state),
      { concurrency: ARTIFACT_SCAN_CONCURRENCY },
    )
    for (const group of collected) files.push(...group)
  })
}

// 并发扫描目录，`Effect.forEach` 保持返回顺序，最终落盘顺序与串行版一致。
// 深度/目录数达到上限或目录不可读时返回 truncated=true,调用方必须透传,避免静默漏文件。
export function collectArtifactFiles(
  fs: AppFileSystem.Interface,
  dir: string,
  baseRelativePath: string,
  sessionId: string,
  files: ArtifactFileInfo[],
  options?: { maxDepth?: number; maxDirs?: number; maxDurationMs?: number; excludeDirs?: ReadonlySet<string> },
): Effect.Effect<ArtifactCollectResult> {
  return Effect.gen(function* () {
    const state: ScanState = { truncated: false, directoryCount: 0, errorCount: 0, startedAt: Date.now() }
    yield* collectArtifactFilesAt(
      fs,
      dir,
      baseRelativePath,
      sessionId,
      files,
      0,
      {
        maxDepth: options?.maxDepth ?? DEFAULT_MAX_RECURSIVE_DEPTH,
        maxDirs: options?.maxDirs ?? DEFAULT_MAX_RECURSIVE_DIRS,
        maxDurationMs: options?.maxDurationMs ?? DEFAULT_MAX_RECURSIVE_DURATION_MS,
        excludeDirs: options?.excludeDirs,
      },
      state,
    )
    return {
      truncated: state.truncated,
      directoryCount: state.directoryCount,
      errorCount: state.errorCount,
      durationMs: Date.now() - state.startedAt,
    }
  })
}

// 项目级递归索引(@ 文件列表)专用:串行、可截断、带统计。达到上限时返回
// truncated=true,调用方必须把它透传给客户端,不能静默返回不完整结果。
export function collectProjectArtifactFiles(
  fs: AppFileSystem.Interface,
  dir: string,
  baseRelativePath: string,
  sessionId: string,
  files: ArtifactFileInfo[],
  options?: { limit?: number; maxDepth?: number; maxDirs?: number; maxDurationMs?: number; excludeDirs?: ReadonlySet<string> },
): Effect.Effect<ArtifactScanStats> {
  return Effect.gen(function* () {
    const started = Date.now()
    const limit = options?.limit ?? DEFAULT_MAX_RECURSIVE_FILES
    const maxDepth = options?.maxDepth ?? DEFAULT_MAX_RECURSIVE_DEPTH
    const maxDirs = options?.maxDirs ?? DEFAULT_MAX_RECURSIVE_DIRS
    const maxDurationMs = options?.maxDurationMs ?? DEFAULT_MAX_RECURSIVE_DURATION_MS
    const excludeDirs = options?.excludeDirs
    const initial = files.length
    let directoryCount = 0
    let statCount = 0
    let errorCount = 0
    let truncated = false

    const walk = (currentDir: string, relative: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (truncated || depth > maxDepth) {
          if (depth > maxDepth) truncated = true
          return
        }
        // 耗时保护:达到时间预算后停止继续深入,并标记截断。
        if (Date.now() - started >= maxDurationMs) {
          truncated = true
          return
        }
        if (directoryCount >= maxDirs) {
          truncated = true
          return
        }
        directoryCount++
        const entries = yield* fs.readDirectory(currentDir).pipe(
          Effect.catch(() => {
            errorCount++
            truncated = true
            return Effect.succeed([])
          }),
        )
        for (const name of entries) {
          if (files.length - initial >= limit) {
            truncated = true
            return
          }
          if (isRecursiveScanExcludedDir(name, excludeDirs)) continue
          const fullPath = path.join(currentDir, name)
          const relativePath = relative ? `${relative}/${name}` : name
          statCount++
          const stat = yield* fs.stat(fullPath).pipe(
            Effect.catch(() => {
              // 单条目 stat 失败:跳过并计数,不中断整体扫描。
              errorCount++
              return Effect.succeed(null)
            }),
          )
          if (!stat) continue
          if (stat.type === "Directory") {
            yield* walk(fullPath, relativePath, depth + 1)
            continue
          }
          const size = typeof stat.size === "bigint" ? Number(stat.size) : (stat.size ?? 0)
          const mtime = Option.isSome(stat.mtime) ? stat.mtime.value.getTime() : Date.now()
          files.push({
            name,
            path: fullPath,
            relativePath,
            sessionId,
            kind: getKind(name),
            isFolder: false,
            size,
            mtime,
            mime: getMime(name),
          })
        }
      })

    yield* walk(dir, baseRelativePath, 0)

    const stats: ArtifactScanStats = {
      fileCount: files.length - initial,
      directoryCount,
      statCount,
      errorCount,
      durationMs: Date.now() - started,
      truncated,
    }
    log.debug("recursive scan", { dir, limit, maxDepth, maxDirs, maxDurationMs, ...stats })
    return stats
  })
}
