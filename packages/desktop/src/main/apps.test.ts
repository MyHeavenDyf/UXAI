/**
 * D-SEC-5①（R-160）：`wslPath` 去掉 shell 插值。
 *
 * 原实现对 `~/…` 路径拼 `wslpath -u "$HOME<suffix>"` 再交给 `wsl -e sh -lc`，只转义了 `"`，
 * `$()` / 反引号 / `;` / `|` / `&&` 全部未转义 → 渲染进程可控的 Windows+WSL 命令注入。
 *
 * 这里只测**参数构造**（跨平台可测）：断言 argv 里没有 `sh` / `-lc`，用户输入原样作为
 * `wslpath` 的**单个参数**传入，且以 `-` 开头的路径被拒（防止被当成 wslpath 的开关）。
 * ⚠️ Windows+WSL 实机行为未验证（本机无 Windows+WSL）。
 */
import { describe, expect, test } from "bun:test"
import { wslPath, wslpathArgs } from "./apps"

describe("wslpathArgs（R-160 去 shell 插值）", () => {
  test("普通路径：直接作为 wslpath 的参数，不过 shell", () => {
    expect(wslpathArgs("/mnt/c/Users/a", "linux", null)).toEqual(["-e", "wslpath", "-u", "/mnt/c/Users/a"])
    expect(wslpathArgs("C:\\Users\\a", "windows", null)).toEqual(["-e", "wslpath", "-w", "C:\\Users\\a"])
  })

  test("~/ 路径：主进程先取 $HOME 再在 JS 里拼接，不拼命令串", () => {
    expect(wslpathArgs("~/proj", "linux", "/home/u")).toEqual(["-e", "wslpath", "-u", "/home/u/proj"])
    expect(wslpathArgs("~", "windows", "/home/u")).toEqual(["-e", "wslpath", "-w", "/home/u"])
  })

  test("命令注入载荷原样成为一个 argv 元素，绝不出现 sh / -lc", () => {
    const evil = "~/$(touch /tmp/pwned); `id` | tee /tmp/x && reboot"
    const args = wslpathArgs(evil, "linux", "/home/u")
    expect(args).toEqual(["-e", "wslpath", "-u", `/home/u${evil.slice(1)}`])
    expect(args).not.toContain("sh")
    expect(args).not.toContain("-lc")
    expect(args.filter((a) => a.includes("wslpath"))).toHaveLength(1)
  })

  test("以 - 开头的路径被拒（防止被 wslpath 当成开关）", () => {
    expect(() => wslpathArgs("-u", "linux", null)).toThrow(/WSL_PATH_REJECTED/)
    expect(() => wslpathArgs("--help", "linux", null)).toThrow(/WSL_PATH_REJECTED/)
  })

  test("空串 / 非字符串被拒", () => {
    expect(() => wslpathArgs("", "linux", null)).toThrow(/WSL_PATH_REJECTED/)
    expect(() => wslpathArgs(undefined as unknown as string, "linux", null)).toThrow(/WSL_PATH_REJECTED/)
  })

  test("~/ 路径但拿不到 $HOME 时拒绝，不静默回退", () => {
    expect(() => wslpathArgs("~/proj", "linux", null)).toThrow(/WSL_PATH_REJECTED/)
  })
})

describe("wslPath（非 Windows 平台保持既有行为）", () => {
  test("非 win32 原样返回", () => {
    if (process.platform === "win32") return
    expect(wslPath("/mnt/c/x", "linux")).toBe("/mnt/c/x")
    expect(wslPath("~/$(touch /tmp/pwned)", null)).toBe("~/$(touch /tmp/pwned)")
  })
})
