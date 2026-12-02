# GTS 设计系统 · 设计手册

GTS 设计语言 v2.3.0，面向 GTS PC 端软件界面：Console、作业、数据页面与 Portal 门户。默认浅色界面。规范回答“设计上应该长什么样”；代码写法由工程侧组件库（Element Plus）负责，原型阶段用本包的 `gts.css`。

标注 *（推断）* 的内容是源规范没写明、由模型按规范上下文补充的，可被设计师修订。

## 气质

清晰、高效、可信、克制、自然、统一。具体到页面：

- 页面目的和主要操作在快速浏览时可识别；主要信息、辅助信息、状态和操作有不同层级。
- 按业务关系分组，突出主内容；同层模块对齐、间距和操作位置一致。
- 精简装饰时保留必要的标签、状态、校验、单位和上下文。
- 默认画面是“浅灰页面底 + 白色内容区块 + 少量蓝色交互”。

## 颜色角色

| 角色 | Token | 说明 |
| --- | --- | --- |
| 页面底色 | `color-bg-1` #F3F3F3 | 整页背景 |
| 内容区块、卡片、侧边导航 | `color-bg-2` #FFFFFF | 白色容器 |
| 弹窗、下拉面板 | `color-bg-4` | 配 `shadow-3`（下拉）或 `shadow-6`（对话框） |
| 遮罩 | `color-bg-mask` | 模态对话框背后 |
| 主要交互 | `color-brand` / `-hover` / `-active` / `-disabled` | 主按钮、选中、焦点、链接 |
| 选中底色 | `color-select` + 文字 `color-text-on` | 选中行、选中导航项、浅底标签 |
| 悬停底色 | `color-hover` | 行、菜单项、导航项悬停 |
| 文字 | `color-text-primary` / `-secondary` / `-placeholder` / `-disabled` | 主要 / 次要 / 占位 / 禁用 |
| 边框 | `color-border`（控件）、`color-border-separator`（内容分隔）、`color-border-separator-subtle`（表格行线） | |
| 功能色 | `color-error` 错误、`color-alert` 告警、`color-warning` 提醒、`color-success` 成功、`color-info` 信息、`color-none` 失效 | 浅底用 `-subtle` / `-subtler` |
| 业务告警等级 | `color-alert-urgent` 紧急、`color-alert-primary` 重要、`color-alert-secondary` 次要、`color-alert-success` 安全、`color-alert-running` 运行中、`color-alert-none` 未启动 | 告警列表、拓扑状态 |
| 图表 | `color-chart-1` … `color-chart-11` | 只用于图表系列 |

规则：

- 公司辅助色、功能色、图表色不能取代 `color-brand` 做交互高亮。
- 功能色只表达语义；状态同时用文字或图标表达，不只靠颜色。
- 填充、文字、图标、边框、背景分别选色，不按“色值相近”互换 Token。
- 阴影表达层级（`shadow-1` 卡片 → `shadow-6` 对话框），边框表达边界或状态，两者不重复强化。

## 字号层级

| 用途 | 字号 / 行高 Token | 值 |
| --- | --- | --- |
| 辅助文字、表格注释 | `font-size-small` / `font-line-height-small` | 12 / 20 |
| 正文、三级标题、表格 | `font-size-normal` / `font-line-height-normal` | 14 / 22 |
| 二级标题（区块标题、弹窗标题） | `font-size-normal1` / `font-line-height-normal1` | 16 / 24 |
| 一级标题（页面标题） | `font-size-medium` / `font-line-height-medium` | 20 / 28 |
| 指标数字 *（推断）* | `font-size-big` / `font-line-height-big` | 24 / 32 |

字重只有三档：`font-weight-normal` 400 正文；`font-weight-bold` 600 标题；`font-weight-light` 预留。字体：中文 `font-family-zh`，英文 `font-family-en`，数字 `font-family-numeric`。

## 间距与布局

- 4px 基数，只用 `space-size-*`。常用：按钮之间 16，图标与文字 4，卡片和弹窗内边距 20，表单标签与控件 8，表单字段组之间 20，表格工具栏与表格、表格与分页之间 16。
- 参考画布 1440px。Console、作业、数据页面用 24 列流式栅格（槽宽 16、左右边距 20），内容随宽度增长；Portal 用 12 列固定栅格，内容最大 1280px 居中。
- 固定侧栏在栅格之外：展开 240px（可 200～320），收起 48px。
- 顶部导航高 48px *（推断，源规范未给数值）*，白底 + `shadow-1`。
- 不要把 1440 当作最小宽度；表格可局部横向滚动，不要让整页横向滚动。

## 圆角与阴影

- `radius-size-normal` 4px：按钮、输入框、标签、分页、页签。
- `radius-size-medium` 8px：卡片、弹窗、下拉面板、菜单。
- `radius-size-small` 2px：多选框；`radius-size-full`：开关、单选、徽标、进度条。
- `shadow-1` 卡片，`shadow-2-left` 左侧导航，`shadow-3` 下拉/消息/通知，`shadow-5` 卡片悬停与气泡，`shadow-6` 对话框与穿梭框。

## 内容状态

`初始 → 加载 → 有数据 / 空结果 / 失败`，重试回到加载。

| 情况 | 文案 | 操作 |
| --- | --- | --- |
| 首次使用 / 未配置 | 尚未添加数据或配置 | 有权限时给“新建”或“去配置” |
| 成功但零条 | 暂无数据 | 按业务提供刷新 |
| 搜索 / 筛选无结果 | 未找到符合条件的结果 | 保留条件，给“清除筛选” |
| 无权限 | 暂无查看权限 | 仅在流程存在时给申请入口 |
| 请求失败 | 加载失败，请重试 | 保留输入和筛选，给“重试”（错误语义） |

空态放在所属区域内，表格空态保留表头和工具栏；说明文字用 `color-text-secondary`。

## 文案

- 中文界面，动词开头的按钮（“新建规则”“导出”），一个按钮组最多一个主要按钮。
- 数值带单位，日期时间统一格式（如 `2026-11-18 14:32:05`），数字和日期按区域格式化。
- 不要把无权限、失败、无结果统一写成“暂无数据”。

## Do

- 先确定组件部位、用途和状态，再取对应 Token。
- 禁用状态实际阻止交互；加载期间禁止重复提交。
- 高危操作（删除、重启）用二次确认对话框，确认按钮用 `gts-error`。
- 图标按钮有文字说明（`title` 或 `aria-label`）。

## Don't

- 不要使用 Token 以外的颜色，或把组件库默认值、旧项目配色当兜底。
- 不要把所有禁用状态统一处理为透明度。
- 不要把代码区深色配色扩展到整个界面。
- 不要让所有模块同等视觉权重，或用随机卡片拼贴代替信息组织。
- 不要无功能原因地使用高饱和大色块、强渐变、玻璃拟态、发光、营销页式构图。

## 文件地图

- `tokens/tokens.css`：全部 CSS 变量；`tokens/tokens.md`：按用途查 Token。
- `components/gts.css`：组件与页面骨架样式；`components/index.md`：51 个组件目录。
- `patterns/`：页面骨架模板。
- `scripts/check.mjs`：生成后自检。
- 给人看的预览网站、原始数据和出处在包外的 `GTS-预览站/`，Agent 不需要读。
