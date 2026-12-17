/**
 * predev 图标缓存的渠道污染(任务书 M9-28)。
 *
 * 回归形态:`stale("resources/icons", ["icons/<channel>"])` 只比 mtime —— 跑过 dev 之后
 * 输出目录比 beta/prod 的源还新,于是 beta/prod 一直沿用 dev 的图标。
 * 修法是把渠道(与输入清单)写进输出旁边的 manifest,渠道对不上就算 stale。
 *
 * 这里用「假 copy-icons」把整条 predev 图标分支跑四遍(dev → beta → prod → dev),
 * 断言每一轮落地的图标都等于当前渠道。
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { cacheMarkerFor, isStale, writeCacheManifest } from "./predev-stale"

const root = realpathSync(mkdtempSync(join(tmpdir(), "predev-stale-test-")))

afterAll(() => rmSync(root, { recursive: true, force: true }))

let output: string
let marker: string

beforeEach(() => {
  output = join(root, `resources-${Math.random().toString(36).slice(2)}`, "icons")
  marker = cacheMarkerFor(output)
  mkdirSync(output, { recursive: true })
})

/** 造三个渠道的图标源:内容就是渠道名,落地后一读就知道对不对。 */
function sources(): Record<string, string> {
  const dirs = { dev: join(root, "src-dev"), beta: join(root, "src-beta"), prod: join(root, "src-prod") }
  for (const [channel, dir] of Object.entries(dirs)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "icon.png"), channel)
  }
  return dirs
}

/** 假 copy-icons:按渠道把源拷进输出目录(等价于 scripts/copy-icons.ts 的 rm -rf + cp -R)。 */
function fakeCopyIcons(src: string) {
  rmSync(output, { recursive: true, force: true })
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, "icon.png"), readFileSync(join(src, "icon.png"), "utf8"))
}

describe("渠道感知的缓存判旧", () => {
  test("dev → beta → prod → dev:每轮落地的图标都等于当前渠道", () => {
    const dirs = sources()
    for (const channel of ["dev", "beta", "prod", "dev"] as const) {
      const inputs = [dirs[channel]]
      if (isStale(output, inputs, { channel, marker })) {
        fakeCopyIcons(dirs[channel])
        writeCacheManifest(marker, { channel, inputs })
      }
      expect(readFileSync(join(output, "icon.png"), "utf8")).toBe(channel)
    }
  })

  test("输出比输入新但渠道对不上 → 仍判旧(这是原 bug 的核心)", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    writeCacheManifest(marker, { channel: "dev", inputs: [dirs.dev] })
    expect(isStale(output, [dirs.beta], { channel: "beta", marker })).toBe(true)
    expect(isStale(output, [dirs.dev], { channel: "dev", marker })).toBe(false)
  })

  test("同渠道重跑不判旧(缓存仍生效,不会每次重拷)", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.prod)
    writeCacheManifest(marker, { channel: "prod", inputs: [dirs.prod] })
    expect(isStale(output, [dirs.prod], { channel: "prod", marker })).toBe(false)
  })

  test("没有 manifest(老缓存 / 首次)一律判旧", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    expect(isStale(output, [dirs.dev], { channel: "dev", marker })).toBe(true)
  })

  test("manifest 记的输入清单变了也判旧", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    writeCacheManifest(marker, { channel: "dev", inputs: [dirs.dev] })
    expect(isStale(output, [dirs.dev, dirs.beta], { channel: "dev", marker })).toBe(true)
  })

  test("输入比输出新仍判旧(原有 mtime 语义不变)", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    writeCacheManifest(marker, { channel: "dev", inputs: [dirs.dev] })
    writeFileSync(join(dirs.dev, "icon.png"), "dev-v2")
    expect(isStale(output, [dirs.dev], { channel: "dev", marker })).toBe(true)
  })

  test("OCTO_PREDEV_FORCE 等价物(force)一律判旧", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    writeCacheManifest(marker, { channel: "dev", inputs: [dirs.dev] })
    expect(isStale(output, [dirs.dev], { channel: "dev", marker, force: true })).toBe(true)
  })

  test("不传渠道/manifest 时退化为原来的纯 mtime 判旧(其它两个 predev 步骤行为不变)", () => {
    const dirs = sources()
    fakeCopyIcons(dirs.dev)
    expect(isStale(output, [dirs.dev])).toBe(false)
    writeFileSync(join(dirs.dev, "icon.png"), "dev-v2")
    expect(isStale(output, [dirs.dev])).toBe(true)
  })
})
