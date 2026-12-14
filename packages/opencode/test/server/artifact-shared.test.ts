import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import path from "path"
import { testEffect } from "../lib/effect"
import {
  collectArtifactFiles,
  collectProjectArtifactFiles,
  isRecursiveScanExcludedDir,
  type ArtifactFileInfo,
} from "../../src/server/routes/instance/artifact-shared"

const live = AppFileSystem.layer.pipe(Layer.provide(NodeFileSystem.layer))
const { effect: it } = testEffect(live)

describe("isRecursiveScanExcludedDir", () => {
  test("跳过依赖/构建/缓存目录与点目录", () => {
    for (const name of ["node_modules", "dist", "build", "coverage", ".git"]) {
      expect(isRecursiveScanExcludedDir(name)).toBe(true)
    }
  })

  test("普通源码目录不跳过", () => {
    for (const name of ["src", "pages", "outputs", "components"]) {
      expect(isRecursiveScanExcludedDir(name)).toBe(false)
    }
  })
})

describe("collectArtifactFiles", () => {
  it(
    "递归扫描跳过 node_modules,但保留普通子目录文件",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      yield* fs.writeFileString(path.join(tmp, "README.md"), "# hi")
      yield* fs.ensureDir(path.join(tmp, "src"))
      yield* fs.writeFileString(path.join(tmp, "src", "index.ts"), "export {}")
      yield* fs.ensureDir(path.join(tmp, "node_modules", "lib"))
      yield* fs.writeFileString(path.join(tmp, "node_modules", "lib", "big.js"), "// big")

      const files: ArtifactFileInfo[] = []
      const result = yield* collectArtifactFiles(fs, tmp, "", "", files)

      const relativePaths = files.map((file) => file.relativePath).sort()
      expect(relativePaths).toEqual(["README.md", "src/index.ts"])
      expect(result.truncated).toBe(false)
    }),
  )

  it(
    "Session 级递归超过深度上限时返回 truncated=true,不静默漏文件",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      yield* fs.ensureDir(path.join(tmp, "level1", "level2"))
      yield* fs.writeFileString(path.join(tmp, "level1", "level2", "deep.txt"), "deep")

      const files: ArtifactFileInfo[] = []
      const result = yield* collectArtifactFiles(fs, tmp, "", "", files, { maxDepth: 1 })

      expect(files).toEqual([])
      expect(result.truncated).toBe(true)
    }),
  )

  it(
    "项目级递归扫描返回统计并跳过 node_modules",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      yield* fs.writeFileString(path.join(tmp, "README.md"), "# hi")
      yield* fs.ensureDir(path.join(tmp, "src"))
      yield* fs.writeFileString(path.join(tmp, "src", "index.ts"), "export {}")
      yield* fs.ensureDir(path.join(tmp, "node_modules", "lib"))
      yield* fs.writeFileString(path.join(tmp, "node_modules", "lib", "big.js"), "// big")

      const files: ArtifactFileInfo[] = []
      const stats = yield* collectProjectArtifactFiles(fs, tmp, "", "", files)

      expect(files.map((file) => file.relativePath).sort()).toEqual(["README.md", "src/index.ts"])
      expect(stats.fileCount).toBe(2)
      expect(stats.statCount).toBeGreaterThanOrEqual(2)
      expect(stats.directoryCount).toBeGreaterThanOrEqual(1)
      expect(stats.errorCount).toBe(0)
      expect(stats.truncated).toBe(false)
    }),
  )

  it(
    "超过目录数量上限时返回 truncated=true",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      yield* fs.ensureDir(path.join(tmp, "a"))
      yield* fs.ensureDir(path.join(tmp, "b"))
      yield* fs.writeFileString(path.join(tmp, "a", "a.txt"), "a")
      yield* fs.writeFileString(path.join(tmp, "b", "b.txt"), "b")

      const files: ArtifactFileInfo[] = []
      const stats = yield* collectProjectArtifactFiles(fs, tmp, "", "", files, { maxDirs: 1 })

      expect(stats.truncated).toBe(true)
      expect(stats.directoryCount).toBe(1)
    }),
  )

  it(
    "达到文件数量上限时返回 truncated=true",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      yield* fs.writeFileString(path.join(tmp, "a.txt"), "a")
      yield* fs.writeFileString(path.join(tmp, "b.txt"), "b")

      const files: ArtifactFileInfo[] = []
      const stats = yield* collectProjectArtifactFiles(fs, tmp, "", "", files, { limit: 1 })

      expect(files.length).toBe(1)
      expect(stats.truncated).toBe(true)
    }),
  )

  it(
    "超过递归深度上限时停止并向调用方暴露截断状态",
    Effect.gen(function* () {
      const fs = yield* AppFileSystem.Service
      const tmp = yield* fs.makeTempDirectoryScoped()

      // tmp/level1/level2/deep.txt,maxDepth=1 时 level2 不应被扫描。
      yield* fs.ensureDir(path.join(tmp, "level1", "level2"))
      yield* fs.writeFileString(path.join(tmp, "level1", "level2", "deep.txt"), "deep")

      const files: ArtifactFileInfo[] = []
      const stats = yield* collectProjectArtifactFiles(fs, tmp, "", "", files, { maxDepth: 1 })

      expect(files).toEqual([])
      expect(stats.truncated).toBe(true)
    }),
  )
})
