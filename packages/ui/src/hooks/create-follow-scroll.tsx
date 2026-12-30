import { createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { createEventListener } from "@solid-primitives/event-listener"
import { createResizeObserver } from "@solid-primitives/resize-observer"

export interface FollowScrollOptions {
  /** 距底小于该值时恢复跟随(px) */
  bottomThreshold?: number
}

export interface FollowScroll {
  scrollRef: (el: HTMLElement | undefined) => void
  contentRef: (el: HTMLElement | undefined) => void
  handleScroll: () => void
  handleInteraction: () => void
  follow: () => boolean
  /** 恢复跟随并立即锁底。settle=true(首载/session 切换)额外进入收敛期:
   *  先锁到估算底部(首帧绘制中,跳变不可见),暂停 RO 跟随让虚拟化器自由完成
   *  估算→实测的位置修正(其修正是锚点保持设计,视觉稳定,不与 RO 互抢抽动),
   *  scrollHeight 连续 3 帧稳定后恢复跟随并补一次终锁(实测后的真实底部)。 */
  lockBottom: (settle?: boolean) => void
  /** 关闭跟随(⤒ / 锚点跳转) */
  release: () => void
}

/**
 * 底部跟随(为虚拟化时间线设计,替代 createAutoScroll 在该场景的「位置推断式」意图判定)。
 *
 * 核心不变量:follow 只能被「真实用户输入」关闭——上滚 wheel / 触摸拖动 / 滚动条
 * 拖拽(pointerdown 期间) / 向上滚动键 / 文本选中。虚拟化器的程序化滚动修正
 * (估算→实测的位置调整、浏览器越界 clamp)不伴随任何输入,不可能误关 follow——
 * 从根上消除刷新/切换 session 时「先落底、又被拉回顶部」的竞争
 * (旧 markAuto/isAuto 时间窗机制反复出问题的病灶)。
 *
 * 恢复路径只有一条:scroll 事件距底 < threshold → follow=true(用户滚回底部)。
 * 跟随执行:RO(contentRef) 在内容高度变化后、绘制前同帧把 scrollTop 锁到底部。
 */
export function createFollowScroll(options: FollowScrollOptions = {}): FollowScroll {
  const threshold = () => options.bottomThreshold ?? 10
  let pointerDown = false
  // 收敛期:首载时虚拟化器逐批实测行高会连续修正总高,RO 若每次都锁底会与它的
  // 锚点保持修正互抢(视图反复抽动,几十次直到估算收敛)。settling 期间 RO 不跟随,
  // 待 scrollHeight 连续 3 帧稳定后恢复跟随并补终锁。
  let settling = false
  let settleRaf: number | undefined
  let settleLastHeight = 0
  let settleStableCount = 0

  const [store, setStore] = createStore({
    contentRef: undefined as HTMLElement | undefined,
    scrollRef: undefined as HTMLElement | undefined,
    follow: true,
  })

  const distanceFromBottom = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop
  // 内容不超出视口:无所谓"离开底部",保持跟随
  const canScroll = (el: HTMLElement) => el.scrollHeight - el.clientHeight > 1
  // `display: none` 祖先把视口折叠成 0x0,该状态下的事件全部忽略
  const isHidden = (el: HTMLElement) => el.clientHeight === 0 && el.scrollHeight === 0

  const setFollow = (value: boolean) => {
    if (store.follow !== value) setStore("follow", value)
  }

  // 嵌套滚动区(tool 输出、代码块等)内的输入不构成离开底部的意图
  const inNested = (target: EventTarget | null) => {
    const el = store.scrollRef
    if (!el) return false
    const nested = target instanceof Element ? target.closest("[data-scrollable]") : undefined
    return !!nested && nested !== el
  }

  // scrollTop 赋值绕过 CSS `scroll-behavior: smooth`
  const lockNow = () => {
    const el = store.scrollRef
    if (el) el.scrollTop = el.scrollHeight
  }

  const cancelSettle = () => {
    settling = false
    if (settleRaf !== undefined) {
      cancelAnimationFrame(settleRaf)
      settleRaf = undefined
    }
  }

  const beginSettle = () => {
    settling = true
    settleLastHeight = 0
    settleStableCount = 0
    const check = () => {
      settleRaf = undefined
      const el = store.scrollRef
      const h = el?.scrollHeight ?? 0
      if (h > 0 && h === settleLastHeight) {
        settleStableCount++
        if (settleStableCount >= 3) {
          // 收敛完成:恢复 RO 跟随;期间用户若已离开底部(follow=false)则不终锁
          settling = false
          if (store.follow) lockNow()
          return
        }
      } else {
        settleStableCount = 0
        settleLastHeight = h
      }
      settleRaf = requestAnimationFrame(check)
    }
    settleRaf = requestAnimationFrame(check)
  }

  onCleanup(() => {
    if (settleRaf !== undefined) cancelAnimationFrame(settleRaf)
  })

  createResizeObserver(
    () => store.contentRef,
    () => {
      const el = store.scrollRef
      if (!el || isHidden(el) || !canScroll(el)) return
      // settling 期间把位置修正让给虚拟化器——此时锁底就是互抢
      if (settling || !store.follow) return
      // RO 在 layout 后、paint 前触发:同帧锁底,避免可见的"先跳上去再追平"
      lockNow()
    },
  )

  const handleScroll = () => {
    const el = store.scrollRef
    if (!el || isHidden(el)) return
    if (!canScroll(el)) {
      setFollow(true)
      return
    }
    if (distanceFromBottom(el) < threshold()) {
      setFollow(true)
      return
    }
    // 距底变远:仅当滚动条正被拖拽(真实输入)才视为用户离开;
    // 程序化滚动(virtua 位置修正、浏览器 clamp)一律忽略——这是旧机制的误判源
    if (pointerDown) setFollow(false)
  }

  const handleWheel = (e: WheelEvent) => {
    // 下滚不改意图:滚到底部时由 handleScroll 的距离判定自动恢复跟随
    if (e.deltaY >= 0) return
    if (inNested(e.target)) return
    setFollow(false)
  }

  const handleTouch = (e: TouchEvent) => {
    if (inNested(e.target)) return
    setFollow(false)
  }

  const handleKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "PageUp" && e.key !== "Home") return
    if (inNested(e.target)) return
    setFollow(false)
  }

  const handleInteraction = () => {
    const selection = window.getSelection()
    if (selection && selection.toString().length > 0) setFollow(false)
  }

  createEventListener(() => store.scrollRef, "wheel", handleWheel, { passive: true })
  createEventListener(() => store.scrollRef, "touchmove", handleTouch, { passive: true })
  createEventListener(() => store.scrollRef, "keydown", handleKey)
  createEventListener(() => store.scrollRef, "pointerdown", () => {
    pointerDown = true
  })
  // pointerup 挂 window:拖拽结束点可能落在视口外
  createEventListener(() => window, "pointerup", () => {
    pointerDown = false
  })

  // overflowAnchor:跟随时 none(RO 主动锁底,浏览器锚定反而干扰);
  // 非跟随时 auto(用户上读时历史 prepend 交给浏览器锚定保位)
  createEffect(() => {
    store.follow
    const el = store.scrollRef
    if (!el) return
    el.style.overflowAnchor = store.follow ? "none" : "auto"
  })

  return {
    scrollRef: (el: HTMLElement | undefined) => setStore("scrollRef", el),
    contentRef: (el: HTMLElement | undefined) => setStore("contentRef", el),
    handleScroll,
    handleInteraction,
    follow: () => store.follow,
    lockBottom: (settle?: boolean) => {
      cancelSettle()
      setFollow(true)
      lockNow()
      if (settle) beginSettle()
    },
    release: () => {
      cancelSettle()
      setFollow(false)
    },
  }
}
