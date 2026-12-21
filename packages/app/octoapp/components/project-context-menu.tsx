import type { SidebarProject } from "@opencode-ai/sdk/v2/client"
import { Show } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { V2ContextMenu, V2MenuItem } from "@/components/v2-context-menu"

export type ProjectContextMenuProps = {
  show: boolean
  x: number
  y: number
  project: SidebarProject | null
  onClose: () => void
  onArchive: (project: SidebarProject) => void
  onOpenFolder: (project: SidebarProject) => void
  triggerEl?: () => HTMLElement | undefined
}

/**
 * V2 本地文件夹（项目）主菜单。按设计图只保留“归档到代码仓 / 查看文件夹地址”。
 * 其他项目管理动作仍走右键菜单，避免视觉上把设计图的主菜单撑长。
 */
export function ProjectContextMenu(props: ProjectContextMenuProps) {
  return (
    <Show when={props.show && props.project}>
      <V2ContextMenu
        show={props.show && !!props.project}
        x={props.x}
        y={props.y}
        triggerEl={props.triggerEl}
        onClose={props.onClose}
      >
        <V2MenuItem
          label="归档到代码仓"
          icon={<Icon name="archive" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            const project = props.project
            if (project) props.onArchive(project)
          }}
        />
        <V2MenuItem
          label="查看文件夹地址"
          icon={<Icon name="folder" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            const project = props.project
            if (project) props.onOpenFolder(project)
          }}
        />
      </V2ContextMenu>
    </Show>
  )
}
