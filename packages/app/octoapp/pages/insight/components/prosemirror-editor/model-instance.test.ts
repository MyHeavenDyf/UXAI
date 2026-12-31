import { describe, expect, test } from "bun:test"
import { EditorState } from "prosemirror-state"
import { docFromJSON, editorSchema } from "./schema"

// prosemirror-transform 依赖 prosemirror-model ^1.26.0，而 app 曾钉 1.25.11，
// bun 于是装出两份实例：schema 造出的 Fragment 交给 transaction 时，transform 侧的
// `instanceof Fragment` 判定失败 → "Can not convert <paragraph> to a Fragment"。
// 依赖图必须只有一份 prosemirror-model（根 package.json overrides 锁定），这里跨包边界锁死该不变量：
// 一旦又出现第二份，replaceDoc 这类「整段 Fragment 交给 transaction」的路径会直接抛 RangeError。
describe("prosemirror-model 单实例", () => {
  test("schema 的 Fragment 能整段交给 transaction（replaceDoc / 草稿恢复走这条）", () => {
    const state = EditorState.create({
      schema: editorSchema,
      doc: editorSchema.nodes.doc.create(null, editorSchema.nodes.paragraph.create()),
    })
    const restored = docFromJSON({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] })
    const tr = state.tr.replaceWith(0, state.doc.content.size, restored.content)
    expect(state.apply(tr).doc.textContent).toBe("hi")
  })
})
