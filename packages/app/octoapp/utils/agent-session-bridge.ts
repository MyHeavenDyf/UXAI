// 通用能力：内嵌网页请宿主「用指定 Agent 打开或找回一个会话」。不含业务逻辑。
// 流程：内嵌页发 octo:open-agent-session → 记一个意图 → 跳到 Make 页 → Make 页取出意图，按 key 找回会话或新建一个，
// 之后在这个会话里发的消息用意图里的 Agent，text part 的 metadata 带上意图给的信息，第一条消息前加 @Skill。
// 会话和意图的对应记在 localStorage（同一个 key 再次打开回到同一个会话）。

export type AgentSessionIntent = {
  /** 配置里定义的 Agent 名 */
  agent: string
  /** 会话找回键 */
  key: string
  title: string
  /** 第一条消息前加载的 Skill */
  skill?: string
  /** 显示成用户第一条消息的文案（聊天里看得见，可选；12-21 和 prompt 拆开） */
  message?: string
  /** 开场的隐藏提示（只给模型看，可选）；没有 message 时它单独作为隐藏消息发出 */
  prompt?: string
  /** 进入会话时在右侧打开的网页标签（可选，如内嵌页对应的预览页） */
  preview?: {
    url: string
    title: string
    /** true：这个预览标签不能关闭 */
    pinned?: boolean
    /** 网页可以读写的本机工作区命名空间：有它时右侧用内嵌页容器打开（身份握手、octo:workspace），工作区放在会话工作目录下的 <命名空间>-<键>/ */
    workspace?: string
  }
  /** 删除这个会话时确认框里加的提醒（可选） */
  deleteNotice?: string
  /** 会话里的规范下拉固定显示这个 Skill 并置灰，不能切换（可选；只影响显示，消息仍按 skill 字段加载） */
  lockedSkill?: string
  /** 附在每条消息 metadata 上的信息 */
  metadata?: Record<string, string>
}

const INTENT = "octo:agent-session:intent"
const bySession = (sid: string) => `octo:agent-session:sid:${sid}`
const byKey = (key: string) => `octo:agent-session:key:${key}`

export function requestAgentSession(intent: AgentSessionIntent) {
  localStorage.setItem(INTENT, JSON.stringify({ ...intent, at: Date.now() }))
}
/** 取出并清除意图（超过 1 分钟的视为过期） */
export function takeAgentSessionIntent(): AgentSessionIntent | undefined {
  const raw = localStorage.getItem(INTENT)
  if (!raw) return undefined
  localStorage.removeItem(INTENT)
  try {
    const v = JSON.parse(raw) as AgentSessionIntent & { at: number }
    if (Date.now() - v.at > 60_000 || !v.agent || !v.key) return undefined
    const { at: _at, ...intent } = v
    return intent
  } catch {
    return undefined
  }
}
/** 这个会话是不是由内嵌页打开的；是的话返回当时的意图 */
export function bridgedSession(sid: string | undefined): AgentSessionIntent | undefined {
  if (!sid) return undefined
  try {
    const raw = localStorage.getItem(bySession(sid))
    return raw ? (JSON.parse(raw) as AgentSessionIntent) : undefined
  } catch {
    return undefined
  }
}
export const sessionOfKey = (key: string) => localStorage.getItem(byKey(key)) ?? undefined
export function bindAgentSession(intent: AgentSessionIntent, sid: string) {
  localStorage.setItem(bySession(sid), JSON.stringify(intent))
  localStorage.setItem(byKey(intent.key), sid)
}
/** 删除会话时的额外提醒（会话由内嵌页打开且意图里带了 deleteNotice 时） */
export const deleteNoticeOf = (sid: string | undefined) => bridgedSession(sid)?.deleteNotice
