import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

const authFile = () => process.env.OCTO_MCP_AUTH_FILE || join(homedir(), ".config", "octo", "mcp-auth.json")

/** 读取现有登录态记录（兼容 BOM；文件缺失或损坏返回 null） */
function readPreviousAuth(): { uiplusToken: string; uiplusCookie: string } | null {
  try {
    const previous = JSON.parse(readFileSync(authFile(), "utf-8").replace(/^\uFEFF/, "")) as unknown
    if (!isRecord(previous)) return null
    const uiplusToken = typeof previous.uiplusToken === "string" ? previous.uiplusToken : ""
    const uiplusCookie = typeof previous.uiplusCookie === "string" ? previous.uiplusCookie : ""
    if (!uiplusToken && !uiplusCookie) return null
    return { uiplusToken, uiplusCookie }
  } catch {
    // 首次写入或旧文件损坏，视为无旧值
    return null
  }
}

/** 同步等待（rename 重试间隙，主进程内短暂阻塞用） */
function syncSleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * rename 覆盖目标文件。Windows 下目标正被其它进程读取（Node 打开文件不带 FILE_SHARE_DELETE）时
 * 可能 EPERM，短间隔重试通常即可恢复；重试仍失败抛出，由调用方告警。
 */
function renameWithRetry(tempPath: string, filePath: string, attempts = 3, delayMs = 100) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      renameSync(tempPath, filePath)
      return
    } catch (error) {
      if (attempt === attempts) throw error
      syncSleep(delayMs)
    }
  }
}

/**
 * 写入登录态文件供本机 octo-d2c MCP 等工具免登录复用（uiplusToken / uiplusCookie）。
 * 写入点有两类：
 * 1. auth-login.ts 在拿到登录态的源头就地调用——登录成功 / 定时 token 刷新 / 启动校验
 *    三条链路走主进程 net.fetch，不经过窗口 session 的 webRequest，必须在此落盘；
 * 2. windows.ts 的响应头登录态同步点（writeLocalStorageAuth）作为补充，镜像渲染进程
 *    请求响应中的登录态（与 localStorage 同频，可追加新下发的 cookie）。
 * Cookie 传空表示沿用文件中旧值（refresh 响应通常不重发 set-cookie）；
 * token 传空时仅在文件已有记录可合并的情况下用新 cookie 更新（响应头单独下发 cookie
 * 的场景），避免凭空写入半份登录态；两个值都无新旧可用时不写。
 * 写失败仅告警，不影响主流程。
 */
export function writeMcpAuthFile(uiplusToken: string, uiplusCookie = "") {
  try {
    const filePath = authFile()
    const previous = readPreviousAuth()
    if (!uiplusToken && !(previous?.uiplusToken && uiplusCookie)) return
    mkdirSync(dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      writeFileSync(tempPath, JSON.stringify({
        uiplusToken: uiplusToken || previous?.uiplusToken || "",
        uiplusCookie: uiplusCookie || previous?.uiplusCookie || "",
        updatedAt: new Date().toISOString(),
      }), { mode: 0o600 })
      renameWithRetry(tempPath, filePath)
    } catch (error) {
      try { unlinkSync(tempPath) } catch { /* 已 rename 成功或临时文件不存在 */ }
      throw error
    }
  } catch (error) {
    console.warn("[Auth] 写入 MCP 登录态文件失败", error)
  }
}

/** 删除登录态文件（仅登出时调用；应用退出不删除：token 在服务端仍有效，MCP 可继续复用） */
export function deleteMcpAuthFile() {
  try {
    unlinkSync(authFile())
  } catch {
    // 文件不存在视为已清理
  }
}