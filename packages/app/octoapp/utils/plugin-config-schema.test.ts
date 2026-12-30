import { describe, expect, test } from "bun:test"
import { pluginConfigDraft, pluginConfigFields, pluginConfigParse } from "./plugin-config-schema"

/** The envelope `Schema.object({ … }).toJSON()` produces (schemastery 3.20, as DSH serializes it). */
const envelope = {
  uid: 34,
  refs: {
    "3": { type: "string", meta: { default: "x", description: "Name", volatile: true } },
    "9": { type: "number", meta: { min: 1, max: 9, step: 1, default: 2, volatile: true } },
    "12": { type: "boolean", meta: { default: false, volatile: true } },
    "15": { type: "const", meta: { required: true }, value: "a" },
    "17": { type: "const", meta: { required: true }, value: "b" },
    "19": { type: "union", meta: { default: "a", volatile: true }, list: [15, 17] },
    "20": { type: "string", meta: {} },
    "23": { type: "array", meta: { default: [], volatile: true }, inner: 20 },
    "26": { type: "string", meta: { role: "secret", volatile: true } },
    "31": { type: "object", meta: { default: {}, volatile: true }, dict: { "29": 29 } },
    "29": { type: "string", meta: { default: "v", volatile: true } },
    "33": { type: "string", meta: { default: "ordinary" } },
    "34": {
      type: "object",
      meta: { default: {} },
      dict: { name: 3, n: 9, b: 12, e: 19, arr: 23, secret: 26, nested: 31, plain: 33 },
    },
  },
}

describe("plugin config schema (DSH schemastery envelope)", () => {
  test("lists the live fields in declaration order and skips ordinary ones", () => {
    expect(pluginConfigFields(envelope).map((field) => [field.path, field.kind])).toEqual([
      ["name", "text"],
      ["n", "number"],
      ["b", "boolean"],
      ["e", "select"],
      ["arr", "lines"],
      ["secret", "text"],
      ["nested", "json"],
    ])
  })

  test("carries the constraints a form needs", () => {
    const [name, count, , choice, , secret] = pluginConfigFields(envelope)
    expect(name).toMatchObject({ description: "Name", secret: false })
    expect(count).toMatchObject({ min: 1, max: 9, step: 1 })
    expect(choice).toMatchObject({ options: ["a", "b"] })
    expect(secret).toMatchObject({ secret: true })
  })

  test("reads the projected form DSH's settings.describe() returns: live fields only, no volatile markers", () => {
    // Captured from a real DSH 0.3.0-rc.2 runtime (settings.describe with redactSecrets).
    const projected = {
      uid: 7566,
      refs: {
        "7565": { type: "string", meta: { default: "hello" } },
        "7566": { type: "object", meta: { default: {} }, dict: { greeting: 7565 } },
      },
    }
    expect(pluginConfigFields(projected)).toEqual([{ kind: "text", path: "greeting", label: "greeting", secret: false }])
  })

  test("tolerates a missing or foreign schema", () => {
    expect(pluginConfigFields(undefined)).toEqual([])
    expect(pluginConfigFields({ uid: 1, refs: {} })).toEqual([])
    expect(pluginConfigFields({ uid: "x", refs: { x: { type: "string" } } })).toEqual([])
  })

  test("parses edits against the field's rules", () => {
    const [, count, , choice, lines] = pluginConfigFields(envelope)
    expect(pluginConfigParse(count!, "5", 2)).toEqual({ ok: true, value: 5 })
    expect(pluginConfigParse(count!, "99", 2)).toEqual({ ok: false })
    expect(pluginConfigParse(count!, "", 2)).toEqual({ ok: false })
    expect(pluginConfigParse(choice!, "b", "a")).toEqual({ ok: true, value: "b" })
    expect(pluginConfigParse(choice!, "zzz", "a")).toEqual({ ok: false })
    expect(pluginConfigParse(lines!, "a\n\n b \n", [])).toEqual({ ok: true, value: ["a", "b"] })
  })

  test("an empty secret edit keeps the stored secret and a set one is never shown", () => {
    const secret = pluginConfigFields(envelope).find((field) => field.path === "secret")!
    expect(pluginConfigDraft(secret, { secret: "hidden" })).toMatchObject({ text: "", value: "hidden" })
    expect(pluginConfigParse(secret, "", "hidden")).toEqual({ ok: true, value: "hidden" })
    expect(pluginConfigParse(secret, "new", "hidden")).toEqual({ ok: true, value: "new" })
  })

  test("a boolean draft follows the toggle, not the stored value", () => {
    const toggle = pluginConfigFields(envelope).find((field) => field.kind === "boolean")!
    expect(pluginConfigParse(toggle, "true", false)).toEqual({ ok: true, value: true })
    expect(pluginConfigParse(toggle, "false", true)).toEqual({ ok: true, value: false })
    expect(pluginConfigParse(toggle, "", true)).toEqual({ ok: true, value: true })
  })
})
