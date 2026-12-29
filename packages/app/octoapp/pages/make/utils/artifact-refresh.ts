export type ArtifactRefreshInput = {
  serverUrl?: string
  directory: string
  projectScope: boolean
  sessionId: string
  path: string
  category: string | null
  /** 面板是否可见。仅 CSS 隐藏时不可见,不应发列表请求;重新可见时身份变化触发刷新。 */
  visible?: boolean
}

// 文件列表刷新身份:决定一次 refresh 是否真的需要重新请求。
// Project scope 的文件树由 Server/项目目录/路径/分类决定,后端会把 sessionId 归一化为空,
// 因此 sessionId 不能参与身份——否则切换会话会重复扫描同一个项目文件树。
// Session scope 保留会话隔离,sessionId 变化必须重新加载。
export function artifactRefreshKey(input: ArtifactRefreshInput): string {
  return [
    input.serverUrl ?? "",
    input.directory,
    input.projectScope ? "" : input.sessionId,
    input.path,
    input.category ?? "",
    input.visible === false ? "hidden" : "",
  ].join("\n")
}

// 仅 Session scope 下会话切换需要清空旧会话数据;Project scope 的文件树与会话无关。
export function shouldResetSessionView(prevSessionId: string, nextSessionId: string, projectScope: boolean): boolean {
  return !projectScope && prevSessionId !== nextSessionId
}

// 请求版本号:每次 refresh 取到新版本,只有版本仍然是最新的响应才允许写入 UI。
// 用于防止快速切换 Session/目录时,旧请求晚于新请求返回并覆盖新数据。
export function createArtifactRequestVersion() {
  let version = 0
  return {
    next() {
      version += 1
      return version
    },
    isCurrent(token: number) {
      return token === version
    },
  }
}
