// 临时校验脚本：从 bridge 模板字符串中提取 JS 并做语法检查。
// 用法：bun run /tmp/check-bridges.ts <bridge 文件列表>（未传则检查全部已知 bridge）。
// 之所以需要它：bridge 是 TS 模板字符串，typecheck 只查外层 TS，不查内嵌 JS ——
// renderSavedPins 的结构破坏正是这样漏网的。
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"

const BRIDGES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["src/bridge-scripts/model-edit-bridge.ts", "src/bridge-scripts/comment.ts"]

let failed = 0
const dir = mkdtempSync(join(tmpdir(), "od-bridge-check-"))
const pkgRoot = join(import.meta.dir, "..")

for (const rel of BRIDGES) {
  const file = join(pkgRoot, rel)
  if (!existsSync(file)) {
    console.error(`✗ ${rel}: file not found`)
    failed++
    continue
  }
  const src = readFileSync(file, "utf8")
  // 提取所有反引号模板字符串内容（bridge 的导出形式为 `export const X = \`...\``）
  const matches = [...src.matchAll(/=\s*`((?:[^`\\]|\\.)*)`/g)]
  if (matches.length === 0) {
    console.error(`✗ ${rel}: no template literal found`)
    failed++
    continue
  }
  matches.forEach((m, i) => {
    let js = m[1]
    // 只检查 <script> 包裹的 JS bridge；CSS/纯文本模板（如 COMMENT_OUTLINE_CSS）跳过
    const scriptMatch = js.match(/^<script[^>]*>([\s\S]*)<\/script>$/)
    if (!scriptMatch) {
      console.log(`- ${rel} [${i}] skipped (non-script template, ${(js.length / 1024).toFixed(0)}KB)`)
      return
    }
    js = scriptMatch[1]
    const tmp = join(dir, `${rel.replace(/[/\\]/g, "_")}-${i}.js`)
    writeFileSync(tmp, js)
    try {
      execFileSync("bun", ["build", "--no-bundle", tmp], { stdio: "pipe" })
      console.log(`✓ ${rel} [${i}] syntax OK (${(js.length / 1024).toFixed(0)}KB)`)
    } catch (err) {
      console.error(`✗ ${rel} [${i}] SYNTAX ERROR:\n${(err as Error & { stderr?: Buffer }).stderr?.toString().slice(0, 1500) ?? String(err).slice(0, 1500)}`)
      failed++
    }
  })
}

process.exit(failed > 0 ? 1 : 0)
