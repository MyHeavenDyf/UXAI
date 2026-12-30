// 测试辅助(子进程):以独立进程持有指定锁文件 holdMs 毫秒后释放。
// 用于验证 clear() 在锁被其他进程占用时等待重试、释放后完成清理——
// 持锁方必须是独立进程:clear 的同步等待会阻塞本线程的定时器。
import fs from "node:fs"

const [lockPath, holdMs] = process.argv.slice(2)
if (!lockPath || !holdMs) process.exit(1)
try {
  fs.writeFileSync(lockPath, `${process.pid}-holder`, { flag: "wx" })
} catch {
  process.exit(2) // 锁已被其他持有者占用
}
Bun.sleepSync(Number(holdMs))
fs.rmSync(lockPath, { force: true })
