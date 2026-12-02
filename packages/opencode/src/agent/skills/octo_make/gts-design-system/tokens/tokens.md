# GTS Token 速查

生成页面时用 `var(--名字)` 引用。先按「用途」找，找不到再看色板。
「用途」后带 *（推断）* 的，是源规范没写、由模型按名称和规范上下文补写的。

## 基础色板

基础色板不直接用于界面控件，界面优先用下方语义 Token；仅图表、分类标记、插画等没有语义 Token 时取用。*（推断）*

| 色系 | 色阶（05 → 最深） |
| --- | --- |
| 玫红 rose | `rose-05` #FEE5F2 `rose-10` #FCC3E0 `rose-20` #F99AC7 `rose-30` #F470AB `rose-40` #ED448A `rose-50` #E61866 `rose-60` #C40054 `rose-70` #811439 `rose-80` #540D24 `rose-90` #330614 |
| 红 red | `red-05` #FEE7E8 `red-10` #FABDC1 `red-20` #F59297 `red-30` #EE696F `red-40` #E7434A `red-50` #E02128 `red-60` #C7000B `red-70` #850F12 `red-80` #59080A `red-90` #350305 |
| 橙 orange | `orange-05` #FEF5E8 `orange-10` #FDE2BD `orange-20` #FCCE92 `orange-30` #F9B766 `orange-40` #F69E39 `orange-50` #F4840C `orange-60` #C76207 `orange-70` #954304 `orange-80` #642802 `orange-90` #3D1601 |
| 黄 yellow | `yellow-05` #FEFCE0 `yellow-10` #FEF8B8 `yellow-20` #FEF08A `yellow-30` #FDE55C `yellow-40` #FCD72E `yellow-50` #FCC800 `yellow-60` #D19F00 `yellow-70` #9E7400 `yellow-80` #614500 `yellow-90` #2E1F00 |
| 绿 green | `green-05` #F2FBE9 `green-10` #DFF4CC `green-20` #C6E9A8 `green-30` #A8DB81 `green-40` #87C859 `green-50` #62B42E `green-60` #488E20 `green-70` #316614 `green-80` #1B3E0A `green-90` #0C2004 |
| 薄荷 mint | `mint-05` #E7FBF2 `mint-10` #BCF2DB `mint-20` #8FE5C2 `mint-30` #63D5A8 `mint-40` #36C18D `mint-50` #09AA71 `mint-60` #058358 `mint-70` #036142 `mint-80` #02422E `mint-90` #00291D |
| 青 cyan | `cyan-05` #E8FCFD `cyan-10` #C9F6F9 `cyan-20` #A4ECF1 `cyan-30` #7DDFE7 `cyan-40` #55CCD9 `cyan-50` #2CB8C9 `cyan-60` #1C94A4 `cyan-70` #127180 `cyan-80` #094C57 `cyan-90` #04282F |
| 蓝 blue | `blue-05` #EEF3FE `blue-10` #D0D8FD `blue-20` #B0BFFD `blue-30` #8CA3FA `blue-40` #668CF7 `blue-50` #2070F3 `blue-60` #1F55B5 `blue-70` #1B3F86 `blue-80` #112857 `blue-90` #081635 |
| 靛 indigo | `indigo-05` #EEEEFE `indigo-10` #D5D3FD `indigo-20` #BFB9FA `indigo-30` #A89FF9 `indigo-40` #8E81F4 `indigo-50` #715AFB `indigo-60` #5531EB `indigo-70` #3F21B5 `indigo-80` #281675 `indigo-90` #160B48 |
| 紫 purple | `purple-05` #F7EDFE `purple-10` #E8CFFE `purple-20` #D9B1FD `purple-30` #CB8EFB `purple-40` #BF68FA `purple-50` #B62BF7 `purple-60` #8A21BC `purple-70` #651B8B `purple-80` #41125A `purple-90` #260937 |
| 粉 pink | `pink-05` #FDE6FC `pink-10` #F9C5F6 `pink-20` #F39DEC `pink-30` #EB74DF `pink-40` #E049CE `pink-50` #D41DBC `pink-60` #9F1C8D `pink-70` #751868 `pink-80` #4C0F43 `pink-90` #2E0728 |
| 品牌 brand | `brand-05` #E6F2FD `brand-10` #B8D9F9 `brand-20` #8ABEF3 `brand-30` #5CA2E9 `brand-40` #2E86DE `brand-50` #0067D1 `brand-60` #004EA8 `brand-70` #003D83 `brand-80` #002E6A `brand-90` #00214B |
| 灰 gray | `gray-0` #FFFFFF `gray-05` #F3F3F3 `gray-10` #DFDFDF `gray-20` #C9C9C9 `gray-30` #AEAEAE `gray-40` #939393 `gray-50` #777777 `gray-60` #595959 `gray-70` #393939 `gray-80` #2A2A2A `gray-90` #191919 `gray-100` #000000 |

## color · 高亮色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-brand` | #0067D1 | 高亮色 |
| `color-brand-hover` | #2E86DE | 悬停态主题色/高亮色 |
| `color-brand-focus` | #0067D1 | 选中态主题色/高亮色 |
| `color-brand-active` | #004EA8 | 按下态主题色/高亮色 |
| `color-brand-disabled` | #8ABEF3 | 禁用态主题色/高亮色 |

## color · 文本与链接

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-text-primary` | #191919 | 主要文本颜色 |
| `color-text-secondary` | #777777 | 次要文本颜色 |
| `color-text-placeholder` | #AEAEAE | 占位符文本颜色 |
| `color-text-disabled` | #C9C9C9 | 禁用文本颜色 |
| `color-text-inverse` | #FFFFFF | 文本反色 |
| `color-text-inverse-disabled` | #FFFFFF | 文本反色禁用 |
| `color-text-on` | #0067D1 | 用于选中态文本颜色 |
| `color-link` | #0067D1 | 超链接文本颜色 |
| `color-link-hover` | #2E86DE | 悬停态超链接文本颜色 |
| `color-link-active` | #004EA8 | 按下态超链接颜色 |
| `color-link-visited` | #715AFB | 已访问超链接颜色 |
| `color-link-disabled` | #8ABEF3 | 禁用态文字链接颜色 |

## color · 图标色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-icon-primary` | #191919 | 主要图标颜色 |
| `color-icon-secondary` | #777777 | 次要图标颜色 |
| `color-icon-tertiary` | #939393 | 第三层级图标颜色 |
| `color-icon-placeholder` | #AEAEAE | 占位符图标颜色 |
| `color-icon-disabled` | #C9C9C9 | 禁用态图标颜色 |
| `color-icon-inverse` | #FFFFFF | 图标反色 |
| `color-icon-hover` | #2E86DE | 悬停态图标颜色 |
| `color-icon-focus` | #0067D1 | 选中态图标颜色 |
| `color-icon-active` | #004EA8 | 按下态图标颜色 |

## color · 边框色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-border` | #C9C9C9 | 边框颜色 |
| `color-border-hover` | #191919 | 悬停态边框颜色 |
| `color-border-focus` | #0067D1 | 选中态边框颜色 |
| `color-border-active` | #B8D9F9 | 边框颜色（输入框） |
| `color-border-disabled` | #C9C9C9 | 禁用态边框颜色 |
| `color-border-separator` | #DFDFDF | 内容分隔线，用于内容之间的分隔 |
| `color-border-separator-subtle` | #F3F3F3 | 用于表格/折叠面板分割线 |

## color · 背景色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-bg-1` | #F3F3F3 | 页面背景色 |
| `color-bg-2` | #FFFFFF | 用于容器/卡片/侧边导航/侧滑面板（无覆盖）背景色 |
| `color-bg-3` | #FFFFFF | 用于侧滑面板（覆盖）背景色 |
| `color-bg-4` | #FFFFFF | 用于弹窗/下拉面板背景色 |
| `color-bg-5` | #FFFFFF | 用于白色卡片 |
| `color-bg-6` | rgba(201, 201, 201, 0.2) | 用于带背景色的卡片 |
| `color-bg-mask` | rgba(25, 25, 25, 0.3) | 弹出模态对话框时的背景遮罩色 |

## color · 填充与表格

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-hover` | rgba(25, 25, 25, 0.05) | 通用悬停填充 |
| `color-select` | #E6F2FD | 通用选中填充 |
| `color-table-header` | rgba(25, 25, 25, 0.05) | 表头背景 |
| `color-table-zebra` | rgba(147, 147, 147, 0.05) | 表格交替行底纹 |
| `color-fill` | rgba(25, 25, 25, 0.05) | 未开始步骤、未选单选块、上传默认填充 |
| `color-fill-subtle` | #FFFFFF | 输入框等控件表面 |
| `color-fill-disabled` | #DFDFDF | 无描边禁用控件及中性标签填充 |
| `color-fill-disabled-subtle` | rgba(25, 25, 25, 0.05) | 有描边按钮、输入框、搜索框、选择器禁用填充 |

## color · 功能色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-error` | #E02128 | 错误色 |
| `color-error-hover` | #E7434A | 悬停态错误色 |
| `color-error-active` | #C7000B | 按下态错误色 |
| `color-error-disabled` | #FABDC1 | 禁用态错误色 |
| `color-error-subtle` | #F59297 | 浅版错误色 |
| `color-error-subtler` | #FEE7E8 | 更浅版错误色 |
| `color-alert` | #F4840C | 告警色 |
| `color-alert-hover` | #F69E39 | 悬停态告警色 |
| `color-alert-active` | #C76207 | 按下态告警色 |
| `color-alert-disabled` | #FDE2BD | 禁用态告警色 |
| `color-alert-subtle` | #FCCE92 | 浅版告警色 |
| `color-alert-subtler` | #FEF5E8 | 更浅版告警色 |
| `color-warning` | #FCC800 | 提醒色 |
| `color-warning-hover` | #FCD72E | 悬停态提醒色 |
| `color-warning-active` | #D19F00 | 按下态提醒色 |
| `color-warning-disabled` | #FEF8B8 | 禁用态提醒色 |
| `color-warning-subtle` | #FEF08A | 浅版提醒色 |
| `color-warning-subtler` | #FEFCE0 | 更浅版提醒色 |
| `color-warning-strong` | #D19F00 | 重版提醒色；强调色面，不表示禁用 |
| `color-success` | #09AA71 | 成功色 |
| `color-success-hover` | #36C18D | 悬停态成功色 |
| `color-success-active` | #058358 | 按下态成功色 |
| `color-success-disabled` | #BCF2DB | 禁用态成功色 |
| `color-success-subtle` | #8FE5C2 | 浅版成功色 |
| `color-success-subtler` | #E7FBF2 | 更浅版成功色 |
| `color-info-primary` | #2070F3 | 首要信息色 |
| `color-info-primary-hover` | #668CF7 | 首要信息色悬停态 |
| `color-info-primary-active` | #1F55B5 | 首要信息色按下态 |
| `color-info-primary-disabled` | #D0D8FD | 首要信息色禁用态 |
| `color-info-primary-subtle` | #8CA3FA | 浅版首要信息色 |
| `color-info-primary-subtler` | #EEF3FE | 更浅版首要信息色 |
| `color-info-secondary` | #8CA3FA | 次要信息色 |
| `color-info-secondary-hover` | #B0BFFD | 悬停态次要信息色 |
| `color-info-secondary-active` | #668CF7 | 按下态次要信息色 |
| `color-info-secondary-disabled` | #D0D8FD | 禁用态次要信息色 |
| `color-info-secondary-subtle` | #EEF3FE | 浅版次要信息色 |
| `color-info` | #2070F3 | 信息基础色 |
| `color-info-subtle` | #8CA3FA | 信息浅版色面 |
| `color-none` | #AEAEAE | 失效色 |
| `color-none-hover` | #C9C9C9 | 悬停态失效色 |
| `color-none-active` | #939393 | 按下态失效色 |
| `color-none-disabled` | #DFDFDF | 禁用态失效色 |
| `color-none-subtle` | #F3F3F3 | 浅版失效色 |

## color · 业务告警状态色

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-alert-urgent` | #F43146 | 紧急告警色 |
| `color-alert-primary` | #EC6F1A | 重要告警色 |
| `color-alert-secondary` | #EEBA18 | 次要告警色 |
| `color-alert-success` | #2DA769 | 成功/安全 |
| `color-alert-running` | #5990FD | 提示/运行中 |
| `color-alert-none` | #939393 | 未启动 |

## color · 公司辅助色

| Token | 值 | 用途 |
| --- | --- | --- |
| `company-black` | #000000 | 灰色系／BLACK |
| `company-dark-gray` | #393939 | 灰色系／DARK GRAY |
| `company-gray` | #777777 | 灰色系／GRAY |
| `company-light-gray` | #C9C9C9 | 灰色系／LIGHT GRAY |
| `company-white` | #FFFFFF | 灰色系／WHITE |
| `company-rose` | #E61866 | 彩色系／ROSE |
| `company-orange` | #F36900 | 彩色系／ORANGE |
| `company-yellow` | #FDC000 | 彩色系／YELLOW |
| `company-green` | #4FA700 | 彩色系／GREEN |
| `company-cyan` | #54BCCE | 彩色系／CYAN |
| `company-pink` | #D41DBC | 延展／PINK |
| `company-purple` | #B62BF7 | 延展／PURPLE |
| `company-indigo` | #5531EB | 延展／INDIGO |
| `company-blue` | #2070F3 | 延展／BLUE |
| `company-mint` | #00A874 | 延展／MINT |

## color · 图表配色 default

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-chart-1` | #2070F3 | 第 1 类系列 |
| `color-chart-2` | #87C859 | 第 2 类系列 |
| `color-chart-3` | #715AFB | 第 3 类系列 |
| `color-chart-4` | #F69E39 | 第 4 类系列 |
| `color-chart-5` | #2CB8C9 | 第 5 类系列 |
| `color-chart-6` | #E049CE | 第 6 类系列 |
| `color-chart-7` | #09AA71 | 第 7 类系列 |
| `color-chart-8` | #FCD72E | 第 8 类系列 |
| `color-chart-9` | #B62BF7 | 第 9 类系列 |
| `color-chart-10` | #ED448A | 第 10 类系列 |
| `color-chart-11` | #0067D1 | 第 11 类系列 |

## color · 图表配色 accessible

| Token | 值 | 用途 |
| --- | --- | --- |
| `color-chart-1` | #1F55B5 | 第 1 类系列 |
| `color-chart-2` | #488E20 | 第 2 类系列 |
| `color-chart-3` | #5531EB | 第 3 类系列 |
| `color-chart-4` | #C76207 | 第 4 类系列 |
| `color-chart-5` | #1C94A4 | 第 5 类系列 |
| `color-chart-6` | #9F1C8D | 第 6 类系列 |

## color · StarCode 代码配色

| Token | 值 | 用途 |
| --- | --- | --- |
| `code-background` | #F3F3F3 | 代码区背景／.hljs |
| `code-foreground` | #393939 | 默认文本、标点、操作符、变量、字符串、数值 |
| `code-comment` | #595959 | 注释／.hljs-comment、.hljs-quote |
| `code-link` | #0067D1 | 代码链接／.hljs-link |
| `code-keyword` | #954304 | 关键字、布尔值／.hljs-keyword |
| `code-meta` | #954304 | 元信息／.hljs-meta |
| `code-type` | #5531EB | 类型、属性名／.hljs-type、.hljs-attr |
| `code-title` | #036142 | 标题／.hljs-title |
| `code-call` | #0067D1 | 类、函数、属性／.hljs-class、.hljs-function |
| `code-built-in` | #127180 | 内置函数／.hljs-built_in |
| `code-value` | #9F1C8D | 属性值／.hljs-value |
| `code-error` | #C7000B | 异常字符／.hljs-error |

## typography · 字号与行高

| Token | 值 | 用途 |
| --- | --- | --- |
| `font-size-small` | 12px / 20px（行高 `font-line-height-small`） | 辅助文字 |
| `font-size-normal` | 14px / 22px（行高 `font-line-height-normal`） | 正文、三级标题 |
| `font-size-normal1` | 16px / 24px（行高 `font-line-height-normal1`） | 二级标题 |
| `font-size-medium` | 20px / 28px（行高 `font-line-height-medium`） | 一级标题 |
| `font-size-big` | 24px / 32px（行高 `font-line-height-big`） | 页面大标题 / 指标数字 *（推断）* |
| `font-size-big1` | 30px / 38px（行高 `font-line-height-big1`） | 大号指标数字 *（推断）* |
| `font-size-big2` | 36px / 44px（行高 `font-line-height-big2`） | 展示型数字 *（推断）* |
| `font-size-big3` | 40px / 48px（行高 `font-line-height-big3`） | 展示型数字（更大） *（推断）* |
| `font-size-big4` | 48px / 56px（行高 `font-line-height-big4`） | 三级展示文字 |
| `font-size-big5` | 60px / 68px（行高 `font-line-height-big5`） | 二级展示文字 |
| `font-size-big6` | 80px / 88px（行高 `font-line-height-big6`） | 一级展示文字 |

## typography · 字重

| Token | 值 | 用途 |
| --- | --- | --- |
| `font-weight-light` | 300 | 预留备用 |
| `font-weight-normal` | 400 | 正文、辅助文字 |
| `font-weight-bold` | 600 | 标题、展示文字 |

## spacing · 间距参数

| Token | 值 | 用途 |
| --- | --- | --- |
| `space-size-4` | 4px | 图标与文字之间 *（据「常用场景」）* |
| `space-size-8` | 8px | 纵向表单标签与控件之间 *（据「常用场景」）* |
| `space-size-12` | 12px | 紧凑模式内容边距 *（推断）* |
| `space-size-16` | 16px | 按钮之间；表格工具栏中搜索框、操作按钮之间；表格工具栏与表格之间、表格与分页之间 *（据「常用场景」）* |
| `space-size-20` | 20px | 弹窗内容距四边；弹窗标题与正文、正文与底部操作区之间；卡片内容距四边；卡片标题与正文、卡片图标与标题之间；纵向表单字段组之间、末项控件与操作区之间 *（据「常用场景」）* |
| `space-size-24` | 24px | 表单横向单选项之间 *（据「常用场景」）* |
| `space-size-32` | 32px | 大区块之间 *（推断）* |
| `space-size-40` | 40px | 通用间距档位 *（推断）* |
| `space-size-48` | 48px | 通用间距档位 *（推断）* |
| `space-size-56` | 56px | 通用间距档位 *（推断）* |
| `space-size-64` | 64px | 通用间距档位 *（推断）* |
| `space-size-72` | 72px | 通用间距档位 *（推断）* |
| `space-size-80` | 80px | 通用间距档位 *（推断）* |

### 间距常用场景

| 场景 | 用哪个 Token |
| --- | --- |
| 按钮之间 | `space-size-16`（16px） |
| 图标与文字之间 | `space-size-4`（4px） |
| 弹窗内容距四边 | `space-size-20`（20px） |
| 弹窗标题与正文、正文与底部操作区之间 | `space-size-20`（20px） |
| 卡片内容距四边 | `space-size-20`（20px） |
| 卡片标题与正文、卡片图标与标题之间 | `space-size-20`（20px） |
| 纵向表单标签与控件之间 | `space-size-8`（8px） |
| 纵向表单字段组之间、末项控件与操作区之间 | `space-size-20`（20px） |
| 表单横向单选项之间 | `space-size-24`（24px） |
| 表格工具栏中搜索框、操作按钮之间 | `space-size-16`（16px） |
| 表格工具栏与表格之间、表格与分页之间 | `space-size-16`（16px） |

## radius · 圆角参数

| Token | 值 | 用途 |
| --- | --- | --- |
| `radius-size-small` | 2px | 基础多选框 |
| `radius-size-normal` | 4px | 按钮、选项卡页签、分页、输入框、滑块标签、搜索框、选择器、按钮单选、按钮多选、数字输入、上传、标签、警告、消息、通知、文字提示 |
| `radius-size-medium` | 8px | 卡片、气泡、弹窗、对话框、计分卡、穿梭框、颜色选择、日期选择下拉、日期时间选择下拉、下拉菜单、级联选择、右键快捷菜单 |
| `radius-size-big` | 12px | 预留 |
| `radius-size-big1` | 16px | 预留 |
| `radius-size-big2` | 20px | 预留 |
| `radius-size-full` | 999px | 滚动条、步骤条、回到顶部、滑块、基础单选、开关、徽标、进度条 |

## shadow · 阴影

| Token | 值 | 用途 |
| --- | --- | --- |
| `shadow-1` | 0px 1px 3px 0px rgba(0, 0, 0, 0.1) | 卡片、单选框页签型、记分卡 |
| `shadow-2-left` | 1px 0px 6px 0px rgba(0, 0, 0, 0.1) | 左侧导航 |
| `shadow-2-right` | -1px 0px 6px 0px rgba(0, 0, 0, 0.1) | 右侧导航 |
| `shadow-3` | 0px 4px 8px 0px rgba(0, 0, 0, 0.2) | 回到顶部、滑块、选择器下拉菜单、日期选择器、下拉菜单、颜色选择器、级联选择器、警告、消息、通知、右键快捷菜单 |
| `shadow-4-top` | 0px 4px 12px 0px rgba(0, 0, 0, 0.1) | 顶部抽屉 |
| `shadow-4-bottom` | 0px -4px 12px 0px rgba(0, 0, 0, 0.1) | 底部抽屉 |
| `shadow-4-left` | 6px 0px 18px 0px rgba(0, 0, 0, 0.1) | 左侧抽屉 |
| `shadow-4-right` | -6px 0px 18px 0px rgba(0, 0, 0, 0.1) | 右侧抽屉 |
| `shadow-5` | 0px 6px 20px 0px rgba(0, 0, 0, 0.1) | 卡片 Hover／Selected 态、气泡提示 Popover、文字提示 Tooltip |
| `shadow-6` | 0px 20px 32px 0px rgba(0, 0, 0, 0.1) | 穿梭框、对话框 |

## other · 边框宽度

| Token | 值 | 用途 |
| --- | --- | --- |
| `border-width-none` | 0px | 无边框 |
| `border-width-normal` | 1px | 正常边框 |
| `border-width-medium` | 2px | 获焦边框 |
| `border-width-independent` | 0px | 按主题显示边框，如对话框 |

## other · 边框类型

| Token | 值 | 用途 |
| --- | --- | --- |
| `border-style-dotted` | dotted | 点状线 |
| `border-style-dashed` | dashed | 虚线 |
| `border-style-solid` | solid | 实线 |

## other · 毛玻璃

| Token | 值 | 用途 |
| --- | --- | --- |
| `--frost-blur-*` | control 12px、card 20px、overlay 28px（Light／Dark 相同）；饱和度 --frost-saturate-neutral 100%、--frost-saturate-muted 95% | 各档位背景模糊 |
| `--frost-surface-*` | 浅色 rgba(255,255,255,α)、深色 rgba(25,25,25,α)；α 按档位 control .68/.64、card .76/.72、overlay .84/.80（light/dark）；交互增量 hover +.04、active +.08，见[交互状态与回退](#frost-states) | 各档位中性磨砂表面 |
| `--frost-shadow-*` | 浅色：control 0 2px 6px rgba(0,0,0,.04)、card 0 6px 18px rgba(0,0,0,.06)、overlay 0 10px 28px rgba(0,0,0,.10)；深色同几何，色为 rgba(0,0,0,.12/.18/.24) | 各档位阴影 |
| `--frost-backdrop-*` | 基色 light #F3F3F3／dark #191919；blue #8ABEF3 alpha .28/.16、lavender #BFB9FA alpha .18/.10、teal #8FE5C2 alpha .10/.06（light/dark）；渐变为两个 radial：ellipse 70% 100% at 15% 20%（blue，72% 处透明）＋ ellipse 65% 90% at 90% 75%（lavender，75% 处透明），可经 --frost-backdrop-gradient 整体引用 | 独立父级柔和渐变背景 |
| `--frost-tint-blue、--frost-tint-lavender、--frost-tint-teal` | 浅色 #5CA2E9 alpha .08／#A89FF9 alpha .06／#63D5A8 alpha .05；深色 alpha .10/.08/.07 | 可选薄染色层 |
| `--frost-border` | light #595959 / 14%、dark #FFFFFF / 14%；宽度引用标准边框 1px | 辅助材质边界 |
| `--frost-surface-solid` | 不透明度 100%；light #FFFFFF／dark #2A2A2A | 减少透明度及不支持模糊时的不透明表面 |
| `frost-common、frost-light、frost-dark`（无 CSS 变量） | 组名为检索关键词，不是可直接引用的 CSS 变量；公共：hover／active 填充增量 +.04/+.08、过渡 120ms ease-out、描边宽度引用 --border-width-normal、描边色按 --frost-border 使用 | 公共参数、浅色／深色材质参数组 |
| `frost-decoration`（无 CSS 变量） | 全部参数见[色块装饰](#frost-decoration)装饰参数表 | 色块磨砂装饰参数组 |

## 字体家族

| Token | 值 |
| --- | --- |
| `font-family-zh` | "Microsoft YaHei", "PingFang SC", SourceHanSansCN |
| `font-family-en` | "Huawei Sans", Manrope, Arial, "San Francisco", Helvetica, Roboto |
| `font-family-numeric` | Roboto |

注意：图表配色有 default 和 accessible 两套同名 `color-chart-*`，tokens.css 里是 default 一套；需要无障碍配色时在页面里覆盖这几个变量。
