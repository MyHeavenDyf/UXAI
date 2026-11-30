/**
 * proxy-secret.ts —— AES-256-GCM 信封加密 + DEK 经 safeStorage 包裹。
 * electron mock:用 wrapped: 前缀模拟 DPAPI 的"同机同用户可解"语义,
 * state.failDecrypt 模拟换机/换 OS 用户时解包失败。
 */
import { describe, expect, mock, test } from "bun:test"

const state = { failDecrypt: false }

const safeStorageMock = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`wrapped:${plain}`, "utf-8"),
  decryptString: (blob: Buffer) => {
    const text = blob.toString("utf-8")
    if (state.failDecrypt || !text.startsWith("wrapped:")) throw new Error("decryption failed")
    return text.slice("wrapped:".length)
  },
}
const electronMock = { safeStorage: safeStorageMock }
mock.module("electron", () => ({ ...electronMock, default: electronMock }))

const Secret = await import("./proxy-secret")

test("isProxyEncryptionAvailable 走 safeStorage 判定", () => {
  expect(Secret.isProxyEncryptionAvailable()).toBe(true)
})

describe("DEK 包裹", () => {
  test("generateDek 产出 32 字节,两次生成不同", () => {
    const a = Secret.generateDek()
    const b = Secret.generateDek()
    expect(a.length).toBe(32)
    expect(a.equals(b)).toBe(false)
  })

  test("wrapDek/unwrapDek 往返一致", () => {
    const dek = Secret.generateDek()
    const wrapped = Secret.wrapDek(dek)
    expect(Secret.unwrapDek(wrapped)?.equals(dek)).toBe(true)
  })

  test("unwrapDek 解包失败(模拟换机/DPAPI 用户变更)返回 undefined", () => {
    state.failDecrypt = true
    try {
      const dek = Secret.generateDek()
      expect(Secret.unwrapDek(Secret.wrapDek(dek))).toBeUndefined()
      expect(Secret.unwrapDek("not-base64-blob!!")).toBeUndefined()
    } finally {
      state.failDecrypt = false
    }
  })

  test("unwrapDek 解出的密钥长度非 32 拒收", () => {
    const shortDekEnc = safeStorageMock.encryptString("AAAA")
    expect(Secret.unwrapDek(Buffer.from(shortDekEnc).toString("base64"))).toBeUndefined()
  })
})

describe("信封加密", () => {
  test("加解密往返:特殊字符/中文/空串", () => {
    const dek = Secret.generateDek()
    for (const plain of ["user@hw", "p@:/'()!*中文密码", "", " ".repeat(64)]) {
      const envelope = Secret.encryptWithDek(dek, plain)
      expect(envelope.startsWith("enc.v1.aes-256-gcm.")).toBe(true)
      expect(Secret.decryptWithDek(dek, envelope)).toBe(plain)
    }
  })

  test("密文被篡改时 GCM 认证失败返回 undefined", () => {
    const dek = Secret.generateDek()
    const envelope = Secret.encryptWithDek(dek, "secret-password")
    const parts = envelope.split(".")
    // parts: enc, v1, aes-256-gcm, iv, tag, ct
    const flipLastByte = (b64: string) => {
      const buf = Buffer.from(b64, "base64")
      buf[buf.length - 1] ^= 0xff
      return buf.toString("base64")
    }
    expect(Secret.decryptWithDek(dek, [...parts.slice(0, 5), flipLastByte(parts[5])].join("."))).toBeUndefined()
    expect(Secret.decryptWithDek(dek, [...parts.slice(0, 4), flipLastByte(parts[4]), parts[5]].join("."))).toBeUndefined()
  })

  test("前缀/版本/算法不匹配拒解", () => {
    const dek = Secret.generateDek()
    expect(Secret.decryptWithDek(dek, "enc.v1.bogus-alg.YQ.YQ.YQ")).toBeUndefined()
    expect(Secret.decryptWithDek(dek, "enc.v2.aes-256-gcm.YQ.YQ.YQ")).toBeUndefined()
    expect(Secret.decryptWithDek(dek, "not-an-envelope")).toBeUndefined()
    expect(Secret.decryptWithDek(dek, "")).toBeUndefined()
  })

  test("错误的 DEK 解不出(密钥不匹配)", () => {
    const envelope = Secret.encryptWithDek(Secret.generateDek(), "secret-password")
    expect(Secret.decryptWithDek(Secret.generateDek(), envelope)).toBeUndefined()
  })
})
