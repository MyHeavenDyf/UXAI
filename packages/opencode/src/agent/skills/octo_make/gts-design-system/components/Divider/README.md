# 分割线 Divider

划分页面、表格或容器内不同内容区域。

分组：通用类。源规范：`组件规范/通用类/分割线.md`。

## 怎么用

- 一级分割线用于标题之间或较大板块分隔。
- 二级分割线用于卡片及复合组件内部内容分隔。
- 分割线与被分隔内容对齐，同类区域保持同一层级。

## 不要

- 不要用分割线代替标题或必要分组说明。
- 不要在同一分组内混用不同分割强度。
- 不要随意加粗或使用强调色制造装饰线。

## 结构

- 分割线条；通过颜色层级区分分隔强度。

## 视觉参数

- 宽度均为 1px：`border-width-normal`。
- 一级：`color-border-separator`，`#DFDFDF`。
- 二级：`color-border-separator-subtle`，`#F3F3F3`。

## 用到的 Token

`border-width-normal` `color-border-separator` `color-border-separator-subtle`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-pv-stretch"><div class="gts-grow"><span class="gts-cap">一级 color-border-separator</span><div>内容区 A</div><div class="gts-sep"></div><div>内容区 B</div></div>
<div class="gts-grow"><span class="gts-cap">二级 color-border-separator-subtle</span><div>表格行 1</div><div class="gts-sep gts-subtle"></div><div>表格行 2</div></div></div>
```
