// 测试辅助(子进程):对指定作用域连续写入 rounds 条记忆。
// 用于验证多进程并发写入与清空时不会出现部分覆盖或索引损坏。
// 清空期间的 scope-cleared / 锁超时属于预期结果,按失败计数后继续;
// 输出 JSON({ written, rejections }) 供测试断言与排查。
import { MemoryScopeID, applyActionsDetailed } from "@/memory/persist"

const [scope, rounds] = process.argv.slice(2)
if (!scope || !rounds) process.exit(1)
let written = 0
const rejections: Record<string, number> = {}
for (let i = 0; i < Number(rounds); i++) {
  const result = await applyActionsDetailed(
    MemoryScopeID.make(scope),
    [{ action: "create", type: "project", topic: `w_${i}`, content: `并发写入 ${i}`, summary: "s" }],
    Date.now(),
  ).catch((error) => ({ applied: 0, rejections: [{ index: 0, action: "create", topic: `w_${i}`, reason: `thrown:${String(error)}` }] }))
  written += result.applied
  for (const rejection of result.rejections) rejections[rejection.reason] = (rejections[rejection.reason] ?? 0) + 1
}
console.log(JSON.stringify({ written, rejections }))
