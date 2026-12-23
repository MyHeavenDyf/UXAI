import { batch } from "solid-js"
import { isValidUserPath } from "@/utils/path-valid"
import { pathKey } from "@/utils/path-key"

/** 会话窗口所在的页面:Design(/make) 或 Insight(/insight)。 */
export type SessionModule = "make" | "insight"

export const sessionRoute = (module: SessionModule, sessionID: string) => `/${module}/${sessionID}`

export const sameDirectory = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && pathKey(a) === pathKey(b)

// 跳转只会记"目标页签自己的上次会话"。参数类型只暴露这三个写入接口,
// 所以它不可能碰到 pattern / chat / studio 或其他目录的任何记录。
//   Design(/make) :按目录记,只动目标目录那一格(也让 Design 的切目录守卫放行)
//   Insight(/insight):与 Cowork 是同一个页签,记该页签的上次会话
export type LastSessionWriter = {
  setMake: (directory: string, id: string) => void
  setCowork: (id: string) => void
  setNewConversation: (tab: string, value: boolean) => void
}

export const rememberJumpedSession = (
  last: LastSessionWriter,
  module: SessionModule,
  directory: string,
  sessionID: string,
) => {
  if (module === "make") {
    last.setMake(directory, sessionID)
    last.setNewConversation("make", false)
    return
  }
  last.setCowork(sessionID)
  last.setNewConversation("insight", false)
  last.setNewConversation("cowork", false)
}

// 跨项目跳转凭证:切项目会让页面按目录重挂,页面的"切目录守卫"会把路由弹回空态。
// 跳转方登记一次,守卫消费一次;目录/会话不符、已消费或过期即失效。
const PENDING_TTL = 30_000
let pending: { directory: string; sessionID: string; at: number } | undefined

export const consumePendingSessionJump = (directory: string, sessionID: string, now = Date.now()) => {
  const hit =
    !!pending &&
    pending.sessionID === sessionID &&
    sameDirectory(pending.directory, directory) &&
    now - pending.at < PENDING_TTL
  if (hit) pending = undefined
  return hit
}

/**
 * 打开会话:会话属于当前项目时只改路由;属于别的项目时先切项目再导航
 * (与分享导入同一套顺序),否则左侧项目与会话列表不会跟着变。
 */
export function createSessionOpener(deps: {
  current: () => string | undefined
  openProject: (directory: string) => void
  touchProject: (directory: string) => void
  remember: (module: SessionModule, directory: string, sessionID: string) => void
  navigate: (route: string) => void
}) {
  return (input: { sessionID: string; directory: string; module: SessionModule }) => {
    const route = sessionRoute(input.module, input.sessionID)
    // 同项目或目录不可用:只改路由,与原来的行为一致
    if (!isValidUserPath(input.directory) || sameDirectory(deps.current(), input.directory)) return deps.navigate(route)
    pending = { directory: input.directory, sessionID: input.sessionID, at: Date.now() }
    // 切项目与导航必须同批:页面按目录重挂时路由已经是目标会话
    batch(() => {
      deps.openProject(input.directory)
      deps.touchProject(input.directory)
      deps.remember(input.module, input.directory, input.sessionID)
      deps.navigate(route)
    })
  }
}
