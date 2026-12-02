# 页签 Tabs

收纳并切换同一上下文中的平级内容。

分组：导航类。源规范：`组件规范/导航类/页签.md`。

## 怎么用

- 基础页签用于卡片等容器内部平级内容切换；选项卡式页签可位于卡片上方，切换整张卡片内容。
- 超过 5 个页签时建议收纳更多项；页签行超出可用宽度时，在右侧提供更多下拉菜单，可展示全量页签。
- 页签命名简短，不带句末标点；中文不超过 14 字、英文不超过 28 字符。
- 根据可用宽度适配页签项，显示不全时省略并提供完整提示；不折行、不缩小文字。
- 需要数量统计时显示计数；有新内容时，在标签文本右上角显示新事件标记。
- 页签最多两级；需要第三层切换时使用单选按钮。

## 不要

- 不要用页签表达有先后依赖的步骤流程。
- 不要混合同级内容和父子层级。
- 不要使用第三层嵌套页签。
- 不要为塞入更多页签而折行或缩小字号。

## 结构

- 当前页签、备选页签及对应内容区；可选新增、关闭、图标、计数、新事件标记和更多菜单。

## 类型

- 普通页签、卡片内／外选项卡页签、分段按钮；可扩展添加、关闭、计数和提醒。

## 状态

- 默认、悬停、按下、选中、禁用；新增和关闭入口分别作用于对应页签。

## 视觉参数

- 选项卡页签圆角：`radius-size-normal`；选中容器可使用 `color-select`。

## 用到的 Token

`color-select` `radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（普通页签 · 默认）：

```html
<div style="border-bottom:var(--border-width-normal) solid var(--color-border-separator)"><span class="gts-tb gts-sel">概览</span><span class="gts-tb">监控</span><span class="gts-tb">日志</span><span class="gts-tb">设置</span></div>
```

其他类型与状态见 `snippets.html`：

- [普通页签 · 悬停](snippets.html#variant-normal--state-hover)
- [普通页签 · 按下](snippets.html#variant-normal--state-pressed)
- [普通页签 · 选中](snippets.html#variant-normal--state-selected)
- [普通页签 · 禁用](snippets.html#variant-normal--state-disabled)
- [卡片内／外选项卡页签 · 默认](snippets.html#variant-card--state-default)
- [卡片内／外选项卡页签 · 悬停](snippets.html#variant-card--state-hover)
- [卡片内／外选项卡页签 · 按下](snippets.html#variant-card--state-pressed)
- [卡片内／外选项卡页签 · 选中](snippets.html#variant-card--state-selected)
- [卡片内／外选项卡页签 · 禁用](snippets.html#variant-card--state-disabled)
- [分段按钮 · 默认](snippets.html#variant-seg--state-default)
- [分段按钮 · 悬停](snippets.html#variant-seg--state-hover)
- [分段按钮 · 选中](snippets.html#variant-seg--state-selected)
- [分段按钮 · 禁用](snippets.html#variant-seg--state-disabled)
