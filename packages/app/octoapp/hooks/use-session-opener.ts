import { useNavigate } from "@solidjs/router"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { createSessionOpener, rememberJumpedSession } from "@/utils/open-session"

/** 打开会话(必要时切到会话所属项目)的界面入口:记忆弹窗等调用方使用。 */
export function useSessionOpener() {
  const navigate = useNavigate()
  const layout = useLayout()
  const server = useServer()
  return createSessionOpener({
    current: () => server.projects.last(),
    openProject: (directory) => layout.projects.open(directory),
    touchProject: (directory) => server.projects.touch(directory),
    // 记为目标页签的"上次会话":切 tab 再切回来回到这里;只动目标页签自己的记录
    remember: (module, directory, sessionID) => rememberJumpedSession(layout.lastSessionPerTab, module, directory, sessionID),
    navigate,
  })
}
