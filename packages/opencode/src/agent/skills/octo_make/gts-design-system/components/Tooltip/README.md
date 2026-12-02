# 文字提示 Tooltip

在鼠标悬停时补充简短文字说明，或显示被截断的完整文本。

分组：反馈类。源规范：`组件规范/反馈类/文字提示.md`。

## 怎么用

- 触发对象可为文字、图标、按钮或输入框。
- 说明操作含义、输入格式、要求或状态；文字保持简洁。
- 截断文字悬停后展示完整内容。
- 支持上下左右四个方向，每个方向可按起点、居中、终点对齐，按可用空间选择。
- 包含标题、操作、表格或表单等复杂内容时改用 Popover。

## 不要

- 不要在 Tooltip 中放置按钮、表单等交互内容。
- 不要用 Tooltip 替代必须持续可见的标签或关键错误说明。
- 不要让提示遮挡触发对象或超出可视区域。

## 结构

- 提示文字、背景容器及指向触发对象的箭头。

## 状态

- 悬停触发显示，离开触发区域后收起；提示与对应对象保持关联。

## 视觉参数

- 单行基准高度 38px，左右内间距 8px；多行内容按内容高度适配。
- 圆角：`radius-size-normal`；投影：`shadow-5`。

## 用到的 Token

`radius-size-normal` `shadow-5`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div><span class="gts-cap">单行 38px · 箭头指向触发对象</span><div class="gts-col" style="align-items:flex-start;gap:0"><div style="position:relative;height:38px;padding:0 8px;display:flex;align-items:center;background:var(--color-bg-4);border-radius:var(--radius-size-normal);box-shadow:var(--shadow-5)">完整名称：web-production-01<i style="position:absolute;left:16px;bottom:-6px;border:6px solid transparent;border-bottom:0;border-top-color:var(--color-bg-4)"></i></div><span style="margin-top:12px;max-width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:var(--border-width-normal) dashed var(--color-border)">web-production-01</span></div></div>
```
