# 卡片 Card

将同一主题的信息和操作聚合为独立内容单元，可承载文字、图片、图表、列表或表单。

分组：展示类。源规范：`组件规范/展示类/卡片.md`。

## 怎么用

- 标题与内容按信息层级排列，操作区默认使用图标，最多直接展示 3 个，超出项收纳至“…”菜单。
- 整卡可点击跳转时提供悬停反馈；卡片内部已有独立操作按钮时，不叠加整卡点击和整卡悬停行为。
- 卡片列表可支持单选或多选，选中状态保持清晰。
- 内容较多时可在卡片内使用页签；确有信息层级时可嵌套卡片。
- 根据内容选择文字、图文、数据或图表卡片；同组卡片保持一致的结构与操作位置。
- 边框形态的单选卡片可用选中边框表达状态。

## 不要

- 不要给不可点击的静态卡片添加整卡悬停反馈。
- 不要让内部按钮触发整卡跳转。
- 不要在操作区直接平铺超过 3 个图标。
- 不要为装饰而反复嵌套卡片。

## 结构

- 容器、内容区；可选标题、操作区、内部页签。

## 类型

- 文字、图文、数据、图表卡片；导航卡片、选择卡片。

## 状态

- 默认、悬停、选中；悬停只用于可交互整卡，选中用于选择型卡片。

## 视觉参数

- 四周内间距及标题与内容间距：20px。
- 圆角：`radius-size-medium`；浮起形态默认 `shadow-1`，悬停／选中使用 `shadow-5`。

## 用到的 Token

`radius-size-medium` `shadow-1` `shadow-5`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（文字 · 默认）：

```html
<div class="gts-cd"><div class="gts-row gts-g8 gts-bold" style="margin-bottom:20px"><span style="color:var(--color-brand);display:flex"><svg class="gts-i" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"></path></svg></span>资源概况</div><div class="gts-muted">本月新增实例 12 台，释放 3 台。</div></div>
```

其他类型与状态见 `snippets.html`：

- [文字 · 悬停](snippets.html#variant-text--state-hover)
- [文字 · 选中](snippets.html#variant-text--state-selected)
- [数据 · 默认](snippets.html#variant-data--state-default)
- [数据 · 悬停](snippets.html#variant-data--state-hover)
- [数据 · 选中](snippets.html#variant-data--state-selected)
