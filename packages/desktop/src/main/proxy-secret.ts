import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import electron from "electron"

// 信封加密:数据密钥(DEK)做 AES-256-GCM,DEK 本身由 OS 密钥(DPAPI/Keychain/libsecret,
// 即 safeStorage)包裹后落盘 —— 密文格式自控可版本化,OS 密钥从不落地。
// 本模块只能在主进程 import:utilityProcess(sidecar)里拿不到 safeStorage,导入 electron 会炸。
// 用 default 导入 + 调用点取 electron.safeStorage 而非顶层解构/具名导入:
// bun test 多文件各自 mock.module("electron") 时,(a) 具名导入在 link 期校验真实
// CJS electron 的导出会直接报错;(b) 顶层解构会把首个 mock 快照下来,后续文件的
// mock 替换不生效。调用点访问两者都规避。

const ENVELOPE_PREFIX = "enc.v1.aes-256-gcm"
const IV_LENGTH = 12
const TAG_LENGTH = 16
const DEK_LENGTH = 32

export function isProxyEncryptionAvailable(): boolean {
  try {
    return electron.safeStorage.isEncryptionAvailable()
  } catch {
    // app ready 之前调用会抛错,按不可用处理(ready 后由调用方补做)
    return false
  }
}

export function generateDek(): Buffer {
  return randomBytes(DEK_LENGTH)
}

export function wrapDek(dek: Buffer): string {
  if (!isProxyEncryptionAvailable()) {
    throw new Error("safeStorage 不可用,无法包裹数据密钥")
  }
  const wrapped = electron.safeStorage.encryptString(dek.toString("base64"))
  return Buffer.from(wrapped).toString("base64")
}

export function unwrapDek(dekEnc: string): Buffer | undefined {
  try {
    const dekBase64 = electron.safeStorage.decryptString(Buffer.from(dekEnc, "base64"))
    const dek = Buffer.from(dekBase64, "base64")
    if (dek.length !== DEK_LENGTH) return undefined
    return dek
  } catch {
    // 换机/换 OS 用户/文件损坏:DPAPI 解包失败
    return undefined
  }
}

export function encryptWithDek(dek: Buffer, plain: string): string {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv("aes-256-gcm", dek, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    ENVELOPE_PREFIX,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(".")
}

export function decryptWithDek(dek: Buffer, envelope: string): string | undefined {
  try {
    const parts = envelope.split(".")
    if (parts.length !== 6 || parts.slice(0, 3).join(".") !== ENVELOPE_PREFIX) return undefined
    const iv = Buffer.from(parts[3], "base64")
    const tag = Buffer.from(parts[4], "base64")
    const ciphertext = Buffer.from(parts[5], "base64")
    if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) return undefined
    const decipher = createDecipheriv("aes-256-gcm", dek, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return plain.toString("utf8")
  } catch {
    // GCM 认证失败(密文被篡改)或格式异常
    return undefined
  }
}
