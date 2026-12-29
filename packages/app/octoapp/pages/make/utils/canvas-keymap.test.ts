import { describe, expect, test } from "bun:test"

import { attachCanvasKeymap, type CanvasKeymapHandlers } from "./canvas-keymap"

function dispatch(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(ev)
  return ev
}

function withTarget(fn: (el: HTMLElement) => void) {
  const el = document.createElement("div")
  document.body.appendChild(el)
  fn(el)
  document.body.removeChild(el)
}

describe("attachCanvasKeymap", () => {
  test("mod+Z / mod+Shift+Z / mod+Y 撤销重做并 preventDefault", () => {
    withTarget((el) => {
      let undo = 0
      let redo = 0
      const h: CanvasKeymapHandlers = { onUndo: () => undo++, onRedo: () => redo++ }
      attachCanvasKeymap(el, h, () => true)
      const e1 = dispatch(el, { key: "z", metaKey: true })
      expect(e1.defaultPrevented).toBe(true)
      expect(undo).toBe(1)
      dispatch(el, { key: "z", metaKey: true, shiftKey: true })
      expect(redo).toBe(1)
      dispatch(el, { key: "y", ctrlKey: true })
      expect(redo).toBe(2)
    })
  })

  test("mod+S 与 mod+D 被 preventDefault", () => {
    withTarget((el) => {
      let save = 0
      let dup = 0
      attachCanvasKeymap(el, { onManualSave: () => save++, onDuplicateSelection: () => dup++ }, () => true)
      expect(dispatch(el, { key: "s", metaKey: true }).defaultPrevented).toBe(true)
      expect(dispatch(el, { key: "d", ctrlKey: true }).defaultPrevented).toBe(true)
      expect(save).toBe(1)
      expect(dup).toBe(1)
    })
  })

  test("单字母工具键：V/H/C/P/I 与 /（preventDefault）", () => {
    withTarget((el) => {
      const calls: string[] = []
      attachCanvasKeymap(
        el,
        {
          onSetTool: (t) => calls.push(`tool:${t}`),
          onToggleInteractionMode: () => calls.push("mode"),
          onTogglePropsPanel: () => calls.push("props"),
          onOpenAsk: () => calls.push("ask"),
        },
        () => true,
      )
      dispatch(el, { key: "v" })
      dispatch(el, { key: "h" })
      dispatch(el, { key: "c" })
      dispatch(el, { key: "p" })
      dispatch(el, { key: "i" })
      expect(calls).toEqual(["tool:select", "tool:hand", "tool:comment", "mode", "props"])
      const slash = dispatch(el, { key: "/" })
      expect(slash.defaultPrevented).toBe(true)
      expect(calls).toContain("ask")
    })
  })

  test("Alt+↑/↓ 上移下移", () => {
    withTarget((el) => {
      const dirs: string[] = []
      attachCanvasKeymap(el, { onMoveSelection: (d) => dirs.push(d) }, () => true)
      dispatch(el, { key: "ArrowUp", altKey: true })
      dispatch(el, { key: "ArrowDown", altKey: true })
      expect(dirs).toEqual(["up", "down"])
    })
  })

  test("Delete / Backspace / Esc / Enter", () => {
    withTarget((el) => {
      let del = 0
      let esc = 0
      let enter = 0
      attachCanvasKeymap(
        el,
        { onDeleteSelection: () => del++, onEscape: () => esc++, onEnter: () => enter++ },
        () => true,
      )
      dispatch(el, { key: "Delete" })
      dispatch(el, { key: "Backspace" })
      dispatch(el, { key: "Escape" })
      dispatch(el, { key: "Enter" })
      expect(del).toBe(2)
      expect(esc).toBe(1)
      expect(enter).toBe(1)
    })
  })

  test("缩放：mod+ +/-/0 与 Shift+1", () => {
    withTarget((el) => {
      const calls: string[] = []
      attachCanvasKeymap(
        el,
        { onZoomIn: () => calls.push("in"), onZoomOut: () => calls.push("out"), onZoomReset: () => calls.push("reset"), onZoomFit: () => calls.push("fit") },
        () => true,
      )
      dispatch(el, { key: "=", metaKey: true })
      dispatch(el, { key: "+", metaKey: true, shiftKey: true })
      dispatch(el, { key: "-", metaKey: true })
      dispatch(el, { key: "0", metaKey: true })
      dispatch(el, { code: "Digit1", key: "!", shiftKey: true })
      expect(calls).toEqual(["in", "in", "out", "reset", "fit"])
    })
  })

  test("输入框/textarea/contenteditable 焦点时不处理", () => {
    withTarget((el) => {
      let undo = 0
      attachCanvasKeymap(el, { onUndo: () => undo++ }, () => true)
      const input = document.createElement("input")
      el.appendChild(input)
      const ev = new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true })
      input.dispatchEvent(ev)
      expect(undo).toBe(0)
      const ta = document.createElement("textarea")
      el.appendChild(ta)
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      expect(undo).toBe(0)
      const ce = document.createElement("div")
      ce.setAttribute("contenteditable", "true")
      el.appendChild(ce)
      ce.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }))
      expect(undo).toBe(0)
    })
  })

  test("enabled=false 时忽略全部按键", () => {
    withTarget((el) => {
      let undo = 0
      attachCanvasKeymap(el, { onUndo: () => undo++ }, () => false)
      dispatch(el, { key: "z", metaKey: true })
      expect(undo).toBe(0)
    })
  })

  test("detach 后不再响应", () => {
    withTarget((el) => {
      let undo = 0
      const detach = attachCanvasKeymap(el, { onUndo: () => undo++ }, () => true)
      detach()
      dispatch(el, { key: "z", metaKey: true })
      expect(undo).toBe(0)
    })
  })

  test("带修饰键的字母不触发工具键（如 Cmd+C 复制）", () => {
    withTarget((el) => {
      const calls: string[] = []
      attachCanvasKeymap(el, { onSetTool: (t) => calls.push(t), onEscape: () => calls.push("esc") }, () => true)
      dispatch(el, { key: "c", metaKey: true })
      dispatch(el, { key: "v", ctrlKey: true })
      dispatch(el, { key: "h", altKey: true })
      dispatch(el, { key: "p", shiftKey: true })
      expect(calls).toEqual([])
    })
  })
})
