import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type Component, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { getFilename } from "@opencode-ai/core/util/path"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Spinner } from "@opencode-ai/ui/spinner"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useSessionOpener } from "@/hooks/use-session-opener"
import { sameDirectory } from "@/utils/open-session"
import trashIcon from "./assets/img-baafe8ae.svg"
import confirmCloseIcon from "./assets/img-51a0341f.svg"
import confirmWarningIcon from "./assets/img-8ac8e8c9.svg"
import { ensureSuccess } from "./settings-memory-list"
import { createMemoryToggle, memoryEnabledOf, memoryInfoOf } from "./settings-memory-toggle"
import {
  createMemoryDialog,
  displayTitle,
  emptyForm,
  errorText,
  formOf,
  formatTime,
  MEMORY_PAGE_SIZE,
  saveErrorKey,
  unwrapArray,
  unwrapData,
  unwrapResource,
  type MemoryForm,
  type MemoryRow,
  type MemoryScope,
  type MemorySession,
  type MemoryType,
} from "./memory-dialog-store"
import { MemoryMessageHost, memoryMessage } from "./memory-message"
import { MemoryGraph } from "./memory-graph"

const DESIGN_AGENTS = new Set(["octo_make", "octo_make_plan", "ict_pattern", "octo_design", "octo_code"])
// 会话归属模块:与来源对话跳转保持同一判定(design 会话进 /make,其余进 /insight)
const sessionModule = (session: MemorySession) =>
  DESIGN_AGENTS.has(session.agent ?? "") ? ("design" as const) : ("insight" as const)
const SCOPES: readonly MemoryScope[] = ["personal", "project"]
const TYPES: readonly MemoryType[] = ["user", "feedback", "project", "reference"]
const TYPE_KEYS = {
  user: "memory.dialog.type.user",
  feedback: "memory.dialog.type.feedback",
  project: "memory.dialog.type.project",
  reference: "memory.dialog.type.reference",
} as const
const COLUMN_KEYS = {
  name: "memory.dialog.column.name",
  session: "memory.dialog.column.session",
  scope: "memory.dialog.column.scope",
  type: "memory.dialog.column.type",
  origin: "memory.dialog.column.origin",
  updated: "memory.dialog.column.updated",
  actions: "memory.dialog.column.actions",
} as const
const COLUMNS: Array<{ key: keyof typeof COLUMN_KEYS; width: string }> = [
  { key: "name", width: "28.6%" },
  { key: "session", width: "19.6%" },
  { key: "scope", width: "9.8%" },
  { key: "type", width: "9.8%" },
  { key: "origin", width: "9.8%" },
  { key: "updated", width: "12.8%" },
  { key: "actions", width: "9.8%" },
]

// 记忆编辑表单的输入上限(字):标题 100(与服务端校验一致)、内容 200,新增与编辑都适用。
// 存量 AI 记忆的内容可长达 2000 字:打开编辑时不截断,只禁止继续加长,超限时不允许保存
const TITLE_MAX = 100
const CONTENT_MAX = 200
// 按上限截断;末尾若是被切断的代理对(半个 emoji)则丢弃,避免提交出孤立代理字符
const clampLength = (value: string, max: number) => {
  if (value.length <= max) return value
  const cut = value.slice(0, max)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}
// 输入框的实际上限:已有内容超限时以现有长度为界,避免原生 maxLength 在粘贴/输入法上把旧内容截断
const inputLimit = (value: string | undefined, max: number) => Math.max(max, value?.length ?? 0)

// 色值与尺寸取自设计稿(记忆对话框);按钮、下拉框沿用设置页签的组件样式
const text = "#191919"
const muted = "#777777"
const disabled = "#c9c9c9"
const line = "#dfdfdf"
const primary = "#0a59f7"
const subtle = "rgba(0, 0, 0, 0.03)"

// Tag 色值取自设计稿(彩色标签浅色背景组件)
const SCOPE_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  personal: { background: "#fde6fc", color: "#9f1c8d" }, // 全局 - 粉红色
  project: { background: "rgba(28, 148, 164, 0.15)", color: "#094c57" }, // 项目 - 青色
}
const TYPE_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  user: { background: "rgba(232, 207, 254, 0.6)", color: "#8a21bc" }, // 条件记忆 - 紫色
  feedback: { background: "rgba(213, 211, 253, 0.6)", color: "#281675" }, // 产物记忆 - 靛蓝色
  project: { background: "#dff4cc", color: "#316614" },
  reference: { background: "#fde2bd", color: "#954304" },
}
const ORIGIN_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  user: { background: "rgba(208, 216, 253, 0.5)", color: "#1f55b5" }, // 用户上传 - 蓝色
  ai: { background: "rgba(188, 242, 219, 0.6)", color: "#036142" }, // AI总结 - 绿色
}

const scopeDisplayLabel = (scope: MemoryScope, t: (k: string) => string) =>
  t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")
const typeDisplayLabel = (type: string, t: (k: string) => string) => {
  const matched = TYPES.find((candidate) => candidate === type)
  return t(matched ? TYPE_KEYS[matched] : "memory.dialog.type.project")
}
const originDisplayLabel = (origin: string, t: (k: string) => string) =>
  t(origin === "user" ? "memory.dialog.origin.user" : "memory.dialog.origin.ai")

// 横幅内「新增记忆」按钮:按设计稿「按钮.s2 / 默认尺寸·默认」(节点 2:57143)——
// 32px 高、胶囊圆角、5px 16px 内边距、最小宽 88px、白字 14/22 字重 400、无边框。
// 不能复用 delete-dialog-btn(4px 圆角、固定 88px 宽,且全是 !important 无法覆盖)
const createButtonStyle: JSX.CSSProperties = {
  "min-width": "88px",
  "max-width": "200px",
  padding: "5px 16px",
  "border-radius": "999px",
  border: "none",
  background: "#0a59f7",
  color: "#ffffff",
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
}
// 弹窗内其他主按钮沿用全局 delete-dialog-btn
const dialogButtonClass = "delete-dialog-btn"
const dialogPrimaryButtonClass = "delete-dialog-btn delete-dialog-btn-primary"

const cell = (padding: string): JSX.CSSProperties => ({
  // 设计稿中表格只有行之间的横线,不再画单元格四周边框
  "border-bottom": `1px solid ${line}`,
  "vertical-align": "middle",
  "font-family": formFont,
  "font-size": "14px",
  "line-height": "22px",
  color: text,
  "text-align": "left",
  padding,
  "white-space": "nowrap",
  overflow: "hidden",
  "text-overflow": "ellipsis",
  background: "#ffffff",
})

const formFont = '"HarmonyOS Sans SC", var(--font-family-sans)'
const fieldLabel: JSX.CSSProperties = {
  "font-family": formFont,
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
  color: "rgba(0, 0, 0, 0.9)",
}
// 表单字段容器: 标签与下拉框纵向排列,间距 4px(与设计稿选择框区域一致)
const formFieldStyle: JSX.CSSProperties = { display: "flex", "flex-direction": "column", gap: "4px" }
// 表单下拉框触发器:按设计稿「选择框」——白底、1px 描边、8px 圆角、32px 高、
// 5px 12px 内边距、14/22 常规字重、无阴影(去掉 secondary 按钮自带的投影描边)
const formSelectStyle: JSX.CSSProperties = {
  width: "100%",
  "min-width": "0",
  "justify-content": "space-between",
  height: "32px",
  "border-radius": "8px",
  "font-family": formFont,
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
  border: "1px solid #c9c9c9",
  "box-shadow": "none",
  background: "#ffffff",
  color: "#191919",
  padding: "5px 12px",
  "box-sizing": "border-box",
  cursor: "pointer",
}
// 设计稿中「作用范围」「关联对话」两个选择框的边框为 10% 黑
const formSelectSubtleStyle: JSX.CSSProperties = { ...formSelectStyle, border: "1px solid rgba(0, 0, 0, 0.1)" }
// 表单按钮:按设计稿「按钮」——32px 高、最小宽 88px、胶囊圆角、5px 16px 内边距、
// 14/22 常规字重、无边框、无投影(覆盖 secondary 按钮的阴影描边)
const formButtonStyle: JSX.CSSProperties = {
  height: "32px",
  "min-width": "88px",
  "max-width": "200px",
  padding: "5px 16px",
  "border-radius": "999px",
  border: "none",
  "box-shadow": "none",
  "font-family": formFont,
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
  gap: "4px",
  "box-sizing": "border-box",
}
// 与设置页签的 Select 相同的触发器,宽度撑满所在容器
const selectStyle: JSX.CSSProperties = { width: "100%", "min-width": "0", "justify-content": "space-between" }
const cellSelectStyle: JSX.CSSProperties = { width: "100%", "min-width": "0", padding: "0 6px 0 9px" }
const dialogTitle: JSX.CSSProperties = { "font-size": "20px", "line-height": "22px", "font-weight": 600, color: text }
const dialogActions: JSX.CSSProperties = { display: "flex", "justify-content": "flex-end", gap: "8px" }
// 列表加载圈:与"自动记忆"开关旁的等待圈同一套(描边 + 旋转),放大到 24px
const loadingRing: JSX.CSSProperties = {
  width: "24px",
  height: "24px",
  border: "2px solid rgba(0, 0, 0, 0.1)",
  "border-top-color": primary,
  "border-radius": "50%",
  animation: "memory-toggle-spin 0.8s linear infinite",
}

// 侧栏 tab 图标:内联 SVG + currentColor,颜色跟随所在 tab 的文字色(未选中黑、选中蓝)。
// 路径数据来自设计稿导出的 memory-overview.svg(18 格) 与 memory-categories.svg(16 格)。
const TabIconStyle: JSX.CSSProperties = { "flex-shrink": 0, display: "block" }
const OverviewTabIcon: Component = () => (
  <svg viewBox="0 0 18 18" width={16} height={16} fill="none" style={TabIconStyle} aria-hidden="true">
    <path
      d="M14.7499 10.2427C14.2099 10.2427 13.7074 10.3777 13.2424 10.6477C12.7824 10.9177 12.4174 11.2802 12.1474 11.7352C11.8774 12.1952 11.7424 12.6952 11.7424 13.2352C11.7424 13.7852 11.8774 14.2902 12.1474 14.7502C12.4174 15.2152 12.7824 15.5827 13.2424 15.8527C13.7074 16.1227 14.2099 16.2577 14.7499 16.2577C15.2899 16.2577 15.7899 16.1227 16.2499 15.8527C16.7149 15.5827 17.0824 15.2152 17.3524 14.7502C17.6224 14.2902 17.7574 13.7852 17.7574 13.2352C17.7574 12.6952 17.6224 12.1952 17.3524 11.7352C17.0824 11.2802 16.7149 10.9177 16.2499 10.6477C15.7899 10.3777 15.2899 10.2427 14.7499 10.2427ZM16.1899 12.8902C16.2949 12.8902 16.3849 12.9252 16.4599 12.9952C16.5299 13.0702 16.5649 13.1602 16.5649 13.2652C16.5649 13.3652 16.5299 13.4527 16.4599 13.5277C16.3849 13.6077 16.2949 13.6477 16.1899 13.6477L15.1099 13.6477L15.1099 14.7277C15.1099 14.8327 15.0699 14.9227 14.9899 14.9977C14.9149 15.0677 14.8274 15.1027 14.7274 15.1027C14.6224 15.1027 14.5324 15.0677 14.4574 14.9977C14.3874 14.9227 14.3524 14.8327 14.3524 14.7277L14.3524 13.6477L13.2724 13.6477C13.1624 13.6477 13.0724 13.6077 13.0024 13.5277C12.9324 13.4527 12.8974 13.3652 12.8974 13.2652C12.8974 13.1602 12.9324 13.0702 13.0024 12.9952C13.0724 12.9252 13.1624 12.8902 13.2724 12.8902L14.3524 12.8902L14.3524 11.7952C14.3524 11.6952 14.3874 11.6102 14.4574 11.5402C14.5324 11.4702 14.6224 11.4352 14.7274 11.4352C14.8274 11.4352 14.9149 11.4702 14.9899 11.5402C15.0699 11.6102 15.1099 11.6952 15.1099 11.7952L15.1099 12.8902L16.1899 12.8902Z"
      fill="currentColor"
      fill-rule="nonzero"
    />
    <path
      d="M14.9834 1.69268L14.9924 1.69267C16.5389 1.69267 17.7924 2.94623 17.7924 4.49267L17.7924 10.6546C17.4838 10.2912 17.1114 9.98369 16.6924 9.74935L16.6924 4.57107L16.6888 4.4463C16.6599 3.98284 16.4801 3.59134 16.1495 3.27178C15.9762 3.10435 15.7861 2.98081 15.5791 2.90114C15.394 2.8299 15.1954 2.79375 14.9833 2.79269C14.0486 2.79762 13.2924 3.55681 13.2924 4.49267L13.2924 9.51358C12.8901 9.67013 12.5194 9.88992 12.1924 10.1607L12.1924 4.49267L12.1925 4.48041L5.79242 4.48041L5.79244 4.49267L5.79244 13.1177C5.79244 13.301 5.74661 13.4385 5.65494 13.5302C5.56328 13.6218 5.42578 13.6677 5.24244 13.6677L5.21132 13.6677C4.90102 13.6677 4.72021 13.5147 4.66889 13.2086C4.51059 12.2647 3.95177 11.7927 2.99244 11.7927C2.03312 11.7927 1.4743 12.2647 1.316 13.2086C1.31053 13.2413 1.30358 13.2721 1.29517 13.3013L1.29615 13.3364C1.31231 13.6063 1.37417 13.8545 1.48173 14.0809C1.58142 14.2908 1.72037 14.482 1.89858 14.6546C2.09247 14.8424 2.30533 14.981 2.53715 15.0705C2.74819 15.1519 2.97494 15.1927 3.21742 15.1927L11.2491 15.1927C11.4835 15.6116 11.791 15.984 12.1544 16.2927L3.21742 16.2927C2.41169 16.2927 1.71699 16.01 1.13333 15.4448C0.852246 15.1726 0.634081 14.8709 0.478835 14.5397C0.314825 14.1898 0.221039 13.807 0.197476 13.3912C0.197178 13.386 0.196955 13.3807 0.196808 13.3754L0.192658 13.2268C0.192515 13.2216 0.192444 13.2165 0.192444 13.2114L0.192503 13.129L0.192444 13.1177L0.192444 4.49267C0.192444 3.19018 1.0817 2.09546 2.28622 1.78248C2.51697 1.71991 2.75989 1.68649 3.01124 1.68649C3.70754 1.68851 4.27965 1.85679 4.72758 2.19134C5.10238 2.47128 5.39024 2.86764 5.59115 3.38041L12.3938 3.38041C12.5947 2.86789 12.8825 2.47209 13.2572 2.19303C13.7051 1.85945 14.2773 1.69267 14.9736 1.69267L14.9834 1.69268ZM1.29244 11.2671L1.29244 4.49267C1.29244 4.4489 1.2941 4.40552 1.29735 4.36258C1.39424 3.49095 2.11541 2.79884 3.01124 2.79884C3.0753 2.79854 3.13763 2.80059 3.19824 2.805C4.04009 2.90657 4.69244 3.62341 4.69244 4.49267L4.69244 11.2671C4.46579 11.092 4.22428 10.9569 3.96794 10.8619C3.66368 10.7491 3.33852 10.6927 2.99244 10.6927C2.64637 10.6927 2.3212 10.7491 2.01695 10.8619C1.7606 10.9569 1.5191 11.092 1.29244 11.2671Z"
      fill="currentColor"
      fill-rule="evenodd"
    />
  </svg>
)
const CategoriesTabIcon: Component = () => (
  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" style={TabIconStyle} aria-hidden="true">
    <path
      d="M5.12007 1.66663C5.08896 1.59996 5.0534 1.56219 5.0134 1.5533C4.97785 1.53996 4.94451 1.54663 4.9134 1.5733C4.88229 1.59996 4.86007 1.63108 4.84673 1.66663C4.73118 2.28441 4.44451 2.81996 3.98673 3.2733C3.52451 3.72663 2.98007 4.02219 2.3534 4.15996C2.30896 4.16885 2.28007 4.19552 2.26673 4.23996C2.24896 4.28441 2.25118 4.32441 2.2734 4.35996C2.29562 4.39552 2.32229 4.4133 2.3534 4.4133C2.98007 4.54219 3.52451 4.83552 3.98673 5.2933C4.44451 5.75552 4.73118 6.29552 4.84673 6.9133C4.86896 6.96663 4.90229 6.99996 4.94673 7.0133C4.98673 7.03108 5.02229 7.02885 5.0534 7.00663C5.08896 6.98441 5.11118 6.9533 5.12007 6.9133C5.25785 6.28219 5.55118 5.73996 6.00007 5.28663C6.44896 4.8333 6.98673 4.54219 7.6134 4.4133C7.65785 4.40441 7.69118 4.38219 7.7134 4.34663C7.73562 4.30663 7.73562 4.26885 7.7134 4.2333C7.69118 4.1933 7.65785 4.16885 7.6134 4.15996C6.99562 4.02219 6.46007 3.72663 6.00673 3.2733C5.5534 2.81996 5.25785 2.28441 5.12007 1.66663ZM10.7667 10.8666C10.7578 10.8444 10.7401 10.8266 10.7134 10.8133C10.6867 10.8044 10.6601 10.8044 10.6334 10.8133C10.6067 10.8266 10.5867 10.8444 10.5734 10.8666C10.489 11.2489 10.309 11.5844 10.0334 11.8733C9.7534 12.1622 9.41785 12.3422 9.02673 12.4133C9.00451 12.4266 8.99118 12.4489 8.98673 12.48C8.97785 12.5111 8.97785 12.5377 8.98673 12.56C8.99118 12.5822 9.00451 12.5933 9.02673 12.5933C9.41785 12.6689 9.75562 12.8466 10.0401 13.1266C10.3245 13.4111 10.5023 13.7511 10.5734 14.1466C10.5867 14.1644 10.6067 14.18 10.6334 14.1933C10.6601 14.2022 10.6867 14.2022 10.7134 14.1933C10.7401 14.18 10.7578 14.1644 10.7667 14.1466C10.8512 13.7511 11.0334 13.4111 11.3134 13.1266C11.589 12.8466 11.9245 12.6689 12.3201 12.5933C12.3423 12.5933 12.3578 12.5777 12.3667 12.5466C12.3801 12.5111 12.3801 12.48 12.3667 12.4533C12.3578 12.4266 12.3423 12.4133 12.3201 12.4133C11.9245 12.3289 11.589 12.1489 11.3134 11.8733C11.0334 11.5933 10.8512 11.2577 10.7667 10.8666Z"
      fill="currentColor"
      fill-rule="nonzero"
    />
    <path
      d="M1.18667 6.15996C0.844451 6.80885 0.67334 7.49107 0.67334 8.20663C0.67334 9.16663 0.97334 10.0533 1.57334 10.8666C2.17778 11.6755 3.00001 12.3311 4.04001 12.8333C5.08001 13.3355 6.22445 13.6133 7.47334 13.6666C7.61112 13.6755 7.73112 13.6289 7.83334 13.5266C7.93556 13.4244 7.99112 13.3044 8.00001 13.1666C8.00001 13.0289 7.95556 12.9089 7.86667 12.8066C7.77334 12.7044 7.65778 12.6489 7.52001 12.64C6.43112 12.5866 5.44223 12.3555 4.55334 11.9466C3.66001 11.5333 2.95778 10.9955 2.44667 10.3333C1.93556 9.67552 1.68001 8.96663 1.68001 8.20663C1.68001 7.69552 1.81334 7.1733 2.08001 6.63996C2.14223 6.52441 2.15556 6.39552 2.12001 6.2533C2.08445 6.11552 2.00223 6.01552 1.87334 5.9533C1.75334 5.88663 1.62667 5.87552 1.49334 5.91996C1.36001 5.96441 1.25778 6.04441 1.18667 6.15996ZM8.51334 3.27996C8.50001 3.41774 8.53778 3.54219 8.62667 3.6533C8.71112 3.76885 8.82223 3.83107 8.96001 3.83996C9.97334 3.94663 10.8889 4.20885 11.7067 4.62663C12.52 5.03996 13.16 5.55996 13.6267 6.18663C14.0889 6.80885 14.32 7.47774 14.32 8.1933C14.32 8.68219 14.1978 9.16663 13.9533 9.64663C13.7089 10.1266 13.3733 10.5533 12.9467 10.9266C12.84 11.0244 12.7822 11.1422 12.7733 11.28C12.7689 11.4177 12.8089 11.54 12.8933 11.6466C12.9822 11.7444 13.0933 11.8 13.2267 11.8133C13.36 11.8311 13.48 11.8022 13.5867 11.7266L13.6133 11.6933C14.1822 11.1955 14.6089 10.6422 14.8933 10.0333C15.1822 9.42441 15.3267 8.81108 15.3267 8.1933C15.3267 7.29552 15.0533 6.45996 14.5067 5.68663C13.9556 4.9133 13.2045 4.2733 12.2533 3.76663C11.3067 3.25996 10.2467 2.94885 9.07334 2.8333C8.93556 2.81996 8.81334 2.85774 8.70667 2.94663C8.60001 3.03108 8.53556 3.14219 8.51334 3.27996Z"
      fill="currentColor"
      fill-rule="nonzero"
    />
  </svg>
)

const MemoryTag = (props: { styles: JSX.CSSProperties; children: JSX.Element }) => (
  <span
    style={{
      display: "inline-flex",
      "align-items": "center",
      height: "20px",
      padding: "0 8px",
      "border-radius": "4px",
      "font-size": "12px",
      "line-height": "20px",
      "white-space": "nowrap",
      ...props.styles,
    }}
  >
    {props.children}
  </span>
)

// 弹窗系统不支持嵌套:编辑、确认、提示都作为记忆对话框内部的浮层
const Modal = (props: {
  width: number
  radius: number
  shadow: string
  padding: string
  overlayBackground?: string
  onClose: () => void
  children: JSX.Element
}) => (
  <div
    data-memory-modal-overlay
    style={{
      position: "fixed",
      inset: "0",
      "z-index": "60",
      background: props.overlayBackground ?? "rgba(0, 0, 0, 0.32)",
      display: "flex",
      "align-items": "center",
      "justify-content": "center",
    }}
    onPointerDown={(e) => {
      if (e.target === e.currentTarget) props.onClose()
    }}
  >
    <div
      data-memory-modal
      style={{
        width: `${props.width}px`,
        "max-width": "calc(100vw - 32px)",
        "max-height": "calc(100vh - 32px)",
        overflow: "auto",
        background: "#ffffff",
        "border-radius": `${props.radius}px`,
        padding: props.padding,
        "box-shadow": props.shadow,
        "box-sizing": "border-box",
      }}
    >
      {props.children}
    </div>
  </div>
)

// 表单内下拉框(手写,结构/交互参照项目目录下拉 WorkspaceSwitcher):
// 触发器 + Portal 浮层 + 手动定位,不依赖组件库的 Select
//
// 浮层挂在 body 下,属于弹窗(Kobalte modal)内容之外,需要两处显式处理:
// 1. 弹窗打开时 body 被置 pointer-events: none,浮层与遮罩必须显式 pointer-events: auto
// 2. Kobalte 把弹窗内容之外的 pointerdown 视为"点击外部"并关闭弹窗,浮层与遮罩必须带
//    data-kb-top-layer(Kobalte 自身下拉/浮层用的同一标记)才算作弹窗内部
//
// 当前展开中的下拉浮层(同一时刻只有一个):Esc 时由记忆弹窗的捕获处理器优先只收起浮层
let closeOpenSelect: (() => void) | undefined

interface MemorySelectOption {
  id: string
  label: string
}

const MemorySelect = (props: {
  action: string
  options: MemorySelectOption[]
  value: string
  onChange: (option: MemorySelectOption) => void
  style?: JSX.CSSProperties
  // 可清空:有值时悬停/聚焦显示 x(参照 Element Select 的 clearable),点击后清空为 ""
  clearable?: boolean
  clearLabel?: string
}) => {
  const [open, setOpen] = createSignal(false)
  const [hovered, setHovered] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const [pos, setPos] = createSignal({ top: 0, left: 0 })
  let triggerRef: HTMLButtonElement | undefined
  let panelRef: HTMLDivElement | undefined

  const showClear = () => !!props.clearable && props.value !== "" && (hovered() || focused() || open())

  const GAP = 4
  const BOUNDARY_MARGIN = 8
  // 对应 CSS .memory-select-menu { width: 280px; max-height: 300px },仅在 panelRef 未就绪时兜底
  const FALLBACK_HEIGHT = 300
  const FALLBACK_WIDTH = 280

  const current = () => props.options.find((option) => option.id === props.value)

  function reposition() {
    if (!triggerRef) return
    const rect = triggerRef.getBoundingClientRect()
    const panelRect = panelRef?.getBoundingClientRect()
    const panelHeight = panelRect?.height ?? FALLBACK_HEIGHT
    const panelWidth = panelRect?.width ?? FALLBACK_WIDTH
    const spaceBelow = window.innerHeight - rect.bottom - BOUNDARY_MARGIN
    const spaceAbove = rect.top - BOUNDARY_MARGIN
    const flipUp = spaceBelow < panelHeight + GAP && spaceAbove >= spaceBelow
    const top = flipUp ? Math.max(rect.top - panelHeight - GAP, BOUNDARY_MARGIN) : rect.bottom + GAP
    const maxLeft = window.innerWidth - panelWidth - BOUNDARY_MARGIN
    const left = maxLeft < BOUNDARY_MARGIN ? 0 : Math.min(rect.left, maxLeft)
    setPos({ top, left })
  }

  createEffect(() => {
    if (!open()) return
    reposition()
    const onScroll = (e: Event) => {
      if (panelRef?.contains(e.target as Node)) return
      reposition()
    }
    window.addEventListener("resize", reposition)
    window.addEventListener("scroll", onScroll, true)
    onCleanup(() => {
      window.removeEventListener("resize", reposition)
      window.removeEventListener("scroll", onScroll, true)
    })
  })

  createEffect(() => {
    if (!open()) return
    closeOpenSelect = () => setOpen(false)
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("keydown", handler)
    onCleanup(() => {
      closeOpenSelect = undefined
      document.removeEventListener("keydown", handler)
    })
  })

  return (
    <div
      class="relative w-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        data-action={props.action}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => setOpen(!open())}
        style={{
          ...(props.style ?? formSelectStyle),
          display: "flex",
          "align-items": "center",
          gap: "8px",
          "text-align": "left",
          overflow: "hidden",
          cursor: "pointer",
        }}
      >
        <span
          style={{
            flex: "1",
            "min-width": "0",
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
          }}
        >
          {current()?.label ?? ""}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10.0034 10"
          fill="none"
          style={{
            "flex-shrink": "0",
            transform: open() ? "rotate(180deg)" : "none",
            transition: "transform 0.2s ease",
            visibility: showClear() ? "hidden" : "visible",
          }}
        >
          <path
            d="M4.64832 7.6045L0.148315 3.10462C-0.0494385 2.90662 -0.0494385 2.59547 0.148315 2.39747C0.346558 2.19953 0.657593 2.19953 0.855347 2.39753L5.00183 6.54383L9.14783 2.39753C9.34607 2.19953 9.6571 2.19953 9.85486 2.39747C10.0531 2.59547 10.0531 2.90662 9.85486 3.10462L5.35535 7.6045C5.25769 7.7021 5.13953 7.75092 5.00183 7.75092C4.86365 7.75092 4.74597 7.7021 4.64832 7.6045Z"
            fill="rgb(119,119,119)"
            fill-rule="evenodd"
          />
        </svg>
      </button>
      <Show when={showClear()}>
        <button
          type="button"
          class="memory-select-clear"
          aria-label={props.clearLabel ?? "Clear"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            setOpen(false)
            props.onChange({ id: "", label: "" })
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="6" stroke="currentColor" stroke-width="1.2" />
            <path
              d="M4.8 4.8L9.2 9.2M9.2 4.8L4.8 9.2"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </Show>
      <Show when={open()}>
        <Portal>
          <div
            data-kb-top-layer=""
            style={{ position: "fixed", inset: "0", "z-index": "99998", "pointer-events": "auto" }}
            onClick={() => setOpen(false)}
          />
          <div
            ref={panelRef}
            data-kb-top-layer=""
            data-memory-select-menu
            class="memory-select-menu"
            role="listbox"
            style={{ top: `${pos().top}px`, left: `${pos().left}px` }}
          >
            <div class="memory-select-list">
              <For each={props.options}>
                {(option) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.id === props.value}
                    class="memory-select-item"
                    classList={{ "memory-select-item-active": option.id === props.value }}
                    onClick={() => {
                      setOpen(false)
                      if (option.id !== props.value) props.onChange(option)
                    }}
                  >
                    <span class="memory-select-item-name">{option.label}</span>
                    <Show when={option.id === props.value}>
                      <svg class="memory-select-check" width="14" height="14" viewBox="0 0 14 14" fill="none">
                        <path
                          d="M2.5 7.5L5.5 10.5L11.5 3.5"
                          stroke="currentColor"
                          stroke-width="1.5"
                          fill="none"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  )
}

interface MemoryCascaderGroup {
  id: string
  label: string
  options: MemorySelectOption[]
}

// 表单内级联选择框(手写,交互参照 Element Cascader):
// 一级分类(insight/design) + 二级会话,点击二级叶子即选中并关闭
const MemoryCascader = (props: {
  action: string
  groups: MemoryCascaderGroup[]
  value: string
  onChange: (option: MemorySelectOption) => void
  style?: JSX.CSSProperties
  clearable?: boolean
  clearLabel?: string
  emptyLabel?: string
}) => {
  const [open, setOpen] = createSignal(false)
  const [hovered, setHovered] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const [activeGroup, setActiveGroup] = createSignal("")
  const [pos, setPos] = createSignal({ top: 0, left: 0 })
  let triggerRef: HTMLButtonElement | undefined
  let panelRef: HTMLDivElement | undefined

  const GAP = 4
  const BOUNDARY_MARGIN = 8
  // 对应 CSS .memory-cascade-menu { width: 440px; max-height: 300px },仅在 panelRef 未就绪时兜底
  const FALLBACK_HEIGHT = 300
  const FALLBACK_WIDTH = 440

  const selected = () => {
    for (const group of props.groups) {
      const option = group.options.find((candidate) => candidate.id === props.value)
      if (option) return { group, option }
    }
    return undefined
  }
  const activeOptions = () => props.groups.find((group) => group.id === activeGroup())?.options ?? []
  const showClear = () => !!props.clearable && props.value !== "" && (hovered() || focused() || open())

  function toggle() {
    if (!open()) setActiveGroup(selected()?.group.id ?? props.groups[0]?.id ?? "")
    setOpen(!open())
  }

  function reposition() {
    if (!triggerRef) return
    const rect = triggerRef.getBoundingClientRect()
    const panelRect = panelRef?.getBoundingClientRect()
    const panelHeight = panelRect?.height ?? FALLBACK_HEIGHT
    const panelWidth = panelRect?.width ?? FALLBACK_WIDTH
    const spaceBelow = window.innerHeight - rect.bottom - BOUNDARY_MARGIN
    const spaceAbove = rect.top - BOUNDARY_MARGIN
    const flipUp = spaceBelow < panelHeight + GAP && spaceAbove >= spaceBelow
    const top = flipUp ? Math.max(rect.top - panelHeight - GAP, BOUNDARY_MARGIN) : rect.bottom + GAP
    const maxLeft = window.innerWidth - panelWidth - BOUNDARY_MARGIN
    const left = maxLeft < BOUNDARY_MARGIN ? 0 : Math.min(rect.left, maxLeft)
    setPos({ top, left })
  }

  createEffect(() => {
    if (!open()) return
    reposition()
    const onScroll = (e: Event) => {
      if (panelRef?.contains(e.target as Node)) return
      reposition()
    }
    window.addEventListener("resize", reposition)
    window.addEventListener("scroll", onScroll, true)
    onCleanup(() => {
      window.removeEventListener("resize", reposition)
      window.removeEventListener("scroll", onScroll, true)
    })
  })

  createEffect(() => {
    if (!open()) return
    closeOpenSelect = () => setOpen(false)
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("keydown", handler)
    onCleanup(() => {
      closeOpenSelect = undefined
      document.removeEventListener("keydown", handler)
    })
  })

  return (
    <div
      class="relative w-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        data-action={props.action}
        aria-haspopup="tree"
        aria-expanded={open()}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={toggle}
        style={{
          ...(props.style ?? formSelectStyle),
          display: "flex",
          "align-items": "center",
          gap: "8px",
          "text-align": "left",
          overflow: "hidden",
          cursor: "pointer",
        }}
      >
        <span
          style={{
            flex: "1",
            "min-width": "0",
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
          }}
        >
          {selected() ? `${selected()!.group.label} / ${selected()!.option.label}` : ""}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10.0034 10"
          fill="none"
          style={{
            "flex-shrink": "0",
            transform: open() ? "rotate(180deg)" : "none",
            transition: "transform 0.2s ease",
            visibility: showClear() ? "hidden" : "visible",
          }}
        >
          <path
            d="M4.64832 7.6045L0.148315 3.10462C-0.0494385 2.90662 -0.0494385 2.59547 0.148315 2.39747C0.346558 2.19953 0.657593 2.19953 0.855347 2.39753L5.00183 6.54383L9.14783 2.39753C9.34607 2.19953 9.6571 2.19953 9.85486 2.39747C10.0531 2.59547 10.0531 2.90662 9.85486 3.10462L5.35535 7.6045C5.25769 7.7021 5.13953 7.75092 5.00183 7.75092C4.86365 7.75092 4.74597 7.7021 4.64832 7.6045Z"
            fill="rgb(119,119,119)"
            fill-rule="evenodd"
          />
        </svg>
      </button>
      <Show when={showClear()}>
        <button
          type="button"
          class="memory-select-clear"
          aria-label={props.clearLabel ?? "Clear"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            setOpen(false)
            props.onChange({ id: "", label: "" })
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="6" stroke="currentColor" stroke-width="1.2" />
            <path
              d="M4.8 4.8L9.2 9.2M9.2 4.8L4.8 9.2"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </Show>
      <Show when={open()}>
        <Portal>
          <div
            data-kb-top-layer=""
            style={{ position: "fixed", inset: "0", "z-index": "99998", "pointer-events": "auto" }}
            onClick={() => setOpen(false)}
          />
          <div
            ref={panelRef}
            data-kb-top-layer=""
            data-memory-cascade-menu
            class="memory-select-menu memory-cascade-menu"
            role="tree"
            style={{ top: `${pos().top}px`, left: `${pos().left}px` }}
          >
            <div class="memory-cascade-panels">
              <div class="memory-cascade-panel">
                <For each={props.groups}>
                  {(group) => (
                    <button
                      type="button"
                      role="treeitem"
                      aria-expanded={group.id === activeGroup()}
                      aria-selected={group.id === selected()?.group.id}
                      class="memory-select-item"
                      classList={{ "memory-select-item-active": group.id === activeGroup() }}
                      onMouseEnter={() => setActiveGroup(group.id)}
                      onClick={() => setActiveGroup(group.id)}
                    >
                      <span class="memory-select-item-name">{group.label}</span>
                      <svg class="memory-cascade-arrow" width="10" height="10" viewBox="0 0 10 10" fill="none">
                        <path
                          d="M3.5 1.8L7.2 5L3.5 8.2"
                          stroke="currentColor"
                          stroke-width="1.2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </For>
              </div>
              <div class="memory-cascade-panel memory-cascade-panel-child">
                <Show
                  when={activeOptions().length > 0}
                  fallback={<div class="memory-cascade-empty">{props.emptyLabel ?? ""}</div>}
                >
                  <For each={activeOptions()}>
                    {(option) => (
                      <button
                        type="button"
                        role="treeitem"
                        aria-selected={option.id === props.value}
                        class="memory-select-item"
                        classList={{ "memory-select-item-active": option.id === props.value }}
                        onClick={() => {
                          setOpen(false)
                          if (option.id !== props.value) props.onChange(option)
                        }}
                      >
                        <span class="memory-select-item-name">{option.label}</span>
                        <Show when={option.id === props.value}>
                          <svg class="memory-select-check" width="14" height="14" viewBox="0 0 14 14" fill="none">
                            <path
                              d="M2.5 7.5L5.5 10.5L11.5 3.5"
                              stroke="currentColor"
                              stroke-width="1.5"
                              fill="none"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                          </svg>
                        </Show>
                      </button>
                    )}
                  </For>
                </Show>
              </div>
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  )
}

// SDK 生成的字段类型比界面所需的更宽(数值字面量联合),此处收窄为界面模型
const memoryRow = (row: unknown) => row as MemoryRow
const memoryRows = (rows: unknown) => rows as MemoryRow[]

export const DialogMemory: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const projectDir = useProjectDir()
  const openSession = useSessionOpener()
  const [ui, setUi] = createStore<{
    query: string
    editor?: { row?: MemoryRow; form: MemoryForm }
    confirm?: MemoryRow
    notice?: string
    // 跨项目跳转的待确认会话;jumping = 确认后的校验在途
    jump?: Session
    jumping?: boolean
  }>({ query: "" })

  // Tab 状态:"overview"=记忆全景, "categories"=记忆类目
  const [activeTab, setActiveTab] = createSignal<"overview" | "categories">("categories")

  // 请求失败的提示文案:有具体原因时合并成「请求失败：原因」一行,否则只显示标题
  const errorMessage = (detail?: string) => {
    const title = language.t("common.requestFailed")
    return detail ? language.t("memory.message.detail", { title, detail }) : title
  }

  // 记忆全景的「自动记忆」开关:与设置-记忆管理完全同一套(读取 memory.enabled,
  // 乐观翻转 + 并发锁 + 保存后校验),两处入口操作的是同一份配置
  const memoryEnabled = () => memoryEnabledOf(memoryInfoOf(globalSync.data.config))
  const memoryToggle = createMemoryToggle({
    configReady: () => globalSync.configReady,
    updateConfig: globalSync.updateConfig,
    refreshConfig: globalSync.refreshConfig,
    syncFailed: () => language.t("settings.memory.syncFailed"),
    onError: (message) => memoryMessage.error(errorMessage(message)),
  })

  const t = (key: Parameters<typeof language.t>[0], params?: Record<string, string | number | boolean>) =>
    language.t(key, params)
  const client = (directory: string) => globalSDK.createClient({ directory })
  // 目录按 home 缩写展示(~ 开头),与项目目录下拉一致
  const displayPath = (directory: string) => {
    const home = globalSync.data.path.home
    return home && directory.startsWith(home) ? "~" + directory.slice(home.length) : directory
  }

  const store = createMemoryDialog({
    directory: projectDir,
    pageSize: MEMORY_PAGE_SIZE,
    // 表格每次只取一页(服务端按更新时间倒序、按搜索词过滤),不一次性加载全部记忆;
    // 请求失败或没有数据时抛出明确错误(不把 undefined 断言成对象、不伪装成空列表)
    load: async (directory, page) => {
      const data = unwrapData(
        await client(directory).memory.page({
          scope: "all",
          ...(page.q ? { q: page.q } : {}),
          limit: MEMORY_PAGE_SIZE,
          offset: page.offset,
        }),
        t("memory.dialog.loadFailed"),
      )
      // SDK 把数值字段的类型生成为 number 与几个特殊字面量的联合,这里统一转成数字
      return { rows: memoryRows(data.items), total: Number(data.total) }
    },
    remove: async (directory, row) => {
      ensureSuccess(
        (await client(directory).memory.remove({ topic: row.topic, scope: row.scope })).data,
        t("memory.dialog.removeFailed"),
      )
    },
    save: async (directory, form, current) => {
      const sdk = client(directory)
      const body = {
        title: form.title.trim(),
        content: form.content.trim(),
        type: form.type,
        // 表单不再提供来源:编辑时原样保留已存的值,新增的记忆没有来源
        source: current?.source ?? "",
        session_id: form.sessionId,
      }
      const result = current
        ? await sdk.memory.update({ ...body, topic: current.topic, query_scope: current.scope, body_scope: form.scope })
        : await sdk.memory.create({ ...body, scope: form.scope })
      // 保存失败:服务端携带稳定原因码时展示本地化提示(冲突/迁移失败/敏感内容/关联会话不存在),
      // 其余原因沿用服务端消息(服务端消息不含用户提交的原始内容)
      if (!result.data) {
        const key = saveErrorKey(result.error)
        throw new Error(key ? t(key) : errorText(result.error, t("memory.dialog.saveFailed")))
      }
      return memoryRow(result.data)
    },
    // 关联对话候选:由 store 按 directory 缓存(目录切换后旧缓存失效、迟到响应丢弃)。
    // 请求失败抛出(由 store 恢复加载态并上报),只有真实成功返回空数组才算已加载
    // 只保留当前项目的会话(同一目录判定,避免混入其他项目的对话)
    loadSessions: async (directory) =>
      unwrapArray(
        await client(directory).session.list({ directory, roots: true, limit: 100 }),
        t("memory.dialog.loadSessionsFailed"),
      ).filter((session) => sameDirectory(session.directory, directory)),
    onError: (message) => memoryMessage.error(errorMessage(message)),
  })

  // 记忆全景的知识图谱单独拉取全部记忆(表格仍只取当前页);请求按 directory + 序号校验,
  // 项目切换或旧响应迟到时不得写入当前图谱
  const [graph, setGraph] = createStore<{
    directory: string
    rows: MemoryRow[]
    loading: boolean
    loaded: boolean
    error?: string
  }>({ directory: "", rows: [], loading: false, loaded: false })
  let graphSeq = 0
  const loadGraph = async (silent = false) => {
    const directory = projectDir()
    const request = ++graphSeq
    if (!directory) {
      setGraph({ directory: "", rows: [], loading: false, loaded: true, error: undefined })
      return
    }
    const keep = silent && graph.directory === directory
    setGraph({
      loading: true,
      error: undefined,
      ...(keep ? {} : { directory, rows: [], loaded: false }),
    })
    try {
      const rows = memoryRows(
        unwrapArray(await client(directory).memory.list({ scope: "all" }), t("memory.dialog.loadFailed")),
      )
      if (request !== graphSeq) return
      setGraph({ directory, rows, loading: false, loaded: true, error: undefined })
    } catch (error) {
      if (request !== graphSeq) return
      setGraph({ loading: false, loaded: true, error: errorText(error, t("memory.dialog.loadFailed")) })
    }
  }
  const refreshGraph = () => {
    if (activeTab() === "overview") void loadGraph(true)
  }

  const isSameRow = (a?: MemoryRow, b?: MemoryRow) => !!a && !!b && a.topic === b.topic && a.scope === b.scope
  const scopeLabel = (scope: MemoryScope) =>
    t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")
  const typeLabel = (type: string) => {
    const matched = TYPES.find((candidate) => candidate === type)
    return t(matched ? TYPE_KEYS[matched] : "memory.dialog.type.project")
  }
  // 只展示已成功加载且属于当前项目目录的数据:loadedDirectory 与当前目录不一致时视为无数据
  // (项目切换后、加载完成前,或弹窗重新打开时,绝不残留上一个项目的记忆)
  const currentRows = createMemo(() => (store.store.loadedDirectory === projectDir() ? store.store.rows : []))
  // 分页与搜索都由服务端完成:当前页码由偏移量换算(每页 10 条,按更新时间倒序)
  const page = () => store.store.offset / MEMORY_PAGE_SIZE

  // 搜索在服务端完成:输入停顿 250ms 后以当前关键词从第一页重新取数,
  // 避免每输入一个字符就发一次请求
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(
    on(
      () => ui.query,
      (value) => {
        clearTimeout(searchTimer)
        searchTimer = setTimeout(() => void store.search(value), 250)
      },
      { defer: true },
    ),
  )
  onCleanup(() => clearTimeout(searchTimer))

  const closeEditor = () => setUi("editor", undefined)
  const openCreate = () => setUi("editor", { form: emptyForm() })
  const openEdit = (row: MemoryRow) => setUi("editor", { row, form: formOf(row) })
  const askRemove = (row: MemoryRow) => setUi("confirm", row)

  const remove = async (row: MemoryRow) => {
    setUi("confirm", undefined)
    if (!(await store.remove(row))) return
    if (isSameRow(ui.editor?.row, row)) closeEditor()
    // 删除成功走消息提示(设计稿的 message 组件),不再用 toast
    memoryMessage.success(t("memory.dialog.removed"))
    refreshGraph()
  }

  const submit = async () => {
    const editor = ui.editor
    if (!editor) return
    if (!editor.form.title.trim() || !editor.form.content.trim()) {
      memoryMessage.error(
        t(editor.form.title.trim() ? "memory.dialog.editor.contentRequired" : "memory.dialog.editor.titleRequired"),
      )
      return
    }
    // 存量记忆可能超限(AI 提取的内容可长达 2000 字):打开时不截断,超限则不允许保存,提示先删减
    const overLimit =
      editor.form.title.length > TITLE_MAX
        ? "memory.dialog.editor.titleTooLong"
        : editor.form.content.length > CONTENT_MAX
          ? "memory.dialog.editor.contentTooLong"
          : undefined
    if (overLimit) {
      memoryMessage.error(t(overLimit))
      return
    }
    // 查重由服务端在保存时执行(表格只加载当前页,前端不再持有全部记忆):
    // 名称与内容都相同的记忆已存在时,服务端返回原因码 duplicate,映射为下方提示
    if (await store.save(editor.form, editor.row)) {
      closeEditor()
      memoryMessage.success(t("memory.dialog.saved"))
      refreshGraph()
    }
  }

  const changeScope = async (row: MemoryRow, scope: MemoryScope) => {
    if (scope !== row.scope && (await store.save({ ...formOf(row), scope }, row))) {
      memoryMessage.success(t("memory.dialog.saved"))
      refreshGraph()
    }
  }

  // 取会话:404 → 会话确实不存在(提示已删除);网络错误/其他服务端错误 → 按请求失败提示,不误报为"已删除"
  const loadSession = async (sessionID: string, directory: string) => {
    try {
      const session = unwrapResource(await client(directory).session.get({ sessionID, directory }), t("common.requestFailed"))
      if (!session) setUi("notice", t("memory.dialog.sessionDeleted"))
      return session
    } catch (error) {
      memoryMessage.error(errorMessage(errorText(error, t("common.requestFailed"))))
      return undefined
    }
  }

  const go = (session: Session) => {
    dialog.close()
    openSession({
      sessionID: session.id,
      directory: session.directory,
      module: DESIGN_AGENTS.has(session.agent ?? "") ? "make" : "insight",
    })
  }

  // 来源对话跳转:同项目直接跳;会话属于别的项目(全局记忆)时先确认,确认前不关闭记忆弹窗
  const jump = async (row: MemoryRow) => {
    const sessionID = row.source_session_id
    const directory = projectDir()
    if (!sessionID || !directory) return
    const session = await loadSession(sessionID, directory)
    if (!session) return
    if (sameDirectory(session.directory, directory)) return go(session)
    setUi("jump", session)
  }

  // 确认序号:校验在途时取消/关闭,结果回来后不再跳转
  let jumpSeq = 0
  const closeJump = () => {
    jumpSeq++
    setUi({ jump: undefined, jumping: false })
  }
  const confirmJump = async () => {
    const session = ui.jump
    if (!session || ui.jumping) return
    const request = ++jumpSeq
    setUi("jumping", true)
    // 切项目前用目标目录校验一次(顺带拉起目标项目):目录不可用或会话已删就不切
    const verified = await loadSession(session.id, session.directory)
    if (request !== jumpSeq) return
    setUi({ jump: undefined, jumping: false })
    if (verified) go(verified)
  }

  // 项目切换:记忆列表重新加载(页位置回到第一页,由 store 按目录切换处理);
  // 知识图谱先清空上一个项目的数据,若正在看全景则由下方 effect 重新加载
  createEffect(
    on(projectDir, () => {
      graphSeq++
      setGraph({ directory: "", rows: [], loading: false, loaded: false, error: undefined })
      void store.refresh()
    }),
  )
  createEffect(
    on([activeTab, projectDir], ([tab]) => {
      if (tab === "overview") void loadGraph()
    }),
  )
  // 知识图谱的根节点:当前项目目录名,取不到时回退到通用文案
  const graphRootLabel = () => getFilename(projectDir()) || t("memory.dialog.graph.root")

  // 关联对话候选(缓存与请求凭证由 store 维护,这里只负责触发时机):
  // - 编辑器打开时加载;编辑器保持打开期间切换项目,按新目录重新加载
  // - 项目切换时旧缓存与在途请求一并失效(编辑器未打开同样失效,
  //   避免下次打开时先闪现旧项目的会话);失效与加载在同一处按序执行
  createEffect(
    on([() => ui.editor !== undefined, projectDir], ([open], previous) => {
      if (previous && previous[1] !== projectDir()) store.invalidateSessions()
      if (open) void store.loadSessions()
    }),
  )

  // 自动提取时标题可能还没生成:没有标题快照的来源会话按当前标题补齐
  createEffect(
    on(
      () => store.store.rows.filter((row) => row.source_session_id && !row.source_session_title).length,
      async () => {
        const directory = projectDir()
        for (const row of store.store.rows) {
          if (!row.source_session_id || row.source_session_title || !directory) continue
          const sessionID = row.source_session_id
          // 补齐标题是尽力而为:404(会话已删除)或请求失败都跳过这一条,不打断其余行的补齐
          let title: string | undefined
          try {
            title = unwrapResource(await client(directory).session.get({ sessionID, directory }), t("common.requestFailed"))?.title
          } catch {
            title = undefined
          }
          if (title) store.setSessionTitle(row, title)
        }
      },
    ),
  )

  // 浮层打开时 Esc 只关闭最上层浮层(捕获阶段拦截,避免同时关闭外层对话框)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return
    // 下拉浮层在最上层:Esc 只收起浮层(捕获阶段拦截,避免连带关闭编辑弹窗与记忆弹窗)
    if (closeOpenSelect) {
      closeOpenSelect()
      e.stopImmediatePropagation()
      return
    }
    if (ui.notice || ui.confirm || ui.jump || ui.editor) e.stopPropagation()
    if (ui.notice) return setUi("notice", undefined)
    if (ui.confirm) return setUi("confirm", undefined)
    if (ui.jump) return closeJump()
    if (ui.editor) closeEditor()
  }
  onMount(() => window.addEventListener("keydown", onKeyDown, true))
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))

  const form = () => ui.editor?.form
  const setForm = <K extends keyof MemoryForm>(key: K, value: MemoryForm[K]) => setUi("editor", "form", key, value)
  const scopeOptions = () => SCOPES.map((id) => ({ id, label: scopeLabel(id) }))
  const typeOptions = () => TYPES.map((id) => ({ id, label: typeLabel(id) }))
  const sessionOptions = (module: "insight" | "design") =>
    store.store.sessions
      .filter((session) => sessionModule(session) === module)
      .map((session) => ({ id: session.id, label: session.title?.trim() || session.id }))
  // 关联对话级联:一级 insight / design,二级当前项目的会话
  const sessionGroups = () => [
    { id: "insight", label: "Insight", options: sessionOptions("insight") },
    { id: "design", label: "Design", options: sessionOptions("design") },
  ]
  const originKey = (row: MemoryRow) =>
    row.origin === "user" ? "memory.dialog.origin.user" : "memory.dialog.origin.ai"

  return (
    <Dialog size="x-large" transition class="memory-dialog" style={{ height: "100%" }}>
      <style>{`
        @keyframes memory-toggle-spin {
          to { transform: rotate(360deg); }
        }
        /* 弹窗最大 1400x800;小窗口按视口收缩,左右/上下各固定留出 32px 空隙,不贴外层窗口 */
        [data-slot="dialog-container"]:has(.memory-dialog) {
          width: min(1400px, calc(100vw - 64px)) !important;
          height: min(800px, calc(100vh - 64px)) !important;
        }
        .memory-dialog {
          border-radius: 20px !important;
          background: #fff !important;
          box-shadow: 0 16px 48px 0 rgba(0, 0, 0, 0.16) !important;
        }
        .memory-dialog input::placeholder,
        .memory-dialog textarea::placeholder {
          color: #aeaeae;
        }
        /* 记忆全景的自动记忆开关:几何与配色与设置弹窗内的开关完全一致
           (规则仅限本弹窗的 .memory-overview-switch,不影响其他开关) */
        .memory-dialog .memory-overview-switch [data-slot="switch-control"] {
          width: 38px !important;
          height: 20px !important;
          border-radius: 999px !important;
          background: #c2c2c2 !important;
          border: none !important;
        }
        .memory-dialog .memory-overview-switch [data-slot="switch-thumb"] {
          width: 16px !important;
          height: 16px !important;
          border-radius: 999px !important;
          background: #fff !important;
          box-shadow: 0 0 4px 0 rgba(0, 0, 0, 0.4) !important;
          border: none !important;
          transform: translateX(2px) !important;
        }
        .memory-dialog .memory-overview-switch [data-checked] [data-slot="switch-control"] {
          background: #0a59f7 !important;
          border: none !important;
        }
        .memory-dialog .memory-overview-switch [data-checked] [data-slot="switch-thumb"] {
          transform: translateX(20px) !important;
          border: none !important;
        }
        /* 表单内手写下拉框(结构/样式参照项目目录下拉 WorkspaceSwitcher) */
        .memory-select-menu {
          position: fixed;
          z-index: 99999;
          /* 弹窗(Kobalte modal)打开时会给 body 置 pointer-events: none,浮层在 body 下必须显式恢复,
             否则下拉内容点不动 */
          pointer-events: auto;
          display: flex;
          flex-direction: column;
          gap: 2px;
          width: 280px;
          max-height: 300px;
          overflow: hidden;
          padding: 4px;
          background: #ffffff;
          border: 1px solid #E5E7EB;
          border-radius: 8px;
          box-shadow: 0 4px 12px 0 rgba(0, 0, 0, 0.16);
          animation: memory-select-pop-in 120ms cubic-bezier(0.23, 1, 0.32, 1);
          box-sizing: border-box;
        }
        .memory-select-list {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 2px;
          overscroll-behavior: contain;
        }
        @keyframes memory-select-pop-in {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        .memory-select-item {
          display: flex;
          align-items: center;
          gap: 8px;
          width: 100%;
          padding: 6px 8px;
          background: transparent;
          border: none;
          border-radius: 6px;
          cursor: pointer;
          text-align: left;
          transition: background 100ms cubic-bezier(0.4, 0, 0.2, 1);
        }
        .memory-select-item:hover {
          background: rgba(0, 0, 0, 0.05);
        }
        .memory-select-item-active,
        .memory-select-item-active:hover {
          background: var(--octo-brand-a8, rgba(10, 89, 247, 0.08));
        }
        .memory-select-item-name {
          flex: 1;
          min-width: 0;
          font-size: 14px;
          line-height: 20px;
          color: rgba(0, 0, 0, 0.9);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .memory-select-check {
          flex-shrink: 0;
          color: var(--octo-brand, #0a59f7);
        }
        /* 下拉框清空按钮:有值且悬停/聚焦时替代箭头显示在右侧 */
        .memory-select-clear {
          position: absolute;
          right: 12px;
          top: 50%;
          transform: translateY(-50%);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 14px;
          height: 14px;
          padding: 0;
          border: none;
          background: transparent;
          color: #777777;
          cursor: pointer;
        }
        .memory-select-clear:hover {
          color: #0a59f7;
        }
        /* 关联对话级联选择:两列面板,一级分类 + 二级会话 */
        .memory-cascade-menu {
          width: 440px;
        }
        .memory-cascade-panels {
          display: flex;
          flex: 1 1 auto;
          min-height: 0;
          gap: 2px;
        }
        .memory-cascade-panel {
          display: flex;
          flex-direction: column;
          gap: 2px;
          width: 50%;
          min-width: 0;
          min-height: 0;
          overflow-y: auto;
          overscroll-behavior: contain;
        }
        .memory-cascade-panel-child {
          border-left: 1px solid #E5E7EB;
          padding-left: 2px;
          box-sizing: border-box;
        }
        .memory-cascade-arrow {
          flex-shrink: 0;
          color: rgba(0, 0, 0, 0.45);
        }
        .memory-cascade-empty {
          padding: 6px 8px;
          font-size: 13px;
          line-height: 20px;
          color: rgba(0, 0, 0, 0.45);
        }
        .memory-dialog [data-action="memory-editor-save"]:disabled {
          opacity: 0.45;
        }
        /* 弹窗内所有可点击控件统一用手形光标(禁用态保持原样式) */
        .memory-dialog button:not(:disabled),
        .memory-dialog [data-component="button"]:not(:disabled),
        .memory-dialog [data-component="icon-button"]:not(:disabled) {
          cursor: pointer;
        }
        /* 记忆全景的自动记忆开关 */
        .memory-dialog .memory-overview-switch [data-component="switch"]:not([data-disabled]):not([data-readonly]) {
          cursor: pointer;
        }
      `}</style>
      <div
        data-memory-dialog
        style={{ display: "flex", "flex-direction": "column", width: "100%", height: "100%", "min-height": "0" }}
      >
        <div
          data-memory-titlebar
          style={{
            height: "64px",
            "flex-shrink": 0,
            display: "flex",
            "align-items": "center",
            gap: "16px",
            padding: "16px",
            "border-bottom": `1px solid ${line}`,
            "box-sizing": "border-box",
          }}
        >
          <span style={{ "font-size": "16px", "line-height": "24px", "font-weight": 700, color: text, flex: "1" }}>
            {t("memory.dialog.title")}
          </span>
          <div style={{ display: "flex", "align-items": "center", gap: "24px", "flex-shrink": 0 }}>
            {/* 与设置页签的搜索框同一套(见 settings-memory.tsx) */}
            <div
              style={{
                display: "flex",
                "align-items": "center",
                gap: "10px",
                padding: "9px 16px 9px 9px",
                background: "#ffffff",
                border: `1px solid ${line}`,
                "border-radius": "999px",
                width: "220px",
                "flex-shrink": 0,
                "box-sizing": "border-box",
              }}
            >
              <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
              <TextField
                data-action="memory-dialog-search"
                variant="ghost"
                type="text"
                value={ui.query}
                onChange={(value) => setUi("query", value)}
                placeholder={t("memory.dialog.search.placeholder")}
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
                class="flex-1 min-w-0"
              />
              <Show when={ui.query}>
                <IconButton icon="circle-x" variant="ghost" onClick={() => setUi("query", "")} />
              </Show>
            </div>
            <IconButton
              data-action="memory-dialog-close"
              icon="close-small"
              variant="ghost"
              size="small"
              style={{ color: text, "margin-right": "-2px" }}
              aria-label={t("memory.dialog.close")}
              onClick={() => dialog.close()}
            />
          </div>
        </div>

        <div style={{ display: "flex", flex: "1", "min-height": "0" }}>
          <aside
            data-memory-nav
            style={{
              width: "clamp(160px, 18vw, 240px)",
              "flex-shrink": 0,
              padding: "8px 16px 16px",
              "border-right": `1px solid ${line}`,
              "box-sizing": "border-box",
            }}
          >
            {/* 记忆全景 tab */}
            <div
              data-action="memory-dialog-tab-overview"
              onClick={() => setActiveTab("overview")}
              style={{
                position: "relative",
                display: "flex",
                "align-items": "center",
                gap: "8px",
                height: "40px",
                padding: "8px 16px",
                "border-radius": "8px",
                background: activeTab() === "overview" ? "rgba(10, 89, 247, 0.08)" : "transparent",
                "font-size": "14px",
                "line-height": "22px",
                color: activeTab() === "overview" ? primary : "rgba(0, 0, 0, 0.6)",
                cursor: "pointer",
                "box-sizing": "border-box",
                "margin-bottom": "4px",
              }}
            >
              <OverviewTabIcon />
              <span>{t("memory.dialog.tab.overview")}</span>
              <Show when={activeTab() === "overview"}>
                <span
                  style={{
                    position: "absolute",
                    right: "8px",
                    top: "8px",
                    width: "4px",
                    height: "24px",
                    "border-radius": "999px",
                    background: primary,
                  }}
                />
              </Show>
            </div>
            {/* 记忆类目 tab */}
            <div
              data-action="memory-dialog-tab-categories"
              onClick={() => setActiveTab("categories")}
              style={{
                position: "relative",
                display: "flex",
                "align-items": "center",
                gap: "8px",
                height: "40px",
                padding: "8px 16px",
                "border-radius": "8px",
                background: activeTab() === "categories" ? "rgba(10, 89, 247, 0.08)" : "transparent",
                "font-size": "14px",
                "line-height": "22px",
                color: activeTab() === "categories" ? primary : "rgba(0, 0, 0, 0.6)",
                cursor: "pointer",
                "box-sizing": "border-box",
              }}
            >
              <CategoriesTabIcon />
              <span>{t("memory.dialog.tab.categories")}</span>
              <Show when={activeTab() === "categories"}>
                <span
                  style={{
                    position: "absolute",
                    right: "8px",
                    top: "8px",
                    width: "4px",
                    height: "24px",
                    "border-radius": "999px",
                    background: primary,
                  }}
                />
              </Show>
            </div>
          </aside>

          <section
            data-memory-content
            style={{
              flex: "1",
              "min-width": "0",
              "min-height": "0",
              display: "flex",
              "flex-direction": "column",
              gap: "clamp(12px, 2vw, 24px)",
              padding: "clamp(12px, 2vw, 24px)",
              "box-sizing": "border-box",
            }}
          >
            <Show when={activeTab() === "overview"}>
              {/* 记忆全景内容:上方为自动记忆开关,下方为记忆知识图谱画布 */}
              <div
                style={{
                  flex: "1",
                  "min-height": "0",
                  display: "flex",
                  "flex-direction": "column",
                  gap: "12px",
                }}
              >
                <span
                  style={{
                    "flex-shrink": 0,
                    "font-size": "14px",
                    "line-height": "22px",
                    "font-weight": 700,
                    color: text,
                  }}
                >
                  {t("memory.dialog.tab.overview")}
                </span>
                <div
                  style={{
                    "flex-shrink": 0,
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "12px",
                    padding: "16px",
                    "border-radius": "12px",
                    background: subtle,
                  }}
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": "0" }}>
                    <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 500, color: text }}>
                      {t("memory.dialog.overview.card.title")}
                    </span>
                    <span style={{ "font-size": "12px", "line-height": "20px", color: muted }}>
                      {t("memory.dialog.overview.card.description")}
                    </span>
                  </div>
                  {/* 开关与设置-记忆管理同一套:读取真实配置,乐观翻转,pending/配置未就绪时禁用 */}
                  <div
                    data-action="memory-dialog-overview-toggle"
                    class="memory-overview-switch"
                    style={{ display: "flex", "align-items": "center", "gap": "8px", "flex-shrink": 0 }}
                  >
                    <Show when={memoryToggle.pending()}>
                      <div
                        style={{
                          width: "16px",
                          height: "16px",
                          border: "2px solid rgba(0, 0, 0, 0.1)",
                          "border-top-color": "#0a59f7",
                          "border-radius": "50%",
                          animation: "memory-toggle-spin 0.8s linear infinite",
                          "flex-shrink": 0,
                        }}
                      />
                    </Show>
                    <Switch
                      checked={memoryToggle.optimistic() ?? memoryEnabled()}
                      disabled={memoryToggle.pending() || !globalSync.configReady}
                      onChange={memoryToggle.toggle}
                      aria-label={t("memory.dialog.overview.card.title")}
                    />
                  </div>
                </div>
                <MemoryGraph
                  rows={graph.rows}
                  loading={graph.loading || !graph.loaded}
                  error={graph.error}
                  rootLabel={graphRootLabel()}
                  onOpenMemory={openEdit}
                  onRetry={() => void loadGraph()}
                />
              </div>
            </Show>

            <Show when={activeTab() === "categories"}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "clamp(12px, 2vw, 24px)", flex: "1", "min-height": "0" }}>
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "12px",
                    padding: "16px",
                    "border-radius": "12px",
                    background: subtle,
                    "flex-shrink": 0,
                  }}
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": "0" }}>
                    <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 500, color: text }}>
                      {t("memory.dialog.card.title")}
                    </span>
                    <span style={{ "font-size": "12px", "line-height": "20px", color: muted }}>
                      {t("memory.dialog.card.description")}
                    </span>
                  </div>
                  <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-shrink": 0 }}>
                    <Button
                      data-action="memory-dialog-create"
                      size="large"
                      variant="primary"
                      style={createButtonStyle}
                      onClick={openCreate}
                    >
                      {t("memory.dialog.action.create")}
                    </Button>
                  </div>
                </div>

                <div data-memory-table style={{ flex: "1", "min-height": "0", overflow: "auto", "border-radius": "12px" }}>
              {/* 加载中(首次打开、切换项目或刷新):只显示加载圈,不显示表头与空态 */}
              <Show when={store.store.loading}>
                <div
                  data-memory-loading
                  role="status"
                  aria-label={t("common.loading")}
                  class="flex h-full min-h-[160px] flex-col items-center justify-center py-12"
                >
                  <span style={loadingRing} />
                </div>
              </Show>
              {/* 空态:没有记忆,或搜索没有命中 */}
              <Show when={!store.store.loading && currentRows().length === 0}>
                <div
                  data-memory-empty
                  class="flex h-full min-h-[160px] flex-col items-center justify-center gap-3 py-12 text-center"
                >
                  <Icon
                    name={ui.query.trim() ? "magnifying-glass" : "brain"}
                    size="large"
                    style={{ width: "40px", height: "40px", color: disabled }}
                  />
                  <span class="text-14-regular text-text-weak">
                    {t(ui.query.trim() ? "memory.dialog.emptySearch" : "memory.dialog.empty")}
                  </span>
                </div>
              </Show>
              <Show when={!store.store.loading && currentRows().length > 0}>
              <table style={{ width: "100%", "min-width": "840px", "border-collapse": "collapse", "table-layout": "fixed" }}>
                <colgroup>
                  <For each={COLUMNS}>{(column) => <col style={{ width: column.width }} />}</For>
                </colgroup>
                <thead>
                  <tr>
                    <For each={COLUMNS}>
                      {(column, index) => (
                        <th
                          scope="col"
                          style={{
                            position: "relative",
                            // 设计稿:表头高度 40px,文字统一加粗(Medium 500)
                            height: "40px",
                            padding: "9px 16px 9px 9px",
                            background: subtle,
                            "text-align": "left",
                            "font-family": formFont,
                            "font-size": "14px",
                            "line-height": "22px",
                            "font-weight": 500,
                            color: text,
                            ...(index() === 0 ? { "padding-left": "16px" } : {}),
                          }}
                        >
                          <Show when={index() > 0}>
                            <span
                              aria-hidden="true"
                              style={{
                                position: "absolute",
                                left: "0",
                                top: "50%",
                                transform: "translateY(-50%)",
                                width: "1px",
                                height: "12px",
                                "border-radius": "999px",
                                background: "#c9c9c9",
                              }}
                            />
                          </Show>
                          <span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
                            {t(COLUMN_KEYS[column.key])}
                          </span>
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={currentRows()}>
                    {(row) => (
                      <tr data-memory-row style={{ height: "48px", cursor: "pointer" }} onClick={() => openEdit(row)}>
                        <td style={cell("9px 16px")} title={displayTitle(row)}>
                          {displayTitle(row)}
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <Show
                            when={row.source_session_id}
                            fallback={<span style={{ color: disabled }}>{t("memory.dialog.noSession")}</span>}
                          >
                            <span
                              title={row.source_session_title || row.source_session_id}
                              style={{
                                display: "block",
                                "max-width": "100%",
                                overflow: "hidden",
                                "text-overflow": "ellipsis",
                                "white-space": "nowrap",
                                color: text,
                                "font-size": "14px",
                                "line-height": "22px",
                              }}
                            >
                              {row.source_session_title || row.source_session_id}
                            </span>
                          </Show>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={SCOPE_TAG_STYLES[row.scope] ?? SCOPE_TAG_STYLES.project}>
                            {scopeDisplayLabel(row.scope, t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={TYPE_TAG_STYLES[row.type] ?? TYPE_TAG_STYLES.project}>
                            {typeDisplayLabel(row.type, t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={ORIGIN_TAG_STYLES[(row.origin ?? "ai") === "user" ? "user" : "ai"]}>
                            {originDisplayLabel(row.origin ?? "ai", t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")} title={formatTime(row.time_updated)}>
                          {formatTime(row.time_updated)}
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <button
                            type="button"
                            data-action="memory-dialog-remove"
                            disabled={store.store.busy || store.store.loading}
                            aria-label={t("memory.dialog.remove")}
                            style={{
                              display: "inline-flex",
                              "align-items": "center",
                              "justify-content": "center",
                              width: "16px",
                              height: "16px",
                              padding: "0",
                              border: "none",
                              background: "transparent",
                              cursor: store.store.busy || store.store.loading ? "not-allowed" : "pointer",
                            }}
                            onClick={(e) => {
                              e.stopPropagation()
                              askRemove(row)
                            }}
                          >
                            <img
                              src={trashIcon}
                              width={16}
                              height={16}
                              alt=""
                              style={{ display: "block", width: "16px", height: "16px" }}
                            />
                          </button>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              </Show>
            </div>
                {/* 分页:记忆超过一页时出现,每页 10 条、按时间倒序;每次只向服务端取当前页 */}
                <Show when={!store.store.loading && store.pages() > 1}>
                  <div
                    data-memory-pager
                    style={{
                      display: "flex",
                      "align-items": "center",
                      "justify-content": "space-between",
                      gap: "12px",
                      "flex-shrink": 0,
                      "font-size": "12px",
                      "line-height": "20px",
                      color: muted,
                    }}
                  >
                    <span>{t("memory.dialog.page.total", { total: store.store.total })}</span>
                    <div style={{ display: "flex", "align-items": "center", gap: "4px" }}>
                      <IconButton
                        data-action="memory-dialog-page-prev"
                        icon="chevron-left"
                        variant="ghost"
                        disabled={page() === 0}
                        aria-label={t("memory.dialog.page.prev")}
                        onClick={() => store.goPage(page() - 1)}
                      />
                      <span data-memory-page-info style={{ "min-width": "88px", "text-align": "center", color: text }}>
                        {t("memory.dialog.page.info", { page: page() + 1, total: store.pages() })}
                      </span>
                      <IconButton
                        data-action="memory-dialog-page-next"
                        icon="chevron-right"
                        variant="ghost"
                        disabled={page() >= store.pages() - 1}
                        aria-label={t("memory.dialog.page.next")}
                        onClick={() => store.goPage(page() + 1)}
                      />
                    </div>
                  </div>
                </Show>
              </div>
            </Show>
          </section>
        </div>
        {/* 消息提示容器:删除成功等提示浮在弹窗顶部居中(设计稿距弹窗顶部 120px) */}
        <MemoryMessageHost closeLabel={t("memory.dialog.close")} />
      </div>

      <Show when={ui.editor}>
        <Modal width={480} radius={12} shadow="0 4px 16px 0 rgba(0, 0, 0, 0.08)" padding="16px" onClose={closeEditor}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            {/* 标题行: 标签 + 输入框 + 关闭按钮 */}
            <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between" }}>
              <span style={{ "font-family": formFont, "font-size": "14px", "line-height": "22px", "font-weight": 700, color: text, "flex-shrink": 0 }}>
                {t("memory.dialog.editor.title")}
              </span>
              <IconButton
                data-action="memory-editor-close"
                icon="close-small"
                variant="ghost"
                size="small"
                style={{ color: "rgba(0, 0, 0, 0.6)", "flex-shrink": 0 }}
                aria-label={t("memory.dialog.close")}
                onClick={closeEditor}
              />
            </div>
            <TextField
              data-action="memory-editor-title"
              variant="ghost"
              value={form()?.title}
              // 标题限 100 字:浏览器原生截断 + onChange 兜底(输入法组字/粘贴可绕过 maxLength)
              maxLength={inputLimit(form()?.title, TITLE_MAX)}
              onChange={(value) => setForm("title", clampLength(value, inputLimit(form()?.title, TITLE_MAX)))}
              placeholder={t("memory.dialog.editor.titlePlaceholder")}
              style={{
                width: "100%",
                "min-width": "0",
                "justify-content": "space-between",
                height: "32px",
                "border-radius": "8px",
                "font-family": formFont,
                "font-size": "14px",
                "line-height": "22px",
                "font-weight": 400,
                border: "1px solid #c9c9c9",
                background: "#ffffff",
                color: "#191919",
                padding: "0 12px",
                "box-sizing": "border-box",
              }}
            />
            {/* 内容区: 标签 + 大文本输入框 */}
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.content")}</div>
              <TextField
                data-action="memory-editor-content"
                multiline
                value={form()?.content}
                // 内容限 200 字:浏览器原生截断 + onChange 兜底(输入法组字/粘贴可绕过 maxLength)
                maxLength={inputLimit(form()?.content, CONTENT_MAX)}
                onChange={(value) => setForm("content", clampLength(value, inputLimit(form()?.content, CONTENT_MAX)))}
                placeholder={t("memory.dialog.editor.contentPlaceholder")}
                style={{
                  width: "100%",
                  height: "160px",
                  "min-height": "160px",
                  resize: "vertical",
                  "font-family": formFont,
                  "font-size": "14px",
                  "line-height": "22px",
                  "font-weight": 400,
                  color: text,
                  background: "#ffffff",
                  border: "1px solid #c9c9c9",
                  "border-radius": "8px",
                  padding: "8px 12px",
                  "box-sizing": "border-box",
                }}
              />
            </div>
            {/* 下拉字段: 记忆类型、作用范围、关联对话 */}
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.type")}</div>
              <MemorySelect
                action="memory-editor-type"
                options={typeOptions()}
                value={form()?.type ?? ""}
                onChange={(option) => setForm("type", option.id as MemoryType)}
                style={formSelectStyle}
              />
            </div>
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.scope")}</div>
              <MemorySelect
                action="memory-editor-scope"
                options={scopeOptions()}
                value={form()?.scope ?? ""}
                onChange={(option) => setForm("scope", option.id as MemoryScope)}
                style={formSelectSubtleStyle}
              />
            </div>
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.session")}</div>
              <MemoryCascader
                action="memory-editor-session"
                groups={sessionGroups()}
                value={form()?.sessionId ?? ""}
                onChange={(option) => setForm("sessionId", option.id)}
                style={formSelectSubtleStyle}
                clearable
                clearLabel={t("settings.defaultModel.clear")}
                emptyLabel={t("memory.dialog.noSessions")}
              />
            </div>
            {/* 底部按钮: 删除(红底) / 取消(灰底) / 保存(蓝底), pill 形 */}
            <div style={dialogActions}>
              <Show when={ui.editor?.row}>
                <Button
                  data-action="memory-editor-delete"
                  size="large"
                  variant="secondary"
                  style={{
                    ...formButtonStyle,
                    background: "rgba(224, 33, 40, 0.1)",
                    color: "#e02128",
                  }}
                  onClick={() => askRemove(ui.editor!.row!)}
                >
                  {t("memory.dialog.delete")}
                </Button>
              </Show>
              <Button
                data-action="memory-editor-cancel"
                size="large"
                variant="secondary"
                style={{
                  ...formButtonStyle,
                  background: "rgba(0, 0, 0, 0.05)",
                  color: text,
                }}
                onClick={closeEditor}
              >
                {t("memory.dialog.cancel")}
              </Button>
              <Button
                data-action="memory-editor-save"
                size="large"
                variant="primary"
                style={{
                  ...formButtonStyle,
                  background: primary,
                  color: "#ffffff",
                }}
                disabled={store.store.busy}
                onClick={() => void submit()}
              >
                {t("memory.dialog.save")}
              </Button>
            </div>
          </div>
        </Modal>
      </Show>

      <Show when={ui.confirm}>
        {(row) => (
          <Modal
            width={374}
            radius={8}
            shadow="0 16px 48px 0 rgba(0, 0, 0, 0.16)"
            padding="20px 24px 24px 24px"
            overlayBackground="transparent"
            onClose={() => setUi("confirm", undefined)}
          >
            <div style={{ display: "flex", gap: "8px" }}>
              {/* 左侧警告图标 */}
              <div style={{ "flex-shrink": 0 }}>
                <img
                  src={confirmWarningIcon}
                  width={20}
                  height={20}
                  alt=""
                  style={{ display: "block", width: "20px", height: "20px" }}
                />
              </div>
              {/* 右侧内容区 */}
              <div style={{ flex: 1, "min-width": 0, display: "flex", "flex-direction": "column", gap: "16px" }}>
                {/* 标题行: 标题 + 关闭按钮 */}
                <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
                  <span style={{ "font-family": formFont, "font-size": "16px", "line-height": "24px", "font-weight": 400, color: text, flex: 1 }}>
                    {t("memory.dialog.confirmRemove.title")}
                  </span>
                  <button
                    type="button"
                    aria-label={t("memory.dialog.close")}
                    onClick={() => setUi("confirm", undefined)}
                    style={{
                      display: "inline-flex",
                      "align-items": "center",
                      "justify-content": "center",
                      width: "14px",
                      height: "14px",
                      padding: "0",
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                      "flex-shrink": 0,
                    }}
                  >
                    <img
                      src={confirmCloseIcon}
                      width={14}
                      height={14}
                      alt=""
                      style={{ display: "block", width: "14px", height: "14px" }}
                    />
                  </button>
                </div>
                {/* 描述文字 */}
                <div style={{ "font-family": formFont, "font-size": "14px", "line-height": "22px", color: text }}>
                  {t("memory.dialog.confirmRemove.description")}
                </div>
                {/* 底部按钮: 右对齐 */}
                <div
                  style={{
                    display: "flex",
                    "justify-content": "flex-end",
                    "align-items": "flex-end",
                    gap: "8px",
                    "padding-top": "8px",
                    height: "40px",
                    "box-sizing": "border-box",
                  }}
                >
                  <Button
                    data-action="memory-confirm-cancel"
                    size="large"
                    variant="secondary"
                    style={{
                      ...formButtonStyle,
                      width: "88px",
                      background: "rgba(0, 0, 0, 0.05)",
                      color: text,
                    }}
                    onClick={() => setUi("confirm", undefined)}
                  >
                    {t("memory.dialog.cancel")}
                  </Button>
                  <Button
                    data-action="memory-confirm-delete"
                    size="large"
                    variant="primary"
                    style={{
                      ...formButtonStyle,
                      width: "88px",
                      background: "#e02128",
                      color: "#ffffff",
                    }}
                    onClick={() => void remove(row())}
                  >
                    {t("memory.dialog.delete")}
                  </Button>
                </div>
              </div>
            </div>
          </Modal>
        )}
      </Show>

      <Show when={ui.jump}>
        {(session) => (
          <Modal
            width={436}
            radius={12}
            shadow="0 16px 48px 0 rgba(0, 0, 0, 0.16)"
            padding="24px 32px"
            onClose={closeJump}
          >
            <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
              <div data-memory-jump-title style={{ ...dialogTitle, display: "flex", "align-items": "center", gap: "8px" }}>
                <Icon name="square-arrow-top-right" size="small" class="flex-shrink-0" style={{ color: primary }} />
                {t("memory.dialog.jumpConfirm.title")}
              </div>
              <div style={{ "font-size": "14px", "line-height": "22px", color: text }}>
                {t("memory.dialog.jumpConfirm.description", {
                  project: getFilename(session().directory),
                  session: session().title || session().id,
                })}
              </div>
              <div
                style={{ "font-size": "12px", "line-height": "20px", color: muted, "word-break": "break-all" }}
                title={session().directory}
              >
                {displayPath(session().directory)}
              </div>
              <div style={{ ...dialogActions, "margin-top": "16px" }}>
                <Button
                  data-action="memory-jump-cancel"
                  size="large"
                  variant="secondary"
                  class={dialogButtonClass}
                  disabled={ui.jumping}
                  onClick={closeJump}
                >
                  {t("memory.dialog.cancel")}
                </Button>
                <Button
                  data-action="memory-jump-confirm"
                  size="large"
                  variant="primary"
                  class={dialogPrimaryButtonClass}
                  disabled={ui.jumping}
                  onClick={() => void confirmJump()}
                >
                  <Show
                    when={ui.jumping}
                    fallback={<span>{t("memory.dialog.jumpConfirm.confirm")}</span>}
                  >
                    <span style={{ display: "inline-flex", "align-items": "center", gap: "6px" }}>
                      <Spinner style={{ width: "14px", height: "14px" }} />
                      {t("memory.dialog.jumpConfirm.confirm")}
                    </span>
                  </Show>
                </Button>
              </div>
            </div>
          </Modal>
        )}
      </Show>

      <Show when={ui.notice}>
        <Modal
          width={436}
          radius={20}
          shadow="0 16px 48px 0 rgba(0, 0, 0, 0.16)"
          padding="24px 32px"
          onClose={() => setUi("notice", undefined)}
        >
          <div data-memory-notice-title style={{ ...dialogTitle, "margin-bottom": "8px" }}>
            {t("memory.dialog.sessionDeletedTitle")}
          </div>
          <div style={{ "font-size": "14px", "line-height": "22px", color: text, "margin-bottom": "16px" }}>
            {ui.notice}
          </div>
          <div style={dialogActions}>
            <Button
              data-action="memory-notice-ok"
              size="large"
              variant="primary"
              class={dialogPrimaryButtonClass}
              onClick={() => setUi("notice", undefined)}
            >
              {t("memory.dialog.ok")}
            </Button>
          </div>
        </Modal>
      </Show>
    </Dialog>
  )
}
