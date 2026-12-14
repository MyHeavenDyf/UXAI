import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import path from "path"
import { testEffect } from "../lib/effect"
import {
  collectArtifactFiles,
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
      yield* collectArtifactFiles(fs, tmp, "", "", files)

      const relativePaths = files.map((file) => file.relativePath).sort()
      expect(relativePaths).toEqual(["README.md", "src/index.ts"])
    }),
  )
})
