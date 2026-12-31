import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createFollowScroll } from "@opencode-ai/ui/hooks"

// Fake ResizeObserver:手动 fire,绕开 happy-dom 不真实的尺寸观察。
// 需要带 target 的非空 entries(primitive 包装器按 entry 遍历并按尺寸变化过滤),
// 高度逐次递增以绕开 previousMap 的"尺寸未变则跳过"去重。
const roFires: Array<() => void> = []
class FakeResizeObserver {
  callback: ResizeObserverCallback
  observed = new Set<Element>()
  counter = 0
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    roFires.push(() => {
      for (const el of this.observed) {
        this.counter += 1
        this.callback(
          [{ target: el, contentRect: { width: 0, height: this.counter } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        )
      }
    })
  }
  observe(el: Element) {
    this.observed.add(el)
  }
  unobserve(el: Element) {
    this.observed.delete(el)
  }
  disconnect() {
    this.observed.clear()
  }
}
const globals = globalThis as unknown as Record<string, unknown>
globals.ResizeObserver = FakeResizeObserver
;(globals.window as unknown as Record<string, unknown>).ResizeObserver = FakeResizeObserver

const fireResizeObservers = () => {
  for (const fire of roFires) fire()
}

// 固定几何:scrollHeight 2000 / clientHeight 500 → 底部 scrollTop = 1500。
// scrollTop 用浏览器语义(落在 [0, scrollHeight-clientHeight])覆盖——happy-dom 不 clamp。
const SCROLL_HEIGHT = 2000
const CLIENT_HEIGHT = 500
const BOTTOM = SCROLL_HEIGHT - CLIENT_HEIGHT

const makeViewport = () => {
  const el = document.createElement("div")
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => SCROLL_HEIGHT })
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => CLIENT_HEIGHT })
  let top = 0
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value) => {
      top = Math.max(0, Math.min(value, BOTTOM))
    },
  })
  document.body.appendChild(el)
  return el
}

// createEffect 在 createRoot 下异步 flush(事件监听/RO 挂载都在其后)——真实浏览器无
// 此问题,这里用显式屏障保证各用例时序确定
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const mount = async () => {
  const vp = makeViewport()
  const content = document.createElement("div")
  vp.appendChild(content)
  roFires.length = 0
  const handle = createRoot((dispose) => {
    const scroll = createFollowScroll()
    scroll.scrollRef(vp)
    scroll.contentRef(content)
    return { scroll, dispose }
  })
  await flush()
  return { vp, content, ...handle }
}

test("默认跟随,lockBottom 立即锁底", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    expect(scroll.follow()).toBe(true)
    expect(vp.scrollTop).toBe(0)
    scroll.lockBottom()
    expect(vp.scrollTop).toBe(BOTTOM)
  } finally {
    dispose()
  }
})

test("上滚 wheel 关闭跟随,RO 不再锁底", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    vp.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }))
    expect(scroll.follow()).toBe(false)
    vp.scrollTop = 100
    fireResizeObservers()
    expect(vp.scrollTop).toBe(100)
  } finally {
    dispose()
  }
})

test("回归:无输入的程序化滚动不能关闭跟随(旧 markAuto/isAuto 机制的病灶)", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    // 模拟虚拟化器测量后的位置修正:scrollTop 被程序改动且远离底部
    vp.scrollTop = 200
    // 真实接线里由视口 onScroll 调用 handleScroll
    scroll.handleScroll()
    expect(scroll.follow()).toBe(true)
    // follow 未被误关:RO 仍把视图锁回底部
    fireResizeObservers()
    expect(vp.scrollTop).toBe(BOTTOM)
  } finally {
    dispose()
  }
})

test("滚回底部自动恢复跟随", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    scroll.release()
    expect(scroll.follow()).toBe(false)
    vp.scrollTop = BOTTOM - 5
    scroll.handleScroll()
    expect(scroll.follow()).toBe(true)
  } finally {
    dispose()
  }
})

test("嵌套滚动区内的 wheel 不改变意图", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    const nested = document.createElement("div")
    nested.setAttribute("data-scrollable", "")
    vp.appendChild(nested)
    nested.dispatchEvent(new WheelEvent("wheel", { deltaY: -10, bubbles: true }))
    expect(scroll.follow()).toBe(true)
  } finally {
    dispose()
  }
})

test("滚动条拖拽(pointerdown 期间)的滚动视为用户离开", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    vp.dispatchEvent(new Event("pointerdown"))
    vp.scrollTop = 200
    scroll.handleScroll()
    expect(scroll.follow()).toBe(false)
    window.dispatchEvent(new Event("pointerup"))
    // 松手后回到"程序化滚动忽略"语义:RO 不拉底(follow 仍关)
    vp.scrollTop = 300
    fireResizeObservers()
    expect(vp.scrollTop).toBe(300)
    // 且无输入时程序化滚动也不能再关闭(已关,验证 handleScroll 不误恢复/误关闭)
    scroll.handleScroll()
    expect(scroll.follow()).toBe(false)
  } finally {
    dispose()
  }
})

test("向上滚动键关闭跟随", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    vp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }))
    expect(scroll.follow()).toBe(false)
  } finally {
    dispose()
  }
})

test("settle 期间的高度变化不触发锁底(防互抢抽动的回归点)", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    scroll.lockBottom(true)
    expect(vp.scrollTop).toBe(BOTTOM)
    // 模拟虚拟化器的估算→实测修正:内容高度变化 + 它自己把 scrollTop 修正到半路
    vp.scrollTop = 300
    fireResizeObservers()
    // settling 中:RO 不锁底,不与修正互抢
    expect(vp.scrollTop).toBe(300)
  } finally {
    dispose()
  }
})

test("收敛完成后恢复跟随并终锁到底部", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    scroll.lockBottom(true)
    vp.scrollTop = 300
    fireResizeObservers()
    expect(vp.scrollTop).toBe(300)
    // 等 rAF 稳定性检测完成(happy-dom rAF ≈ 16ms/帧,4 帧以上留足余量)
    await Bun.sleep(250)
    expect(vp.scrollTop).toBe(BOTTOM)
    expect(scroll.follow()).toBe(true)
    // 收敛后 RO 恢复:程序化的高度变化(流式增长语义)重新锁底
    vp.scrollTop = 200
    fireResizeObservers()
    expect(vp.scrollTop).toBe(BOTTOM)
  } finally {
    dispose()
  }
})

test("overflowAnchor 随跟随状态切换", async () => {
  const { vp, scroll, dispose } = await mount()
  try {
    expect(vp.style.overflowAnchor).toBe("none")
    scroll.release()
    await flush()
    expect(vp.style.overflowAnchor).toBe("auto")
  } finally {
    dispose()
  }
})
