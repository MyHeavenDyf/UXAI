/**
 * 语音听写 createVoiceInput 插字链路测试(主输入框与「修改选中区域」弹框共用)。
 *
 * 桌面 ASR 路径:startAsr/feedAsrChunk/onAsrResult 全走真实实现,仅 stub 浏览器侧
 * getUserMedia/AudioContext 与 window.api;断言转写文本插入各自实例的目标编辑器、
 * 中间结果展示、多实例互斥(同一时刻只有一个在录)与 Esc 停止。
 *
 * 运行(在 packages/app 下,需 browser 条件让 solid-js/web 解析到 DOM 构建,同 dialog-update-available.test.ts):
 * bun test --conditions=browser --preload ./happydom.ts ./octoapp/pages/make/components/voice-input.test.ts
 */
import { beforeEach, describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createRoot } from "solid-js"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "voice-input-test",
  setup(build) {
    build.onLoad({ filter: /(?:voice-input|octo-toast|icons\/index|icon-button|icon|tooltip)\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error(`Voice input could not be compiled: ${args.path}`)
      return { contents: result.code, loader: "ts" }
    })
  },
})

// 默认(node 条件)下 solid-js/web 解析到 server 构建,无法加载 DOM 组件,跳过(默认套件保持绿)
const solidWeb = (await import("solid-js/web")) as Record<string, unknown>
const domBuild = typeof solidWeb.use === "function"
const { createVoiceInput } = domBuild
  ? await import("./voice-input")
  : { createVoiceInput: undefined as unknown as typeof import("./voice-input").createVoiceInput }

type AsrResultEvent =
  | { type: "transcript"; sn: number; sentenceType: number; text: string }
  | { type: "error"; message: string }
  | { type: "closed" }

const asrHandlers = new Set<(event: AsrResultEvent) => void>()
const emitAsr = (event: AsrResultEvent) => asrHandlers.forEach((handler) => handler(event))

const makeTarget = () => {
  const target = {
    inserted: [] as string[],
    focusCount: 0,
    insertText: (text: string) => { target.inserted.push(text) },
    focus: () => { target.focusCount += 1 },
  }
  return target
}

class FakeAudioContext {
  destination = {}
  createMediaStreamSource() { return { connect() {}, disconnect() {} } }
  createAnalyser() { return { fftSize: 512, connect() {}, disconnect() {}, getByteTimeDomainData() {} } }
  createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null } }
  createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} } }
  close() { return Promise.resolve() }
}

const stubBrowserApis = () => {
  Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true, writable: true })
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    configurable: true,
    writable: true,
  })
}

const stubDesktopApi = () => {
  Object.defineProperty(window, "api", {
    value: {
      startAsr: async () => ({ ok: true }),
      feedAsrChunk: async () => {},
      finishAsr: async () => {},
      onAsrResult: (cb: (event: AsrResultEvent) => void) => {
        asrHandlers.add(cb)
        return () => asrHandlers.delete(cb)
      },
    },
    configurable: true,
    writable: true,
  })
}

const mountInputs = () => {
  const composerTarget = makeTarget()
  const dialogTarget = makeTarget()
  const app = createRoot((dispose) => {
    const composer = createVoiceInput({ getTarget: () => composerTarget, disabled: () => false })
    const dialog = createVoiceInput({ getTarget: () => dialogTarget, disabled: () => false })
    return { composer, dialog, dispose }
  })
  return { composerTarget, dialogTarget, composer: app.composer, dialog: app.dialog, dispose: app.dispose }
}

const it = domBuild ? test : test.skip

describe("createVoiceInput", () => {
  beforeEach(() => {
    asrHandlers.clear()
    stubBrowserApis()
    stubDesktopApi()
  })

  it("弹框实例录音:中间结果展示、整句插入弹框编辑器,不影响主输入框", async () => {
    const app = mountInputs()
    try {
      await Bun.sleep(10)
      await app.dialog.toggle()
      expect(app.dialog.recording()).toBe(true)
      expect(app.dialogTarget.focusCount).toBe(1)

      emitAsr({ type: "transcript", sn: 1, sentenceType: 0, text: "把标题改成" })
      expect(app.dialog.partial()).toBe("把标题改成")
      expect(app.dialogTarget.inserted).toEqual([])

      emitAsr({ type: "transcript", sn: 2, sentenceType: 1, text: "蓝色" })
      expect(app.dialogTarget.inserted).toEqual(["蓝色"])
      expect(app.dialog.partial()).toBe("")
      expect(app.composerTarget.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("主输入框先录音,弹框开启时互斥:只保留弹框,转写只进弹框编辑器", async () => {
    const app = mountInputs()
    try {
      await Bun.sleep(10)
      await app.composer.toggle()
      expect(app.composer.recording()).toBe(true)

      await app.dialog.toggle()
      expect(app.composer.recording()).toBe(false)
      expect(app.dialog.recording()).toBe(true)

      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "修改选中区域" })
      expect(app.dialogTarget.inserted).toEqual(["修改选中区域"])
      expect(app.composerTarget.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("Esc 停止当前录音实例", async () => {
    const app = mountInputs()
    try {
      await Bun.sleep(10)
      await app.dialog.toggle()
      expect(app.dialog.recording()).toBe(true)

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
      await Bun.sleep(10)
      expect(app.dialog.recording()).toBe(false)
      expect(app.dialog.partial()).toBe("")
    } finally {
      app.dispose()
    }
  })

  it("stop() 停止录音并丢弃后续转写(切换 session 场景)", async () => {
    const app = mountInputs()
    try {
      await Bun.sleep(10)
      await app.dialog.toggle()
      expect(app.dialog.recording()).toBe(true)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 0, text: "中间结果" })
      expect(app.dialog.partial()).toBe("中间结果")

      app.dialog.stop()
      expect(app.dialog.recording()).toBe(false)
      expect(app.dialog.partial()).toBe("")

      emitAsr({ type: "transcript", sn: 2, sentenceType: 1, text: "迟到文本" })
      expect(app.dialogTarget.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("Ctrl+Shift+D 跳过不可见入口(隐藏 tab 弹框),路由到可见输入框", async () => {
    const visibleTarget = makeTarget()
    const hiddenTarget = makeTarget()
    const app = createRoot((dispose) => {
      const visible = createVoiceInput({ getTarget: () => visibleTarget })
      const hidden = createVoiceInput({ getTarget: () => hiddenTarget, visible: () => false })
      return { visible, hidden, dispose }
    })
    try {
      await Bun.sleep(10)
      window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "d" }))
      await Bun.sleep(20)
      expect(app.visible.recording()).toBe(true)
      expect(app.hidden.recording()).toBe(false)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "可见目标" })
      expect(visibleTarget.inserted).toEqual(["可见目标"])
      expect(hiddenTarget.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("启动过程中 stop() 取消启动:释放麦克风流,不进入录音态", async () => {
    const target = makeTarget()
    let grantMic: ((stream: { getTracks: () => Array<{ stop: () => void }> }) => void) = () => {}
    const micGate = new Promise<{ getTracks: () => Array<{ stop: () => void }> }>((resolve) => { grantMic = resolve })
    const stoppedTracks: number[] = []
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: () => micGate },
      configurable: true,
      writable: true,
    })
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      const toggling = app.voice.toggle()
      await Bun.sleep(10)
      app.voice.stop()
      grantMic({ getTracks: () => [{ stop: () => { stoppedTracks.push(1) } }] })
      await toggling
      await Bun.sleep(10)
      expect(app.voice.recording()).toBe(false)
      expect(stoppedTracks).toEqual([1])
      expect(target.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("授权弹框被用户关掉(askMicAccess 永不 settle):再次点击重新发起授权,不卡死按钮", async () => {
    const target = makeTarget()
    let askCount = 0
    let answerAsk: ((granted: boolean) => void) | undefined
    Object.defineProperty(window, "api", {
      value: {
        getMicAccess: async () => false,
        askMicAccess: () => {
          askCount += 1
          return askCount === 1
            ? new Promise<boolean>(() => {})
            : new Promise<boolean>((resolve) => { answerAsk = resolve })
        },
        startAsr: async () => ({ ok: true }),
        feedAsrChunk: async () => {},
        finishAsr: async () => {},
        onAsrResult: (cb: (event: AsrResultEvent) => void) => {
          asrHandlers.add(cb)
          return () => asrHandlers.delete(cb)
        },
      },
      configurable: true,
      writable: true,
    })
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      const firstToggle = app.voice.toggle()
      await Bun.sleep(10)
      expect(askCount).toBe(1)
      expect(app.voice.recording()).toBe(false)

      await app.voice.toggle()
      await Bun.sleep(10)
      expect(askCount).toBe(2)

      answerAsk?.(true)
      await firstToggle
      await Bun.sleep(20)
      expect(app.voice.recording()).toBe(true)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "重试成功" })
      expect(target.inserted).toEqual(["重试成功"])
    } finally {
      app.dispose()
    }
  })

  it("disabled 时无法开始录音", async () => {
    const target = makeTarget()
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target, disabled: () => true })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.voice.toggle()
      expect(app.voice.recording()).toBe(false)
      expect(target.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("两实例并发启动互斥:后启动者取消先启动者并释放其麦克风流,只有后者进入录音态", async () => {
    const targetA = makeTarget()
    const targetB = makeTarget()
    const gates: Array<(stream: { getTracks: () => Array<{ stop: () => void }> }) => void> = []
    const stopped: string[] = []
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          new Promise<{ getTracks: () => Array<{ stop: () => void }> }>((resolve) => {
            gates.push(resolve)
          }),
      },
      configurable: true,
      writable: true,
    })
    const app = createRoot((dispose) => {
      const a = createVoiceInput({ getTarget: () => targetA })
      const b = createVoiceInput({ getTarget: () => targetB })
      return { a, b, dispose }
    })
    try {
      await Bun.sleep(10)
      const toggleA = app.a.toggle()
      await Bun.sleep(10)
      // A 正在等 getUserMedia(启动中,recording 仍为 false):B 的启动必须先取消 A
      const toggleB = app.b.toggle()
      await Bun.sleep(10)

      gates[0]({ getTracks: () => [{ stop: () => { stopped.push("A") } }] })
      await Bun.sleep(10)
      gates[1]({ getTracks: () => [{ stop: () => { stopped.push("B") } }] })
      await Promise.all([toggleA, toggleB])
      await Bun.sleep(20)

      expect(app.a.recording()).toBe(false)
      expect(app.b.recording()).toBe(true)
      expect(stopped).toEqual(["A"])

      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "后启动者" })
      expect(targetB.inserted).toEqual(["后启动者"])
      expect(targetA.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("AudioContext 初始化失败:释放麦克风流并结束 ASR 会话(finishAsr),不进入录音态", async () => {
    const target = makeTarget()
    const stopped: string[] = []
    const finishCalls: string[] = []
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped.push("mic") } }] }) },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, "api", {
      value: {
        startAsr: async () => ({ ok: true }),
        feedAsrChunk: async () => {},
        finishAsr: async () => { finishCalls.push("finish") },
        onAsrResult: (cb: (event: AsrResultEvent) => void) => {
          asrHandlers.add(cb)
          return () => asrHandlers.delete(cb)
        },
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, "AudioContext", {
      value: class {
        constructor() { throw new Error("no audio device") }
      },
      configurable: true,
      writable: true,
    })
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.voice.toggle()
      await Bun.sleep(10)
      expect(app.voice.recording()).toBe(false)
      expect(stopped).toEqual(["mic"])
      // ASR 会话已建立,本地音频链路失败必须 best-effort 结束服务端会话
      expect(finishCalls).toEqual(["finish"])
      expect(target.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("startAsr 抛异常:释放麦克风流,不进入录音态", async () => {
    const target = makeTarget()
    const stopped: string[] = []
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped.push("mic") } }] }) },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, "api", {
      value: {
        startAsr: async () => { throw new Error("ipc rejected") },
        feedAsrChunk: async () => {},
        finishAsr: async () => {},
        onAsrResult: (cb: (event: AsrResultEvent) => void) => {
          asrHandlers.add(cb)
          return () => asrHandlers.delete(cb)
        },
      },
      configurable: true,
      writable: true,
    })
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.voice.toggle()
      await Bun.sleep(10)
      expect(app.voice.recording()).toBe(false)
      expect(stopped).toEqual(["mic"])
      expect(target.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("ASR error 事件(WSS 异常):停止录音并清空中间结果", async () => {
    const target = makeTarget()
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.voice.toggle()
      expect(app.voice.recording()).toBe(true)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 0, text: "中间" })
      expect(app.voice.partial()).toBe("中间")

      emitAsr({ type: "error", message: "语音识别服务连接失败" })
      await Bun.sleep(10)
      expect(app.voice.recording()).toBe(false)
      expect(app.voice.partial()).toBe("")

      emitAsr({ type: "transcript", sn: 2, sentenceType: 1, text: "断开后文本" })
      expect(target.inserted).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it("正常停止(点停止按钮/Esc)后 flush 窗口内迟到的最终句仍插入,会话关闭后不再接收", async () => {
    const target = makeTarget()
    const app = createRoot((dispose) => {
      const voice = createVoiceInput({ getTarget: () => target })
      return { voice, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.voice.toggle()
      expect(app.voice.recording()).toBe(true)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "第一句" })
      expect(target.inserted).toEqual(["第一句"])

      // 立即点停止:ASR 在途转写延迟数秒才补发
      await app.voice.toggle()
      expect(app.voice.recording()).toBe(false)

      emitAsr({ type: "transcript", sn: 2, sentenceType: 0, text: "迟到中间态" })
      expect(app.voice.partial()).toBe("")
      emitAsr({ type: "transcript", sn: 2, sentenceType: 1, text: "迟到句" })
      expect(target.inserted).toEqual(["第一句", "迟到句"])

      // closed 之后会话彻底结束,更晚的事件丢弃
      emitAsr({ type: "closed" })
      emitAsr({ type: "transcript", sn: 3, sentenceType: 1, text: "更晚句" })
      expect(target.inserted).toEqual(["第一句", "迟到句"])
    } finally {
      app.dispose()
    }
  })

  it("新实例开始录音会终止旧实例的 flush 窗口:迟到转写不会被重复消费", async () => {
    const targetA = makeTarget()
    const targetB = makeTarget()
    const app = createRoot((dispose) => {
      const a = createVoiceInput({ getTarget: () => targetA })
      const b = createVoiceInput({ getTarget: () => targetB })
      return { a, b, dispose }
    })
    try {
      await Bun.sleep(10)
      await app.a.toggle()
      expect(app.a.recording()).toBe(true)
      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "A的句子" })

      await app.a.toggle() // A 正常停止,flush 窗口开启
      expect(app.a.recording()).toBe(false)

      // B 立即开始(全局互斥同时硬停止 A 的 flush 窗口)
      await app.b.toggle()
      expect(app.b.recording()).toBe(true)

      emitAsr({ type: "transcript", sn: 1, sentenceType: 1, text: "B会话的句子" })
      expect(targetB.inserted).toEqual(["B会话的句子"])
      expect(targetA.inserted).toEqual(["A的句子"])
    } finally {
      app.dispose()
    }
  })
})
