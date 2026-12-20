import { describe, expect, test } from "bun:test"
import { contentVersion } from "./file-version"

describe("content versions", () => {
  test("hashes text and base64 bytes through the same SHA-256 prefix", async () => {
    expect(await contentVersion("hello")).toBe("2cf24dba5fb0a30e")
    expect(await contentVersion("aGVsbG8=", "base64")).toBe("2cf24dba5fb0a30e")
    expect(await contentVersion("hello!")).not.toBe(await contentVersion("hello"))
  })
})
