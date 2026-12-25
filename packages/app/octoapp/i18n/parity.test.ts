import { describe, expect, test } from "bun:test"
import { dict as en } from "./en"
import { dict as ar } from "./ar"
import { dict as br } from "./br"
import { dict as bs } from "./bs"
import { dict as da } from "./da"
import { dict as de } from "./de"
import { dict as es } from "./es"
import { dict as fr } from "./fr"
import { dict as ja } from "./ja"
import { dict as ko } from "./ko"
import { dict as no } from "./no"
import { dict as pl } from "./pl"
import { dict as ru } from "./ru"
import { dict as th } from "./th"
import { dict as zh } from "./zh"
import { dict as zht } from "./zht"
import { dict as tr } from "./tr"

const locales = [ar, br, bs, da, de, es, fr, ja, ko, no, pl, ru, th, tr, zh, zht]
const keys = ["command.session.previous.unseen", "command.session.next.unseen"] as const

describe("i18n parity", () => {
  test("non-English locales translate targeted unseen session keys", () => {
    for (const locale of locales) {
      for (const key of keys) {
        expect(locale[key]).toBeDefined()
        expect(locale[key]).not.toBe(en[key])
      }
    }
  })

  test("M12.1-6-1 every task key resolves in every locale through the English fallback", async () => {
    const { taskTextFallback } = await import("../components/agent-task-center/text")
    const taskKeys = Object.keys(taskTextFallback)
    expect(taskKeys.length).toBeGreaterThan(300)
    for (const locale of locales) {
      // `context/language.tsx` merges every locale over the English base, so a
      // locale without a `task.*` translation explicitly shows the English
      // value instead of an empty string. This test locks that contract.
      const resolved = { ...en, ...locale } as Record<string, string>
      for (const key of taskKeys) {
        expect(typeof resolved[key], `${key} is missing in a locale`).toBe("string")
        expect(resolved[key]?.length ?? 0, `${key} is empty`).toBeGreaterThan(0)
      }
    }
  })
  test("M13 native placeholders use the double-brace template syntax", () => {
    const singleBrace = /(^|[^{])\{[a-zA-Z][a-zA-Z0-9_.]*\}/
    for (const [locale, dict] of [["en", en], ["zh", zh]] as const) {
      for (const [key, value] of Object.entries(dict)) {
        if (!key.startsWith("native.")) continue
        expect(typeof value).toBe("string")
        expect(value, `${locale} ${key}`).not.toMatch(singleBrace)
      }
    }
  })

})
