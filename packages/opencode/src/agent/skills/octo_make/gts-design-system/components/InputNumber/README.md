# 数字输入框 InputNumber

在指定范围内按固定步长调整或直接录入数值。

分组：录入类。源规范：`组件规范/录入类/数字输入框.md`。

## 怎么用

- 按业务定义数值范围和步长，直接输入与按钮调整遵循同一规则。
- 允许直接编辑数值；输入不符合数值格式或范围时明确提示。
- 到达上限或下限后，不允许继续向范围外调整。
- 常规布局使用默认尺寸，紧凑区域使用小尺寸。

## 不要

- 不要接受无法解释为数值的内容。
- 不要默认所有业务的步长都是 1。
- 不要让按钮调整与手动输入采用不同的有效范围。

## 结构

- 数值输入区、增加控件、减少控件。

## 类型

- 加减按钮型、紧凑步进型。

## 状态

- 默认、悬停、点击、禁用；边界处对应方向不可继续调整。

## 视觉参数

- 默认高度 32px，小尺寸高度 24px；输入区左右内容间距 12px。
- 圆角：`radius-size-normal`。

## 用到的 Token

`radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（加减按钮型 · 默认）：

```html
<span class="gts-input" style="width:120px;padding-right:0"><span class="gts-v">4</span><span style="display:flex;flex-direction:column;border-left:var(--border-width-normal) solid var(--color-border);height:100%;color:var(--color-icon-secondary)"><span style="flex:1;display:flex;align-items:center;padding:0 4px"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"></path></svg></span><span style="flex:1;display:flex;align-items:center;padding:0 4px;border-top:var(--border-width-normal) solid var(--color-border)"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></span></span></span>
```

其他类型与状态见 `snippets.html`：

- [加减按钮型 · 悬停](snippets.html#variant-buttons--state-hover)
- [加减按钮型 · 点击](snippets.html#variant-buttons--state-click)
- [加减按钮型 · 禁用](snippets.html#variant-buttons--state-disabled)
- [紧凑步进型 · 默认](snippets.html#variant-stepper--state-default)
- [紧凑步进型 · 悬停](snippets.html#variant-stepper--state-hover)
- [紧凑步进型 · 点击](snippets.html#variant-stepper--state-click)
- [紧凑步进型 · 禁用](snippets.html#variant-stepper--state-disabled)
