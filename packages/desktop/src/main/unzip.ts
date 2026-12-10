// 最小 zip 解压（纯 JS，不依赖系统 unzip：Windows 上没有）。支持不压缩（0）和 deflate（8），不支持加密和 zip64。
import { inflateRawSync } from "node:zlib"

export type ZipEntry = { name: string; data: Buffer }

export function unzip(buf: Buffer): ZipEntry[] {
  // 找中央目录结束记录（从尾部往前找签名 0x06054b50）
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error("不是有效的 zip 文件")
  const count = buf.readUInt16LE(end + 10)
  let p = buf.readUInt32LE(end + 16)
  const out: ZipEntry[] = []
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 目录损坏")
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x0800 ? "utf8" : "latin1")
    p += 46 + nameLen + extraLen + commentLen
    if (flags & 0x1) throw new Error("不支持加密的 zip")
    if (name.endsWith("/")) continue
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("zip 文件头损坏")
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(start, start + compSize)
    if (method === 0) out.push({ name, data: Buffer.from(raw) })
    else if (method === 8) out.push({ name, data: inflateRawSync(raw) })
    else throw new Error(`不支持的压缩方式 ${method}：${name}`)
  }
  return out
}
