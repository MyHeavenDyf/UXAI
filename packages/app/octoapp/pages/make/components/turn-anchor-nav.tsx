import type { Message } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, on, onCleanup, untrack, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { createEventListener } from "@solid-primitives/event-listener"
import { useData } from "@opencode-ai/ui/context"
import { turnAnchorText, type AnchorPart } from "../utils/turn-anchor-text"
import "./turn-anchor-nav.css"

const SPY_TOP_THRESHOLD = 6
const SETTLE_EPSILON = 2
const PENDING_TIMEOUT_MS = 3000

type HoverTip = { top: number; right: number; text: string }
type PendingClick = { id: string; top: number; at: number }

export function TurnAnchorNav(props: {
  messages: Message[]
  sessionID?: string
  viewport: () => HTMLElement | undefined
  content: () => HTMLElement | undefined
  mountedOffset?: number
  /** 上方还有未加载的历史时显示「回顶部」按钮(⤒):拉完全部历史后跳顶 */
  hasMore?: boolean
  jumpLoading?: boolean
  onJumpToTop?: () => void
  onEnsureTurnVisible?: (msg: Message) => void
}) {
  const data = useData()
  const [state, setState] = createStore({ activeId: "", tip: null as HoverTip | null })
  let navRef: HTMLDivElement | undefined
  let railRef: HTMLDivElement | undefined
  let rafId: number | undefined

  let pendingClick: PendingClick | undefined
  let stickyClick: string | undefined

  const partStore = data.store.part as Record<string, AnchorPart[]>

  // 消息列表是「有锚点」的 turn 子集(真实用户输入);子会话内部消息/压缩注入
  // 渲染 turn 但无锚点,滚动侦测时归属最近的前一个锚点
  const anchoredIds = createMemo(() => new Set(props.messages.map((m) => m.id)))

  const tipText = (msg: Message) => turnAnchorText(partStore[msg.id])

  // 只在 session 切换 / 消息数变化时重建(两个既有 effect 的触发点顺带失效)。
  let cachedTurnEls: HTMLElement[] = []
  let cachedTurnElsContent: HTMLElement | undefined
  const invalidateTurnEls = () => {
    cachedTurnEls = []
    cachedTurnElsContent = undefined
  }
  const turnEls = (content: HTMLElement) => {
    if (cachedTurnElsContent === content && cachedTurnEls.length > 0) return cachedTurnEls
    cachedTurnEls = Array.from(content.querySelectorAll<HTMLElement>("[data-turn-id]"))
    cachedTurnElsContent = content
    return cachedTurnEls
  }

  const scrollRailToActive = () => {
    const rail = railRef
    if (!rail || rail.scrollHeight <= rail.clientHeight) return
    const el = rail.querySelector<HTMLElement>(`[data-anchor-id="${CSS.escape(state.activeId)}"]`)
    if (!el) return
    const railRect = rail.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    if (rect.top < railRect.top) rail.scrollTop += rect.top - railRect.top
    else if (rect.bottom > railRect.bottom) rail.scrollTop += rect.bottom - railRect.bottom
  }

  const updateActive = () => {
    const vp = props.viewport()
    const content = props.content()
    if (!vp || !content) return
    const pending = pendingClick
    if (pending) {
      const settled = Math.abs(vp.scrollTop - pending.top) <= SETTLE_EPSILON
      const expired = Date.now() - pending.at > PENDING_TIMEOUT_MS
      if (!settled && !expired) return
      if (settled) {
        setState("activeId", pending.id)
        stickyClick = pending.id
        pendingClick = undefined
        scrollRailToActive()
        return
      }
      pendingClick = undefined
    }
    if (stickyClick) {
      const el = content.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(stickyClick)}"]`)
      const vpRect = vp.getBoundingClientRect()
      if (el) {
        const r = el.getBoundingClientRect()
        if (r.top < vpRect.bottom && r.bottom > vpRect.top) {
          if (state.activeId !== stickyClick) {
            setState("activeId", stickyClick)
            scrollRailToActive()
          }
          return
        }
      }
      stickyClick = undefined
    }
    const els = turnEls(content)
    if (els.length === 0) return
    const ids = anchoredIds()
    const vpTop = vp.getBoundingClientRect().top
    // 无锚点的 turn(子任务卡片/压缩注入)不产生高亮:滚到它们时保持最近一个
    // 有锚点的 turn 高亮,子任务内容归属发起它的那条用户输入
    let current = ""
    for (const el of els) {
      if (el.getBoundingClientRect().top - vpTop > SPY_TOP_THRESHOLD) break
      const id = el.dataset.turnId ?? ""
      if (id && ids.has(id)) current = id
    }
    if (!current) current = els.find((el) => ids.has(el.dataset.turnId ?? ""))?.dataset.turnId ?? ""
    if (current && current !== state.activeId) {
      setState("activeId", current)
      scrollRailToActive()
    }
  }

  const onViewportScroll = () => {
    if (rafId !== undefined) return
    rafId = requestAnimationFrame(() => {
      rafId = undefined
      updateActive()
    })
  }

  const cancelPendingClick = () => {
    pendingClick = undefined
  }

  createEventListener(() => props.viewport(), "scroll", onViewportScroll)
  createEventListener(() => props.viewport(), "wheel", cancelPendingClick)
  createEventListener(() => props.viewport(), "pointerdown", cancelPendingClick)
  createEventListener(() => props.viewport(), "keydown", cancelPendingClick)

  onCleanup(() => {
    if (rafId !== undefined) cancelAnimationFrame(rafId)
  })

  createEffect(
    on(
      () => props.sessionID,
      () => {
        setState("activeId", "")
        setState("tip", null)
        pendingClick = undefined
        stickyClick = undefined
        invalidateTurnEls()
        untrack(updateActive)
      },
    ),
  )

  createEffect(() => {
    props.messages.length
    props.mountedOffset
    invalidateTurnEls()
    untrack(updateActive)
  })

  const handleClick = (msg: Message) => {
    const vp = props.viewport()
    const content = props.content()
    setState("activeId", msg.id)
    setState("tip", null)
    stickyClick = undefined
    props.onEnsureTurnVisible?.(msg)
    const el = content?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(msg.id)}"]`)
    if (!vp || !content || !el) return
    
    const forced: HTMLElement[] = []
    for (const t of turnEls(content)) {
      if (t.style.contentVisibility !== "visible") {
        t.style.contentVisibility = "visible"
        forced.push(t)
      }
    }
    requestAnimationFrame(() => {
      for (const t of forced) t.style.contentVisibility = ""
    })
    const target = el.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
    const top = Math.max(0, Math.min(target, vp.scrollHeight - vp.clientHeight))
    pendingClick = { id: msg.id, top, at: Date.now() }
    vp.scrollTo({ top, behavior: "smooth" })
    scrollRailToActive()
  }

  const handleRowEnter = (msg: Message, rowEl: HTMLElement) => {
    const nav = navRef
    if (!nav) return
    const text = tipText(msg)
    if (!text) {
      setState("tip", null)
      return
    }
    const rowRect = rowEl.getBoundingClientRect()
    const navRect = nav.getBoundingClientRect()
    setState("tip", {
      top: rowRect.top - navRect.top + rowRect.height / 2,
      right: navRect.right - rowRect.left + 8,
      text,
    })
  }

  return (
    <Show when={props.messages.length >= 3}>
      <div class="octo-turn-anchor-nav" ref={navRef}>
        <Show when={props.hasMore && props.onJumpToTop}>
          <button
            type="button"
            class="octo-turn-anchor-top"
            title={props.jumpLoading ? "加载历史中…" : "回到顶部"}
            disabled={props.jumpLoading}
            onClick={() => props.onJumpToTop?.()}
          >
            <Show
              when={!props.jumpLoading}
              fallback={<span class="octo-turn-anchor-top-spin" />}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M8 12.5V3.5M8 3.5L3.5 8M8 3.5L12.5 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                <path d="M3 14.5H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              </svg>
            </Show>
          </button>
        </Show>
        <div class="octo-turn-anchor-list" ref={railRef}>
          <For each={props.messages}>
            {(msg) => (
              <div
                class="octo-turn-anchor-row"
                data-anchor-id={msg.id}
                onMouseEnter={(e) => handleRowEnter(msg, e.currentTarget)}
                onMouseLeave={() => setState("tip", null)}
              >
                <button
                  type="button"
                  class="octo-turn-anchor"
                  data-active={state.activeId === msg.id ? "true" : undefined}
                  onClick={() => handleClick(msg)}
                >
                  <span class="octo-turn-anchor-bar" />
                </button>
              </div>
            )}
          </For>
        </div>
        <Show when={state.tip} keyed>
          {(t) => (
            <div class="octo-turn-anchor-tip" style={{ top: `${t.top}px`, right: `${t.right}px` }}>
              {t.text}
            </div>
          )}
        </Show>
      </div>
    </Show>
  )
}
