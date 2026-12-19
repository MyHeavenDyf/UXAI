/**
 * D-SEC-6①（R-163）文件类 IPC 处理器的边界测试。
 *
 * 渲染进程不是安全边界：这里以渲染进程的身份给 `ipc.ts` 的**真实处理器**传白名单外路径，
 * 断言主进程拒绝（修复前红、修复后绿）。
 *
 * 场景本身跑在子进程 harness（`scripts/ipc-file-security.harness.ts`）里：`bun test` 全量是单进程，
 * 其它测试文件会先把真实 electron 装进模块注册表，之后 `mock.module("electron")` 对
 * `windows.ts` 的具名导入不再生效（实测 `Export named 'nativeTheme' not found`）。
 * 子进程让 mock 顺序无关，全量跑稳定。
 *
 * 允许根（设计稿 §2 + OctoAgent 自有数据目录）：
 *   · 已授权工作区根（`authorized-list-roots.json` 登记表）
 *   · `<app temp>/octo`
 *   · OctoAgent 自有数据目录（`~/.octo`、octo 配置目录、uploads 根）
 *   · 用户经**主进程原生对话框**显式选择、本次会话放行的目录（6-3，默认拒绝、不落盘）
 *   · D-SEC-6-4①：**当前工作区根** —— 主进程自己向本机 sidecar 查 `GET /project` 推导，
 *     相对路径按工作区根解析；白名单外（真正任意路径）仍然一律拒绝
 *
 * 另含 D-SEC-5①（R-160/161/162）的外部程序与 shell 调用场景（W* / P*）。
 */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const harness = join(import.meta.dir, "..", "..", "scripts", "ipc-file-security.harness.ts")
const resultsFile = join(mkdtempSync(join(tmpdir(), "ipc-file-security-results-")), "results.json")

const proc = Bun.spawnSync([process.execPath, "run", harness], {
  cwd: join(import.meta.dir, "..", ".."),
  env: { ...process.env, IPC_SECURITY_RESULTS: resultsFile },
  stdout: "pipe",
  stderr: "pipe",
})

const stdout = proc.stdout.toString()
const stderr = proc.stderr.toString()

type Scenario = { name: string; ok: boolean; detail?: string }

// 同步读回结果；空数组说明 harness 没写出结果（把 stdout/stderr 一起抛出来便于定位）。
const parsed: Scenario[] = (() => {
  try {
    return JSON.parse(readFileSync(resultsFile, "utf-8")) as Scenario[]
  } catch {
    return []
  }
})()
rmSync(join(resultsFile, ".."), { recursive: true, force: true })

if (parsed.length === 0) {
  throw new Error(`harness 未产出结果(exit=${proc.exitCode})\nstdout:\n${stdout}\nstderr:\n${stderr}`)
}

const byName = new Map(parsed.map((item) => [item.name, item]))

describe("D-SEC-6① 文件类 IPC 边界（子进程 harness）", () => {
  for (const item of parsed) {
    test(item.name, () => {
      expect(item.ok, item.detail ?? "场景失败").toBe(true)
    })
  }

  test("harness 覆盖全部 38 个场景", () => {
    expect(parsed.length).toBe(38)
    expect(byName.size).toBe(38)
  })
})
