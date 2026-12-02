# 单选框 Radio

在互斥选项中选择一项，适合直接展示少量选项。

分组：录入类。源规范：`组件规范/录入类/单选框.md`。

## 怎么用

- 选项以 2–7 项为宜，超过 7 项优先使用 Select。
- 优先纵向排列；分列排列时各列对齐。
- 可预选最稳定、常用且安全的选项；必须由用户明确选择时不预选。
- 同一组保持互斥，选择其他项时取消原选择。
- 选项文字与单选标记共同构成点击热区；悬停反馈覆盖对应选项。
- 取消或返回时按业务恢复默认选择。
- 存在联动关系时分区展示关联控件，避免单选框与单选框／复选框多层嵌套。

## 不要

- 不要允许同一单选组同时选中多项。
- 不要直接平铺超过 7 项的单选组。
- 不要把点击热区限制在小圆点上。
- 不要用多层单选／复选嵌套表达复杂条件。

## 结构

- 单选标记、选项文字；可选分组标题或按钮容器。

## 类型

- 基础单选、标签单选、按钮单选、分段单选。

## 状态

- 未选、选中、悬停、禁用；禁用时保留原选中状态。

## 视觉参数

- 基础圆点 16px，与文字间距 8px；选项纵向间距 8px、横向间距 16px。
- 按钮单选高度 32px、左右内间距 24px；分段单选高度 32px、左右内间距 16px、分段间距 4px。
- 圆点使用全圆角，按钮圆角 `radius-size-normal`。
- 置于表单的横向单选组使用表单间距 `space-size-24`。

## 用到的 Token

`radius-size-normal` `space-size-24`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础单选 · 未选）：

```html
<span class="gts-opt"><span class="gts-radio"></span>按量计费</span>
```

其他类型与状态见 `snippets.html`：

- [基础单选 · 禁用](snippets.html#variant-basic--state-disabled)
- [基础单选 · 悬停](snippets.html#variant-basic--state-hover)
- [基础单选 · 选中](snippets.html#variant-basic--state-checked)
- [基础单选 · 选中 · 禁用](snippets.html#variant-basic--state-checked-disabled)
- [基础单选 · 选中 · 悬停](snippets.html#variant-basic--state-checked-hover)
- [按钮单选 · 未选](snippets.html#variant-button--state-default)
- [按钮单选 · 禁用](snippets.html#variant-button--state-disabled)
- [按钮单选 · 悬停](snippets.html#variant-button--state-hover)
- [按钮单选 · 选中](snippets.html#variant-button--state-checked)
- [按钮单选 · 选中 · 禁用](snippets.html#variant-button--state-checked-disabled)
- [按钮单选 · 选中 · 悬停](snippets.html#variant-button--state-checked-hover)
