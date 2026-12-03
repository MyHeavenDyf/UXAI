// make 页可见的根会话 agent 集合:产品设计上 make 页承载「设计原型」(octo_make)与
// 「多角色协作」(octo_collab,agent 协作层 lead)两条会话线。此前前端各处硬编码
// `agent === "octo_make"` 导致协作会话在列表/守卫/恢复中被过滤(桌面端冒烟实测),
// 统一收敛到本谓词。侧栏的服务端过滤用逗号拼接形态:MAKE_PAGE_AGENT_QUERY。
export const MAKE_PAGE_AGENTS = ["octo_make", "octo_collab"] as const

/** 服务端 session.list 的 agent 查询参数(逗号分隔多值,服务端 split + inArray) */
export const MAKE_PAGE_AGENT_QUERY = MAKE_PAGE_AGENTS.join(",")

export function isMakeSession(session: { agent?: string }) {
  return session.agent === "octo_make" || session.agent === "octo_collab"
}
