import { useNavigate } from "@solidjs/router"
import { getFilename } from "@opencode-ai/core/util/path"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { createSessionOpener } from "@/utils/open-session"

/** 打开会话(必要时切到会话所属项目)的界面入口:记忆弹窗等调用方使用。 */
export function useSessionOpener() {
  const navigate = useNavigate()
  const layout = useLayout()
  const server = useServer()
  const language = useLanguage()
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
    // 目标项目没记录过产品/版本时左侧项目卡片是空的:提示补一下,不阻断跳转
    onSwitched: (directory) => {
      if (server.projects.lastSelection()) return
      showToast({
        title: language.t("project.switch.missingSelection.title", { project: getFilename(directory) }),
        description: language.t("project.switch.missingSelection.description"),
      })
    },
  })
}
