# 穿梭框 Transfer

在左右两个区域之间批量移动数据，清晰展示可选项与已选项。

分组：录入类。源规范：`组件规范/录入类/穿梭框.md`。

## 怎么用

- 选项较多时使用，7 项及以下优先使用复选框。
- 先勾选条目，再执行批量移动；区分全量与当前页的全选范围。
- 移动后保持数据的原有顺序，不按点击顺序重新排列。
- 左侧可采用移走已选项，或保留已选项但禁用的方式；同一控件统一使用一种方式。
- 搜索覆盖对应区域的全量数据；搜索入口可默认收起，点击图标展开。
- 树形穿梭保留父级上下文，右侧只呈现选中子项及必要父级；左侧对应已选节点不可重复选择。
- 空列表有明确空状态；整体禁用时列表与操作均不可用。

## 不要

- 不要允许同一数据重复移入已选区。
- 不要混用“移走”和“保留禁用”两种左侧行为。
- 不要按操作先后打乱原有顺序。
- 不要因穿梭丢失树节点的父级归属。
- 不要让“全选”范围含糊不清。

## 结构

- 左侧可选列表、右侧已选列表、移动按钮、勾选与数量；可选搜索、全选、重置、分页及树形节点。

## 类型

- 基础、带搜索、分页、树形穿梭；按业务选择移动方式。

## 状态

- 未选、勾选、已移入、空列表、整体禁用。

## 视觉参数

- 容器圆角：`radius-size-medium`；投影：`shadow-6`。

## 用到的 Token

`radius-size-medium` `shadow-6`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-grow"><span class="gts-cap">基础 · 勾选与数量 · 移动按钮</span><div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap"><div style="width:200px;border:var(--border-width-normal) solid var(--color-border-separator);border-radius:var(--radius-size-medium);box-shadow:var(--shadow-6);background:var(--color-bg-4)"><div class="gts-row" style="justify-content:space-between;padding:8px 12px;border-bottom:var(--border-width-normal) solid var(--color-border-separator-subtle)"><span>可选项</span><span class="gts-small gts-muted">1/4</span></div><div style="padding:4px 0;min-height:136px"><div class="gts-item" style="padding:0 12px"><span class="gts-check gts-on"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"></path></svg></span>选项 1</div><div class="gts-item" style="padding:0 12px"><span class="gts-check"></span>选项 2</div><div class="gts-item" style="padding:0 12px"><span class="gts-check"></span>选项 3</div><div class="gts-item" style="padding:0 12px"><span class="gts-check"></span>选项 4</div></div></div><div class="gts-col"><button class="gts-btn gts-secondary gts-icon"><svg class="gts-i" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></button><button class="gts-btn gts-secondary gts-icon gts-disabled"><svg class="gts-i" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"></path></svg></button></div><div style="width:200px;border:var(--border-width-normal) solid var(--color-border-separator);border-radius:var(--radius-size-medium);box-shadow:var(--shadow-6);background:var(--color-bg-4)"><div class="gts-row" style="justify-content:space-between;padding:8px 12px;border-bottom:var(--border-width-normal) solid var(--color-border-separator-subtle)"><span>已选项</span><span class="gts-small gts-muted">0/2</span></div><div style="padding:4px 0;min-height:136px"><div class="gts-item" style="padding:0 12px"><span class="gts-check"></span>选项 1</div><div class="gts-item" style="padding:0 12px"><span class="gts-check"></span>选项 2</div></div></div></div></div>
```
