/**
 * D-SEC-5①（R-160 / R-161 / R-162）：主进程 IPC 的外部程序与 shell 调用守卫。
 *
 * 渲染进程不是安全边界：它能传任意 URL 让 `shell.openExternal` 打开（file: / 自定义协议），
 * 也能传任意 `app` 让主进程 `execFile` 执行。这里把边界收在主进程：
 *
 *   · `open-link` —— 协议白名单（http / https / mailto），拒绝 `file:` 与一切自定义协议；
 *   · `open-path` —— `app` 只能是应用内已知的「打开方式」枚举（渲染端 session-header 的固定清单），
 *     不得执行任意程序；目标路径必须是绝对路径；
 *   · ZIP 导入（Windows 分支）—— PowerShell 命令**不含任何插值**，路径只经环境变量传入。
 */
import { describe, expect, test } from "bun:test"
import { isAbsolute } from "node:path"
import {
  ALLOWED_OPEN_APPS,
  IpcProcessDenied,
  POWERSHELL_EXPAND_ARCHIVE_COMMAND,
  assertAllowedOpenApp,
  assertExternalLinkUrl,
  assertOpenPathTarget,
  powershellExpandArchiveEnv,
} from "./ipc-process-guard"

describe("open-link 协议白名单（R-161）", () => {
  test("http / https / mailto 放行", () => {
    expect(assertExternalLinkUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1")
    expect(assertExternalLinkUrl("http://127.0.0.1:4096/x")).toBe("http://127.0.0.1:4096/x")
    expect(assertExternalLinkUrl("mailto:someone@example.com")).toBe("mailto:someone@example.com")
  })

  test("file: 一律拒绝（本地任意读 / 本地程序启动）", () => {
    expect(() => assertExternalLinkUrl("file:///etc/passwd")).toThrow(IpcProcessDenied)
    expect(() => assertExternalLinkUrl("file://C:/Windows/System32/calc.exe")).toThrow(IpcProcessDenied)
  })

  test("自定义协议 / javascript: / 相对串一律拒绝", () => {
    for (const raw of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "smb://attacker/share",
      "octo://open?x=1",
      "x-apple.systempreferences:com.apple.preference.security",
      "/etc/passwd",
      "",
    ]) {
      expect(() => assertExternalLinkUrl(raw)).toThrow(IpcProcessDenied)
    }
  })
})

describe("open-path 的 app 白名单（R-161）", () => {
  test("渲染端固定清单里的打开方式放行", () => {
    for (const app of ["Visual Studio Code", "Cursor", "Zed", "Terminal", "code", "cursor", "zed", "powershell"]) {
      expect(assertAllowedOpenApp(app)).toBe(app)
      expect(ALLOWED_OPEN_APPS.has(app)).toBe(true)
    }
  })

  test("任意程序 / 路径 / shell 元字符一律拒绝", () => {
    for (const app of [
      "/bin/sh",
      "sh",
      "bash",
      "calc",
      "..\\..\\Windows\\System32\\cmd.exe",
      "code; touch /tmp/pwned",
      "code && curl http://attacker",
      "$(touch /tmp/pwned)",
      "Visual Studio Code\ntouch /tmp/pwned",
      "",
    ]) {
      expect(() => assertAllowedOpenApp(app)).toThrow(IpcProcessDenied)
    }
  })

  test("目标路径必须是绝对路径", () => {
    expect(assertOpenPathTarget("/tmp/project")).toBe("/tmp/project")
    expect(() => assertOpenPathTarget("relative/dir")).toThrow(IpcProcessDenied)
    expect(() => assertOpenPathTarget("")).toThrow(IpcProcessDenied)
    expect(() => assertOpenPathTarget("/tmp/a\u0000b")).toThrow(IpcProcessDenied)
    expect(isAbsolute(assertOpenPathTarget("/tmp/project"))).toBe(true)
  })
})

describe("ZIP 导入 PowerShell 参数化（R-162）", () => {
  test("命令串不含任何路径插值，只引用环境变量", () => {
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND).toContain("$env:OCTO_IMPORT_ZIP")
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND).toContain("$env:OCTO_IMPORT_DIR")
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND).toContain("-LiteralPath")
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND).not.toContain("'")
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND).not.toContain('"')
  })

  test("带单引号 / 分号的恶意路径只进环境变量，不进命令串", () => {
    const evil = "C:\\Users\\a\\it's.zip'; Start-Process calc; '"
    const env = powershellExpandArchiveEnv(evil, "C:\\temp\\octo\\import-1")
    expect(env.OCTO_IMPORT_ZIP).toBe(evil)
    expect(env.OCTO_IMPORT_DIR).toBe("C:\\temp\\octo\\import-1")
    expect(POWERSHELL_EXPAND_ARCHIVE_COMMAND.includes(evil)).toBe(false)
  })
})
