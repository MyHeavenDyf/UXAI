# 表单 Form

组织数据录入、查看、校验与提交。

分组：录入类。源规范：`组件规范/录入类/表单.md`。

## 怎么用

- 左右布局中标签右对齐，必填标记位于标签列外侧；上下布局中标签左对齐，必填标记包含在标签区域内。
- 标签较长、多语言或横向空间不足时优先上下布局。
- 行内表单用于条件简单且纵向空间有限的筛选区域。
- 混合表单可同时包含可编辑、只读和禁用字段；只读字段推荐保留边框以维持结构。
- 只读字段不允许编辑或触发修改操作；禁用字段保留其不可用状态。
- 占位文字说明输入要求，不使用会被误认为已填数据的内容。
- 校验信息靠近对应字段，及时说明原因和修正要求。
- 操作区按表单布局与按钮规范排列。

## 不要

- 不要在同一表单层级随意混用标签对齐方式。
- 不要用占位文字代替标签或实际数据。
- 不要隐藏必填标记。
- 不要让只读字段仍能触发修改操作。
- 不要将字段错误只汇总在远离输入项的位置。

## 结构

- 标题、标签、必填标记、输入控件、辅助／错误说明和操作区。

## 类型

- 基础表单、混合表单、行内表单；左右布局、上下布局。

## 状态

- 可编辑、只读、禁用、校验错误。

## 视觉参数

- 标题与首个字段间距 24px，字段组纵向间距 20px，标签与控件间距 8px。
- 常规单行控件高度 32px、圆角 `radius-size-normal`。

## 用到的 Token

`radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（上下布局 · 可编辑）：

```html
<div class="gts-col" style="gap:16px"><div class="gts-col" style="gap:8px"><span style=""><span style="color:var(--color-error)">*</span> 名称</span><div class="gts-col" style="gap:4px"><span class="gts-input" style="width:240px"><span class="gts-v">web-01</span></span></div></div><div class="gts-col" style="gap:8px"><span style="">规格</span><div class="gts-col" style="gap:4px"><span class="gts-input" style="width:240px"><span class="gts-v">4 核 8 GB</span></span></div></div></div>
```

其他类型与状态见 `snippets.html`：

- [上下布局 · 只读](snippets.html#variant-tb--state-readonly)
- [上下布局 · 禁用](snippets.html#variant-tb--state-disabled)
- [上下布局 · 校验错误](snippets.html#variant-tb--state-error)
- [左右布局 · 可编辑](snippets.html#variant-lr--state-editable)
- [左右布局 · 只读](snippets.html#variant-lr--state-readonly)
- [左右布局 · 禁用](snippets.html#variant-lr--state-disabled)
- [左右布局 · 校验错误](snippets.html#variant-lr--state-error)
