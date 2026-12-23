import { useNavigate } from "@solidjs/router"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { createSessionOpener } from "@/utils/open-session"

/** 打开会话(必要时切到会话所属项目)的界面入口:记忆弹窗等调用方使用。 */
export function useSessionOpener() {
  const navigate = useNavigate()
  const layout = useLayout()
  const server = useServer()
  return createSessionOpener({
    current: () => server.projects.last(),
    openProject: (directory) => layout.projects.open(directory),
    touchProject: (directory) => server.projects.touch(directory),
    // 记为该页签的"上次会话":切 tab 再切回来回到这里,也让 Design 的切目录守卫放行
    remember: (module, directory, sessionID) => {
      if (module === "make") {
        layout.lastSessionPerTab.setMake(directory, sessionID)
        layout.lastSessionPerTab.setNewConversation("make", false)
        return
      }
      layout.lastSessionPerTab.setCowork(sessionID)
      layout.lastSessionPerTab.setNewConversation("insight", false)
      layout.lastSessionPerTab.setNewConversation("cowork", false)
    },
    navigate,
  })
}
