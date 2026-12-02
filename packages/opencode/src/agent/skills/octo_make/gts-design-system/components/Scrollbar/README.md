# 滚动条 Scrollbar

在内容超出可视区域时，支持移动、查看和定位隐藏内容。

分组：通用类。源规范：`组件规范/通用类/滚动条.md`。

## 怎么用

- 页面纵向内容超出屏幕时使用垂直滚动条。
- 文本域、列表等控件内部纵向溢出时，在该控件内滚动。
- 表格等控件横向溢出时使用水平滚动条。
- 滚动条需明确归属于控制的内容区，并提示仍有内容可查看。

## 不要

- 不要隐藏溢出内容且不提供查看路径。
- 不要让局部滚动条错误控制整页。
- 不要在内容未溢出时添加无意义滚动区域。

## 结构

- 滚动轨道、滑块、关联的滚动容器。

## 状态

- 滚动位置与可视内容同步；到达边界后不继续越界移动。

## 视觉参数

- 滚动条圆角：`radius-size-full`。

## 用到的 Token

`radius-size-full`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-grow"><span class="gts-cap">滚动轨道 · 滑块 · 滚动容器</span><div style="display:flex;gap:8px;height:120px;border:var(--border-width-normal) solid var(--color-border-separator);border-radius:var(--radius-size-normal);padding:8px"><div class="gts-col" style="flex:1;overflow:hidden"><div>第 1 行内容</div><div>第 2 行内容</div><div>第 3 行内容</div><div>第 4 行内容</div></div><div style="width:6px;border-radius:var(--radius-size-full);background:var(--color-fill);position:relative"><div style="position:absolute;top:10px;left:0;right:0;height:48px;border-radius:var(--radius-size-full);background:var(--color-icon-tertiary)"></div></div></div></div>
```
