// jk-j60099994-replace-with-60062650-octoapp-components-embedded-page-1-start
import type { JSX } from "solid-js"

export type EmbeddedPageProps = {
  url: string
  title: string
  /** 允许这个网页使用的本机工作区命名空间（如 design-system）；不设则网页不能读写本机文件 */
  workspace?: string
  /** 工作区根目录（宿主指定的会话工作目录）：不设则这个网页用不了本机工作区（读写会被宿主拒绝）；设了就读写 <根目录>/<workspace>-<键>/ */
  workspaceRoot?: string
}

export function EmbeddedPage(props: EmbeddedPageProps): JSX.Element {
  return (
    <div
      class="h-full w-full flex items-center justify-center"
      style={{ background: "var(--octo-surface-page, #ffffff)" }}
    >
      <span class="text-sm" style={{ color: "var(--octo-text-primary, #191919)" }}>
        暂无数据
      </span>
    </div>
  )
}
// jk-j60099994-replace-with-60062650-octoapp-components-embedded-page-1-end
