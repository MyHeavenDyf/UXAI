# 滑块 Slider

在限定区间内快速选择数值或范围，适合近似调整与直观比较。

分组：录入类。源规范：`组件规范/录入类/滑块.md`。

## 怎么用

- 连续滑块可选区间内任意允许值；离散滑块只能选择刻度值。
- 左端代表较小值，右端代表较大值；范围包含端点，默认可置于最小值。
- 点击连续轨道移动到对应位置；点击离散轨道移动到最近刻度。
- 悬停显示数值提示，拖动期间持续显示。
- 双滑块分别表达范围下限与上限。
- 需要精确数值时配合数字输入框。

## 不要

- 不要让离散滑块停在无效刻度之间。
- 不要允许拖动结果超出业务范围。
- 不要在拖动时隐藏当前值。
- 不要仅靠滑块完成跨度很大的精确数值录入。

## 结构

- 轨道、已选范围、滑块；可选刻度、数值提示与数字输入框。

## 类型

- 连续、离散、范围滑块；带输入框或刻度。

## 状态

- 默认、悬停、拖动、禁用。

## 视觉参数

- 滑块使用全圆角 `radius-size-full`；数值提示圆角 `radius-size-normal`；浮起滑块投影按 `shadow-3`。

## 用到的 Token

`radius-size-full` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（连续 · 默认）：

```html
<div class="gts-sl"><b style="left:0;width:60%"></b><i style="left:60%"></i></div>
```

其他类型与状态见 `snippets.html`：

- [连续 · 悬停](snippets.html#variant-continuous--state-hover)
- [连续 · 拖动](snippets.html#variant-continuous--state-drag)
- [连续 · 禁用](snippets.html#variant-continuous--state-disabled)
- [范围滑块 · 默认](snippets.html#variant-range--state-default)
- [范围滑块 · 悬停](snippets.html#variant-range--state-hover)
- [范围滑块 · 拖动](snippets.html#variant-range--state-drag)
- [范围滑块 · 禁用](snippets.html#variant-range--state-disabled)
