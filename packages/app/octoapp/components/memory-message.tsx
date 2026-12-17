// 记忆弹窗的消息提示(交互参考 Element 的 Message):命令式调用、顶部居中、自动关闭、多条堆叠、进出场动画。
// 视觉按设计稿「提示类型=成功」(节点 2:68451):白底、8px 圆角、46px 高、12px 16px 内边距、
// 0 8px 24px rgba(0,0,0,0.16) 阴影、14px 成功图标 + 14/22 #191919 文案。
// 目前只实现设计稿中的成功态;设计稿里的其余提示类型(普通/警告/危险/高危/错误/加载)未接入。
//
// 用法:在弹窗内渲染一次 <MemoryMessageHost />,需要提示时调用 memoryMessage.success("删除成功")。
import { For, onCleanup, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import successIcon from "./assets/img-b6a20795.svg"

export type MemoryMessageType = "success"

export type MemoryMessageOptions = {
  type?: MemoryMessageType
  message: string
  // 自动关闭时长(ms),默认 3000;传 0 则不自动关闭
  duration?: number
  onClose?: () => void
}

export type MemoryMessageHandle = { close: () => void }

type MemoryMessageItem = { id: number; type: MemoryMessageType; message: string; leaving: boolean }

const DEFAULT_DURATION = 3000
// 退场动画时长(ms):与 CSS 中的 memory-message-out 保持一致,动画结束后再从列表移除
const LEAVE_MS = 300
const ICONS: Record<MemoryMessageType, string> = { success: successIcon }

const [items, setItems] = createStore<MemoryMessageItem[]>([])
const closers = new Map<number, () => void>()
let seed = 0

// 关闭:先播放退场动画,结束后移除并回调 onClose;重复调用只生效一次
const dismiss = (id: number, onClose?: () => void) => {
  if (!closers.delete(id)) return
  setItems((item) => item.id === id, "leaving", true)
  setTimeout(() => {
    setItems((list) => list.filter((item) => item.id !== id))
    onClose?.()
  }, LEAVE_MS)
}

// 弹出一条消息(与 Element 一致:可直接传文案,也可传选项);返回的句柄可手动关闭
export function memoryMessage(options: MemoryMessageOptions | string): MemoryMessageHandle {
  const resolved = typeof options === "string" ? { message: options } : options
  const id = ++seed
  const duration = resolved.duration ?? DEFAULT_DURATION
  setItems((list) => [...list, { id, type: resolved.type ?? "success", message: resolved.message, leaving: false }])
  const close = () => dismiss(id, resolved.onClose)
  closers.set(id, close)
  const timer = duration > 0 ? setTimeout(close, duration) : undefined
  return {
    close: () => {
      if (timer !== undefined) clearTimeout(timer)
      close()
    },
  }
}

memoryMessage.success = (message: string, options?: Omit<MemoryMessageOptions, "type" | "message">) =>
  memoryMessage({ ...options, type: "success", message })

memoryMessage.closeAll = () => [...closers.values()].forEach((close) => close())

// 消息容器:绝对定位在弹窗顶部居中(设计稿距弹窗顶部 120px),不拦截下方内容的点击
export const MemoryMessageHost: Component<{ offset?: number }> = (props) => {
  // 弹窗关闭时收起全部消息,避免下次打开时闪现上一条
  onCleanup(() => memoryMessage.closeAll())
  return (
    <>
      <style>{`
      .memory-message-host {
        position: absolute;
        left: 0;
        right: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
        z-index: 70;
        pointer-events: none;
      }
      .memory-message {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 8px;
        height: 46px;
        max-width: calc(100% - 32px);
        padding: 12px 16px;
        box-sizing: border-box;
        border-radius: 8px;
        background: #ffffff;
        box-shadow: 0 8px 24px 0 rgba(0, 0, 0, 0.16);
        animation: memory-message-in 300ms cubic-bezier(0.55, 0, 0.1, 1);
      }
      .memory-message-leaving {
        animation: memory-message-out 300ms cubic-bezier(0.55, 0, 0.1, 1) forwards;
      }
      .memory-message-icon {
        display: block;
        width: 14px;
        height: 14px;
        flex-shrink: 0;
      }
      .memory-message-text {
        font-family: "HarmonyOS Sans SC", var(--font-family-sans);
        font-size: 14px;
        line-height: 22px;
        font-weight: 400;
        color: #191919;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      @keyframes memory-message-in {
        from { opacity: 0; transform: translateY(-20px); }
        to { opacity: 1; transform: none; }
      }
      @keyframes memory-message-out {
        from { opacity: 1; transform: none; }
        to { opacity: 0; transform: translateY(-20px); }
      }
    `}</style>
      <div class="memory-message-host" data-memory-message-host style={{ top: `${props.offset ?? 120}px` }}>
        <For each={items}>
          {(item) => (
            <div
              class="memory-message"
              classList={{ "memory-message-leaving": item.leaving }}
              role="status"
              data-memory-message-type={item.type}
            >
              <img class="memory-message-icon" src={ICONS[item.type]} width={14} height={14} alt="" />
              <span class="memory-message-text">{item.message}</span>
            </div>
          )}
        </For>
      </div>
    </>
  )
}
